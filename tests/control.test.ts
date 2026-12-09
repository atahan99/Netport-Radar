import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { makeClientHandler, type ControlDeps } from '../server/control';
import type { ServerMessage } from '../src/types';

function setup(over: Partial<ControlDeps> = {}) {
  const deps = {
    replay: false,
    currentIface: () => 'en0',
    interfaces: () => ['en0', 'utun4'],
    exportNdjson: vi.fn(() => 'LOG'),
    switchIface: vi.fn(),
    getFlight: vi.fn((id: string) => (id === 'lan' ? { dstIp: '192.168.1.9', isLan: true } : id === 'f1' ? { dstIp: '1.1.1.1', isLan: false } : undefined)),
    runTraceroute: vi.fn(() => Promise.resolve({ hops: [{ n: 1, ip: '1.1.1.1', ms: 2 }] })),
    ...over,
  };
  const handle = makeClientHandler(deps);
  // One reply list per connection; the object itself is the connection's identity.
  const client = () => {
    const replies: ServerMessage[] = [];
    return { replies, send: (msg: Parameters<typeof handle>[0]) => handle(msg, (m) => replies.push(m), replies) };
  };
  return { deps, client };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
});
afterEach(() => vi.useRealTimers());

describe('client control messages', () => {
  it('export: one per 2 s across all connections, export_busy in between', () => {
    const { deps, client } = setup();
    const a = client();
    const b = client();
    a.send({ type: 'export' });
    expect(a.replies).toEqual([{ type: 'log', ndjson: 'LOG' }]);
    vi.advanceTimersByTime(1999);
    b.send({ type: 'export' });
    expect(b.replies).toMatchObject([{ type: 'error', code: 'export_busy' }]);
    expect(deps.exportNdjson).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    b.send({ type: 'export' });
    expect(b.replies.at(-1)).toEqual({ type: 'log', ndjson: 'LOG' });
  });

  it('switch_iface: one per 2 s across all connections, dropped silently in between', () => {
    const { deps, client } = setup();
    const a = client();
    const b = client();
    a.send({ type: 'switch_iface', iface: 'utun4' });
    b.send({ type: 'switch_iface', iface: 'utun4' });
    expect(deps.switchIface.mock.calls).toEqual([['utun4']]);
    expect(b.replies).toEqual([]);
    vi.advanceTimersByTime(2000);
    b.send({ type: 'switch_iface', iface: 'utun4' });
    expect(deps.switchIface).toHaveBeenCalledTimes(2);
  });

  it('switch_iface and export do not throttle each other', () => {
    const { deps, client } = setup();
    const a = client();
    a.send({ type: 'switch_iface', iface: 'utun4' });
    a.send({ type: 'export' });
    expect(deps.switchIface).toHaveBeenCalledTimes(1);
    expect(a.replies).toEqual([{ type: 'log', ndjson: 'LOG' }]);
  });

  it('switch_iface: an unknown interface gets bad_iface and uses no slot', () => {
    const { deps, client } = setup();
    const a = client();
    a.send({ type: 'switch_iface', iface: 'x'.repeat(50) });
    expect(a.replies).toEqual([{ type: 'error', code: 'bad_iface', message: `Unknown interface "${'x'.repeat(32)}"` }]);
    a.send({ type: 'switch_iface', iface: 'utun4' });
    expect(deps.switchIface.mock.calls).toEqual([['utun4']]);
  });

  it('switch_iface: the current interface is a no-op and uses no slot', () => {
    const { deps, client } = setup();
    const a = client();
    a.send({ type: 'switch_iface', iface: 'en0' });
    expect(a.replies).toEqual([]);
    expect(deps.switchIface).not.toHaveBeenCalled();
    a.send({ type: 'switch_iface', iface: 'utun4' });
    expect(deps.switchIface).toHaveBeenCalledTimes(1);
  });

  it('switch_iface: ignored during a replay, even for a listed interface', () => {
    const { deps, client } = setup({ replay: true });
    const a = client();
    a.send({ type: 'switch_iface', iface: 'utun4' });
    a.send({ type: 'switch_iface', iface: 'nope' });
    expect(a.replies).toEqual([]);
    expect(deps.switchIface).not.toHaveBeenCalled();
  });

  it('traceroute: one per 2 s per connection, busy in between; other connections are not held up', async () => {
    const { deps, client } = setup();
    const a = client();
    const b = client();
    a.send({ type: 'traceroute', id: 'f1' });
    a.send({ type: 'traceroute', id: 'f1' });
    expect(a.replies).toEqual([{ type: 'traceroute_result', id: 'f1', hops: [], error: 'busy' }]);
    b.send({ type: 'traceroute', id: 'f1' });
    expect(b.replies).toEqual([]);
    expect(deps.runTraceroute.mock.calls).toEqual([['1.1.1.1'], ['1.1.1.1']]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(b.replies).toEqual([{ type: 'traceroute_result', id: 'f1', hops: [{ n: 1, ip: '1.1.1.1', ms: 2 }] }]);
    a.send({ type: 'traceroute', id: 'f1' });
    expect(deps.runTraceroute).toHaveBeenCalledTimes(3);
  });

  it('traceroute: targets come from the flow table; unknown and LAN flights are refused', () => {
    const { deps, client } = setup();
    const a = client();
    const b = client();
    a.send({ type: 'traceroute', id: 'gone' });
    b.send({ type: 'traceroute', id: 'lan' });
    expect(a.replies).toEqual([{ type: 'traceroute_result', id: 'gone', hops: [], error: 'not found' }]);
    expect(b.replies).toEqual([{ type: 'traceroute_result', id: 'lan', hops: [], error: 'unsupported' }]);
    expect(deps.runTraceroute).not.toHaveBeenCalled();
  });
});
