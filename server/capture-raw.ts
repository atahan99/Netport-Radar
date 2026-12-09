// server/capture-raw.ts
// The part of capture the root broker loads: spawn the raw capturer and judge
// its binary. Node built-ins only; a test keeps third-party code out of root.

import { spawn, type ChildProcess } from 'child_process';
import { realpathSync, statSync } from 'fs';
import { dirname } from 'path';
import { WS_PORT } from './config.ts';

export type CaptureBackend = 'tshark' | 'tcpdump' | 'none';

// Our own WS feed must never be captured as traffic.
export const CAPTURE_FILTER = `not port ${WS_PORT}`;
export const TSHARK_ERR = /error|permission|denied|couldn't|failed/i;
export const TCPDUMP_ERR = /error|permission|denied/i;

export function watchStderr(proc: ChildProcess, errRe: RegExp, onError: (msg: string) => void): void {
  proc.stderr!.on('data', (d: Buffer) => {
    const msg = d.toString();
    if (errRe.test(msg)) onError(msg.trim());
  });
  proc.on('error', (e) => onError(String(e)));
}

// Why a non-root user could replace the binary root is about to run: the file
// or a directory above it (as named, and behind symlinks) is not root-owned or
// is group/world-writable. Empty when nothing is wrong.
export function binaryTrust(path: string): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const walk = (start: string) => {
    for (let p = start; !seen.has(p); p = dirname(p)) {
      seen.add(p);
      const s = statSync(p);
      if (s.uid !== 0) problems.push(`${p} is not owned by root`);
      else if (s.mode & 0o022) problems.push(`${p} is group/world-writable`);
    }
  };
  try {
    walk(path);
    walk(realpathSync(path));
  } catch (e) {
    problems.push(`${path} could not be checked (${(e as NodeJS.ErrnoException).code ?? e})`);
  }
  return problems;
}

// ── Privilege-split capture ────────────────────────────────────────────────
// Brokered mode keeps packet parsing out of root. The root broker only opens the
// capture device; whatever parses hostile traffic runs as the invoking user:
//   tshark backend:  root dumpcap writes raw pcap → the parent runs tshark on it
//   tcpdump backend: tcpdump -Z <user> opens BPF as root, then drops to the user
//                    before dissecting (macOS libpcap can't read pcap from a
//                    pipe, so the parent just parses its text output).
// `bin` is the absolute dumpcap/tcpdump path fixed at broker init: root never
// looks the capturer up on PATH.
export function startRawCapture(
  backend: CaptureBackend,
  iface: string,
  dropUser: string,
  bin: string,
  processInfo: boolean,
  onError: (msg: string) => void,
): ChildProcess | null {
  let proc: ChildProcess;
  if (backend === 'tshark') {
    // Process info lives in pcapng blocks; plain pcap can't carry it.
    // -P, not -F pcap: Wireshark 4.0's dumpcap has no -F and exits with its usage text.
    const fmt = processInfo ? ['--process-info', '-F', 'pcapng'] : ['-P'];
    proc = spawn(bin, ['-i', iface, '-p', '-f', CAPTURE_FILTER, ...fmt, '-q', '-w', '-'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    watchStderr(proc, TSHARK_ERR, onError);
  } else if (backend === 'tcpdump') {
    proc = spawn(bin, ['-i', iface, '-Z', dropUser, '-l', '-n', '-t', '-U', CAPTURE_FILTER], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    watchStderr(proc, TCPDUMP_ERR, onError);
  } else {
    return null; // 'none': the supervisor reports no_backend
  }
  return proc;
}
