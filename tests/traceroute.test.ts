import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('child_process', () => ({ execFile: vi.fn() }));

import { execFile } from 'child_process';
import { parseTraceroute, runTraceroute, tracerouteActive } from '../server/traceroute';

type Cb = (err: (Error & { killed?: boolean; code?: string }) | null, stdout: string, stderr: string) => void;
const mockExecFile = execFile as unknown as ReturnType<typeof vi.fn>;
const lastCb = (): Cb => mockExecFile.mock.calls.at(-1)![3] as Cb;

// Shape of real macOS `traceroute -n -q 1 -w 1` stdout (header line goes to stderr).
const SAMPLE = [' 1  192.168.1.1  2.345 ms', ' 2  *', ' 3  10.0.0.1  9.1 ms', ''].join('\n');

beforeEach(() => {
  vi.useFakeTimers();
  mockExecFile.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('parseTraceroute', () => {
  it('parses hops, including silent ones', () => {
    expect(parseTraceroute(SAMPLE)).toEqual([
      { n: 1, ip: '192.168.1.1', ms: 2.345 },
      { n: 2 },
      { n: 3, ip: '10.0.0.1', ms: 9.1 },
    ]);
  });
  it('ignores the header and garbage', () => {
    expect(parseTraceroute('traceroute to 8.8.8.8 (8.8.8.8), 30 hops max\nboom\n')).toEqual([]);
  });
});

describe('runTraceroute', () => {
  it('runs the fixed argv without a shell and clears the active state after', async () => {
    const p = runTraceroute('8.8.8.8');
    expect(tracerouteActive()).toEqual({ ip: '8.8.8.8' });
    const [bin, args, opts] = mockExecFile.mock.calls[0];
    expect(['/usr/sbin/traceroute', 'traceroute']).toContain(bin);
    expect(args).toEqual(['-n', '-q', '1', '-w', '1', '-m', '30', '8.8.8.8']);
    expect(opts.shell).toBeUndefined();
    expect(opts.timeout).toBe(40_000);
    lastCb()(null, SAMPLE, '');
    expect(await p).toEqual({ hops: parseTraceroute(SAMPLE) });
    await vi.advanceTimersByTimeAsync(3000);
    expect(tracerouteActive()).toBeNull();
  });

  it('second call while one is pending is busy', async () => {
    const p = runTraceroute('8.8.8.8');
    expect(await runTraceroute('1.1.1.1')).toEqual({ hops: [], error: 'busy' });
    expect(mockExecFile).toHaveBeenCalledTimes(1);
    lastCb()(null, '', '');
    await p;
  });

  it('keeps filtering for 3s after exit, and a new run replaces the tail', async () => {
    const p = runTraceroute('8.8.8.8');
    lastCb()(null, '', '');
    await p;
    expect(tracerouteActive()).toEqual({ ip: '8.8.8.8' });
    const p2 = runTraceroute('1.1.1.1');
    await vi.advanceTimersByTimeAsync(3000); // old timer must not clear the new run
    expect(tracerouteActive()).toEqual({ ip: '1.1.1.1' });
    lastCb()(null, '', '');
    await p2;
    await vi.advanceTimersByTimeAsync(3000);
    expect(tracerouteActive()).toBeNull();
  });

  it('rejects IPv6 and non-IPs without spawning', async () => {
    for (const ip of ['2001:4860:4860::8888', 'example.com', '8.8.8.8; rm -rf /', '-n', '']) {
      expect(await runTraceroute(ip)).toEqual({ hops: [], error: 'unsupported' });
    }
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it('timeout keeps partial hops and clears the active state', async () => {
    const p = runTraceroute('8.8.8.8');
    lastCb()(Object.assign(new Error('killed'), { killed: true }), ' 1  192.168.1.1  2.345 ms\n', '');
    expect(await p).toEqual({ hops: [{ n: 1, ip: '192.168.1.1', ms: 2.345 }], error: 'timeout' });
    await vi.advanceTimersByTimeAsync(3000);
    expect(tracerouteActive()).toBeNull();
  });

  it('a failed run reports a message and clears the active state', async () => {
    const p = runTraceroute('8.8.8.8');
    lastCb()(new Error('Command failed'), '', 'traceroute to 8.8.8.8\ntraceroute: sendto: No route to host\n');
    expect(await p).toEqual({ hops: [], error: 'traceroute: sendto: No route to host' });
    await vi.advanceTimersByTimeAsync(3000);
    expect(tracerouteActive()).toBeNull();
  });

  it('missing binary is unsupported', async () => {
    const p = runTraceroute('8.8.8.8');
    lastCb()(Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }), '', '');
    expect(await p).toEqual({ hops: [], error: 'unsupported' });
    await vi.advanceTimersByTimeAsync(3000);
    expect(tracerouteActive()).toBeNull();
  });
});
