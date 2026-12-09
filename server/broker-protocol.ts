// server/broker-protocol.ts
// Checks the root broker applies to messages from the unprivileged parent.
// Side-effect free (priv-broker.ts registers IPC handlers on import).

import { basename, resolve } from 'path';
import type { CaptureBackend } from './capture-raw';

export const IFACE_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
// What makeSockPath produces. The broker (root) connects here and removes the
// dir on exit, so it must not accept any other path.
export const SOCK_PATH_RE = /^\/tmp\/netport-[A-Za-z0-9]{6}\/pcap\.sock$/;
const BACKENDS: ReadonlySet<string> = new Set<CaptureBackend>(['tshark', 'tcpdump', 'none']);

export interface BrokerInitMsg {
  backend?: unknown;
  iface?: unknown;
  sockPath?: unknown;
  nonce?: unknown;
  bin?: unknown;
  processInfo?: unknown;
}

// The capturer root will run: an absolute, normalized path to the backend's own
// binary. Fixed at init (pre-drop) and never looked up on PATH.
const CAPTURER: Record<string, string> = { tshark: 'dumpcap', tcpdump: 'tcpdump' };
function binOk(backend: string, bin: unknown): boolean {
  if (backend === 'none') return true;
  return typeof bin === 'string' && resolve(bin) === bin && basename(bin) === CAPTURER[backend];
}

// Why an init message is unacceptable, or null if it is fine.
export function validateBrokerInit(m: BrokerInitMsg, canDropUser: boolean): string | null {
  if (typeof m.backend !== 'string' || !BACKENDS.has(m.backend)) return 'invalid init';
  if (typeof m.iface !== 'string' || !IFACE_RE.test(m.iface)) return 'invalid init';
  if (typeof m.sockPath !== 'string' || !SOCK_PATH_RE.test(m.sockPath)) return 'invalid init';
  if (typeof m.nonce !== 'string') return 'invalid init';
  if (typeof m.processInfo !== 'boolean') return 'invalid init';
  if (!binOk(m.backend, m.bin)) return `capture binary must be an absolute path to ${CAPTURER[m.backend]}`;
  if (m.backend === 'tcpdump' && !canDropUser) {
    return 'no non-root SUDO_USER for tcpdump -Z — refusing to dissect as root';
  }
  return null;
}

// lsof rows the broker forwards to the unprivileged parent: the invoking user's
// and system accounts' (mDNSResponder, root daemons), not other login users'.
export function keepSocketOwner(uid: number, sudoUid: number, platform: string = process.platform): boolean {
  return uid === sudoUid || uid < (platform === 'darwin' ? 501 : 1000);
}
