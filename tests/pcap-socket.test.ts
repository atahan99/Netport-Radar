import { describe, it, expect, afterEach } from 'vitest';
import net from 'net';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, chmodSync, statSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { startPcapReceiver, makeSockPath, removeSockDir } from '../server/pcap-socket';
import { SOCK_PATH_RE } from '../server/broker-protocol';

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((f) => f()));

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'netport-pcap-'));
  const path = join(dir, 'pcap.sock');
  const got: string[] = [];
  const server = await startPcapReceiver(path, (sock) => {
    let buf = '';
    sock.on('data', (d) => (buf += d.toString()));
    sock.on('end', () => got.push(buf));
  });
  cleanups.push(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { path, got };
}

function sendAndClose(path: string, payload: string): Promise<void> {
  return new Promise((resolve) => {
    const c = net.createConnection(path, () => c.end(payload));
    c.on('close', () => resolve());
    c.on('error', () => resolve());
  });
}

describe('startPcapReceiver', () => {
  it('passes each connection\'s stream to onStream from its first byte', async () => {
    const { path, got } = await setup();
    await sendAndClose(path, 'PCAPDATA');
    await new Promise((r) => setTimeout(r, 50));
    expect(got).toEqual(['PCAPDATA']);
  });
});

describe('startDecoder (tcpdump text over the broker socket)', () => {
  it('parses lines from the stream', async () => {
    const { PassThrough } = await import('stream');
    const { startDecoder } = await import('../server/capture');
    const input = new PassThrough();
    const pkts: unknown[] = [];
    startDecoder('tcpdump', input, new Set(['10.2.0.2']), (p) => pkts.push(p), () => {});
    input.write('IP 10.2.0.2.50382 > 160.79.104.10.443: Flags [S], seq 1, win 2048, length 0\n');
    await new Promise((r) => setTimeout(r, 20));
    expect(pkts).toHaveLength(1);
  });
});


describe('makeSockPath / removeSockDir', () => {
  it('makes a 0700 dir under /tmp owned by the caller (root under sudo, never chowned)', () => {
    const p = makeSockPath();
    cleanups.push(() => removeSockDir(p));
    expect(p).toMatch(SOCK_PATH_RE);
    const st = statSync(join(p, '..'));
    expect(st.mode & 0o777).toBe(0o700);
    expect(st.uid).toBe(process.getuid!());
  });

  it('removes the dir, and never throws when it cannot (unprivileged parent after the drop)', () => {
    const p = makeSockPath();
    removeSockDir(p);
    expect(existsSync(join(p, '..'))).toBe(false);
    const dir = mkdtempSync(join(tmpdir(), 'netport-ro-'));
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, 'sub', 'f'), '');
    chmodSync(join(dir, 'sub'), 0o500);
    cleanups.push(() => {
      chmodSync(join(dir, 'sub'), 0o700);
      rmSync(dir, { recursive: true, force: true });
    });
    expect(() => removeSockDir(join(dir, 'sub', 'pcap.sock'))).not.toThrow();
  });
});
