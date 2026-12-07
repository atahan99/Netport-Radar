// server/traceroute.ts
// On-demand traceroute to one flight's remote IP. The target comes from the
// flow table (never from the wire), is re-validated as IPv4 here, and runs via
// execFile with a fixed argv — no shell. One run at a time.

import { execFile } from 'child_process';
import { existsSync } from 'fs';
import { isIP } from 'net';

export type Hop = { n: number; ip?: string; ms?: number };
export type TracerouteResult = { hops: Hop[]; error?: string };

const TIMEOUT_MS = 40_000;
const BIN = '/usr/sbin/traceroute';

let active: { ip: string } | null = null;
let running = false; // active outlives the process by a short tail, running does not

// The flow tracker reads this to drop our own probes and their ICMP replies.
export function tracerouteActive(): { ip: string } | null {
  return active;
}

// `-n -q 1` lines: " 1  192.168.1.1  2.345 ms" or " 2  *". Anything else is skipped.
export function parseTraceroute(stdout: string): Hop[] {
  const hops: Hop[] = [];
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(?:(\d{1,3}(?:\.\d{1,3}){3})\s+(\d+(?:\.\d+)?) ms|\*)/.exec(line);
    if (!m) continue;
    hops.push(m[2] ? { n: Number(m[1]), ip: m[2], ms: Number(m[3]) } : { n: Number(m[1]) });
  }
  return hops;
}

export function runTraceroute(ip: string): Promise<TracerouteResult> {
  if (process.platform === 'win32' || isIP(ip) !== 4) return Promise.resolve({ hops: [], error: 'unsupported' });
  if (running) return Promise.resolve({ hops: [], error: 'busy' });
  const me = { ip };
  active = me;
  running = true;
  const bin = existsSync(BIN) ? BIN : 'traceroute';
  return new Promise((resolve) => {
    const done = (r: TracerouteResult) => {
      running = false;
      // Late probe/ICMP packets still arrive through the capture pipe; keep filtering briefly.
      setTimeout(() => {
        if (active === me) active = null;
      }, 3000);
      resolve(r);
    };
    try {
      execFile(bin, ['-n', '-q', '1', '-w', '1', '-m', '30', ip], { timeout: TIMEOUT_MS }, (err, stdout, stderr) => {
        const hops = parseTraceroute(String(stdout ?? ''));
        if (!err) return done({ hops });
        if (err.killed) return done({ hops, error: 'timeout' });
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return done({ hops, error: 'unsupported' });
        // stderr starts with the "traceroute to …" header; the reason is last.
        const reason = String(stderr ?? '').trim().split('\n').pop()?.slice(0, 200);
        done({ hops, error: reason || 'traceroute failed' });
      });
    } catch {
      done({ hops: [], error: 'traceroute failed' });
    }
  });
}
