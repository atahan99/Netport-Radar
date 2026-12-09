// server/priv-broker.ts
// Privileged capture broker. index.ts forks this child WHILE STILL ROOT, then
// drops itself to the invoking user. The broker keeps the two root-only jobs:
// opening the capture device and polling lsof. It never parses packets itself
// (see startRawCapture). Each capture instance streams its output to the parent
// over a private Unix socket (root-owned 0700 dir), prefixed with a per-boot nonce so the
// parent only decodes streams that came from this broker.
//
// Parent → broker: init / switch / boost / stop (IPC)
// Broker → parent: proc / permission / err / notice / dead / restarting / no_backend (IPC),
//                  plus one socket connection per capture instance (pcap data)

import net from 'net';
import * as os from 'os';
import type { ChildProcess } from 'child_process';
import { startRawCapture, binaryTrust, type CaptureBackend } from './capture-raw';
import { superviseCapture } from './capture-supervisor';
import { IFACE_RE, validateBrokerInit, keepSocketOwner } from './broker-protocol';
import { removeSockDir } from './pcap-socket';
import { startProcessPolling, noteLookupMiss, type ProcEntry } from './process-names';

export type BrokerOut =
  | { t: 'proc'; entries: [string, ProcEntry][] }
  | { t: 'permission' }
  | { t: 'err'; msg: string }
  | { t: 'notice'; msg: string } // a standing warning, not a capture failure
  | { t: 'dead' }
  | { t: 'restarting' }
  | { t: 'no_backend' };

export type BrokerIn =
  | { t: 'init'; backend: CaptureBackend; iface: string; sockPath: string; nonce: string; bin: string; processInfo: boolean }
  | { t: 'switch'; iface: string }
  | { t: 'boost' } // parent saw an unattributed flow — poll lsof faster
  | { t: 'stop' };

const send = (m: BrokerOut) => process.send?.(m);

// Root resolves nothing through the invoking user's PATH (Homebrew dirs are user-owned).
process.env.PATH = '/usr/sbin:/usr/bin:/sbin:/bin';

let backend: CaptureBackend = 'tshark';
let iface = 'en0';
let sockPath = '';
let nonce = '';
let bin = '';
let processInfo = false;
let initialized = false;
let sup: ReturnType<typeof superviseCapture> | null = null;

// The parent drops to the user right after forking us, so after 'init' its
// messages are untrusted input to a root process: init is accepted once (sent
// before the drop), the tcpdump -Z user comes from our own sudo env, and
// interface names are checked on every switch.
const dropUser = process.env.SUDO_USER ?? '';
const dropUserOk = /^[a-z_][a-z0-9_.-]*$/i.test(dropUser) && dropUser !== 'root';

// Raw capture whose output streams to the parent over the nonce-gated socket.
function spawnRaw(onError: (msg: string) => void): ChildProcess | null {
  const p = startRawCapture(backend, iface, dropUser, bin, processInfo, onError);
  if (!p) return null;
  const conn = net.createConnection(sockPath, () => {
    conn.write(`${nonce}\n`);
    p.stdout!.pipe(conn);
  });
  conn.on('error', (e) => {
    onError(`capture stream: ${e.message}`);
    p.kill();
  });
  // The parent closed the stream (its decoder died, or it is stopping): stop
  // this capturer too, so it can't block on a full pipe as root. The
  // supervisor sees the exit and restarts or reports it.
  conn.on('close', () => p.kill());
  return p;
}

function startSupervisor(): void {
  sup = superviseCapture(spawnRaw, {
    permission: () => send({ t: 'permission' }),
    error: (msg) => send({ t: 'err', msg }),
    restarting: () => send({ t: 'restarting' }),
    dead: () => send({ t: 'dead' }),
    noBackend: () => send({ t: 'no_backend' }),
  });
}

function stop(): void {
  sup?.stop();
  process.exit(0);
}

process.on('message', (m: BrokerIn) => {
  if (m.t === 'init') {
    // One attempt only, valid or not: a rejected init must not be retryable by
    // a (possibly compromised) parent after it has dropped privileges.
    if (initialized) return;
    initialized = true;
    const problem = validateBrokerInit(m, dropUserOk);
    if (problem) {
      send({ t: 'err', msg: `broker: ${problem}` });
      return;
    }
    backend = m.backend;
    iface = m.iface;
    sockPath = m.sockPath;
    nonce = m.nonce;
    bin = m.bin;
    processInfo = m.processInfo;
    // Owner's decision: warn and keep capturing; refusing would break Homebrew installs.
    const problems = backend === 'none' ? [] : binaryTrust(bin);
    if (problems.length) {
      const head = `Root runs ${bin}, which a non-root user could replace`;
      console.warn(`[security] ${head}:\n${problems.map((p) => `[security]   ${p}`).join('\n')}`);
      const more = problems.length > 1 ? ` (+${problems.length - 1} more, see the server log)` : '';
      send({ t: 'notice', msg: `${head}: ${problems[0]}${more}.` });
    }
    process.once('exit', () => removeSockDir(sockPath)); // root-owned: the dropped parent can't
    startSupervisor();
    const sudoUid = Number(process.env.SUDO_UID);
    startProcessPolling(
      (entries) => send({ t: 'proc', entries }),
      (uid) => keepSocketOwner(uid, sudoUid),
    );
  } else if (m.t === 'switch') {
    if (!initialized || typeof m.iface !== 'string' || !IFACE_RE.test(m.iface)) return;
    // dumpcap reads a non-interface name as a pipe/file path; init is exempt (pre-drop, may be "any").
    if (!Object.hasOwn(os.networkInterfaces(), m.iface)) return;
    iface = m.iface;
    sup?.restart();
  } else if (m.t === 'boost') {
    noteLookupMiss();
  } else if (m.t === 'stop') {
    stop();
  }
});

// Never linger as root if the parent goes away or we're signalled.
process.on('disconnect', stop);
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
