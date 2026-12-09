// server/pcap-socket.ts
// Receiving end of the broker's pcap streams. Listens on a Unix socket inside a
// root-owned 0700 directory, so only root (the broker) can connect to it.

import net from 'net';
import { mkdtempSync, rmSync, statSync } from 'fs';
import { dirname, join } from 'path';

// Called while still root: the dir stays root-owned 0700 under /tmp (sticky,
// root-owned; TMPDIR may be user-owned), so after the drop no user process can
// swap the socket for a symlink that root's connect() would follow. The parent
// keeps its listening fd; accept() needs no path access.
export function makeSockPath(): string {
  // Without root ownership + the sticky bit (some containers), another user could
  // rename our dir away and plant a symlink for root to follow.
  const t = statSync('/tmp');
  if (t.uid !== 0 || !(t.mode & 0o1000)) throw new Error('/tmp must be root-owned with the sticky bit for brokered capture');
  return join(mkdtempSync('/tmp/netport-'), 'pcap.sock');
}

// The broker (root) removes the dir on exit; the dropped parent can't, so this
// never throws.
export function removeSockDir(sockPath: string): void {
  try {
    rmSync(dirname(sockPath), { recursive: true, force: true });
  } catch {
    /* not ours to remove any more */
  }
}

export function startPcapReceiver(path: string, onStream: (sock: net.Socket) => void): Promise<net.Server> {
  const server = net.createServer((sock) => {
    sock.on('error', () => {});
    onStream(sock);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => resolve(server));
  });
}
