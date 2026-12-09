import { describe, it, expect, afterEach, vi } from 'vitest';
import { WebSocket } from 'ws';
import { WsHub, parseClientMessage, verifyClient } from '../server/ws';
import { PROTOCOL_VERSION, type BackendInfo, type HomeAirport, type ServerMessage } from '../src/types';

const HOME: HomeAirport[] = [{ id: 'primary', label: 'Home', lat: 0, lng: 0, ip: '', isVpn: false }];
const BACKEND: BackendInfo = { capture: 'tshark', dpiMode: 'full', iface: 'en0', interfaces: ['en0'] };

let portSeq = 18100;
const hubs: WsHub[] = [];
function makeHub(token: string | null): { hub: WsHub; port: number } {
  const port = portSeq++;
  const hub = new WsHub(port, () => ({ homeAirports: HOME, backend: BACKEND, flights: [] }), {
    host: '127.0.0.1',
    token,
  });
  hubs.push(hub);
  return { hub, port };
}

// Resolve with the first N messages received, or reject if the handshake fails.
function connect(
  port: number,
  opts: { origin?: string; path?: string; want?: number } = {},
): Promise<{ ws: WebSocket; msgs: ServerMessage[] }> {
  const want = opts.want ?? 1;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${opts.path ?? ''}`, {
      headers: opts.origin ? { Origin: opts.origin } : {},
    });
    const msgs: ServerMessage[] = [];
    ws.on('message', (d) => {
      msgs.push(JSON.parse(d.toString()) as ServerMessage);
      if (msgs.length >= want) resolve({ ws, msgs });
    });
    ws.on('error', () => reject(new Error('rejected')));
    ws.on('unexpected-response', () => reject(new Error('rejected')));
  });
}

afterEach(() => {
  for (const h of hubs.splice(0)) h.stop();
});

describe('WsHub protocol', () => {
  it('sends init with the provided home + backend on connect', async () => {
    const { port } = makeHub(null);
    const { ws, msgs } = await connect(port);
    expect(msgs[0].type).toBe('init');
    expect(msgs[0]).toMatchObject({ protocol: PROTOCOL_VERSION, homeAirports: HOME, backend: BACKEND });
    ws.close();
  });

  it('broadcasts capture stats with its own skipped-send count', async () => {
    const { hub, port } = makeHub(null);
    const { ws } = await connect(port);
    const next = new Promise<ServerMessage>((resolve) => ws.once('message', (d) => resolve(JSON.parse(d.toString()) as ServerMessage)));
    const stats = { packetsPerSec: 5, lastPacketAgoMs: 120, rejectedLines: 1, flows: 3, maxFlows: 4000, tableFull: 0, restarts: 2 };
    hub.stats(stats);
    expect(await next).toEqual({ type: 'stats', stats: { ...stats, wsSkipped: 0 } });
    ws.close();
  });

  it('replays the last error to late joiners', async () => {
    const { hub, port } = makeHub(null);
    hub.error('capture_permission', 'needs sudo');
    const { ws, msgs } = await connect(port, { want: 2 });
    expect(msgs[0].type).toBe('init');
    expect(msgs[1]).toMatchObject({ type: 'error', code: 'capture_permission' });
    ws.close();
  });

  it('closes a connection that sends an oversized frame (maxPayload)', async () => {
    const { port } = makeHub(null);
    const { ws } = await connect(port);
    const closed = new Promise<number>((resolve) => ws.on('close', (code) => resolve(code)));
    ws.send('x'.repeat(5000)); // > 4096
    expect(await closed).toBe(1009); // message too big
  });
});

describe('WsHub security gate', () => {
  it('loopback mode: no-Origin and localhost Origins allowed, foreign Origin rejected', async () => {
    const { port } = makeHub(null);
    await expect(connect(port)).resolves.toBeDefined(); // no Origin (CLI tools)
    await expect(connect(port, { origin: 'http://localhost:5173' })).resolves.toBeDefined();
    await expect(connect(port, { origin: 'https://evil.example' })).rejects.toThrow('rejected');
  });

  it('refuses connections beyond 16 concurrent clients', async () => {
    const { port } = makeHub(null);
    const open = [];
    for (let i = 0; i < 16; i++) open.push((await connect(port)).ws);
    await expect(connect(port)).rejects.toThrow('rejected');
    const closed = new Promise((r) => open[0].once('close', r));
    open[0].close();
    await closed;
    await new Promise((r) => setTimeout(r, 50)); // server side sees the close
    await expect(connect(port)).resolves.toBeDefined();
    for (const ws of open) ws.close();
  });

  it('token mode: connection requires the boot token', async () => {
    const { port } = makeHub('s3cr3t');
    await expect(connect(port)).rejects.toThrow('rejected'); // no token
    await expect(connect(port, { path: '/?token=wrong' })).rejects.toThrow('rejected');
    await expect(connect(port, { path: '/?token=s3cr3t' })).resolves.toBeDefined();
  });
});

describe('verifyClient', () => {
  it('token mode: an unparseable request target is refused, not thrown', () => {
    const opts = { host: '0.0.0.0', token: 's3cr3t' };
    for (const url of ['//:1', '//', 'http://[', '/?token=s3cr3t%']) {
      expect(verifyClient(opts, { req: { url } as never }), url).toBe(false);
    }
    expect(verifyClient(opts, { req: { url: '/?token=s3cr3t' } as never })).toBe(true);
  });
});

describe('WsHub inbound validation', () => {
  it('parseClientMessage accepts only well-formed messages', () => {
    expect(parseClientMessage('{"type":"export"}')).toEqual({ type: 'export' });
    expect(parseClientMessage('{"type":"switch_iface","iface":"en0"}')).toEqual({
      type: 'switch_iface',
      iface: 'en0',
    });
    expect(parseClientMessage('{"type":"traceroute","id":"CHR-4F2A"}')).toEqual({ type: 'traceroute', id: 'CHR-4F2A' });
    for (const bad of [
      '{"type":"traceroute"}',
      '{"type":"traceroute","id":42}',
      '{"type":"traceroute","id":""}',
      `{"type":"traceroute","id":"${'a'.repeat(33)}"}`,
      'null',
      '[]',
      '{}',
      '42',
      '"x"',
      'not json',
      '{"type":"switch_iface"}',
      '{"type":"switch_iface","iface":123}',
      '{"type":"switch_iface","iface":""}',
      `{"type":"switch_iface","iface":"${'a'.repeat(65)}"}`,
      '{"type":"nope"}',
    ]) {
      expect(parseClientMessage(bad), bad).toBeNull();
    }
  });

  it('survives malformed frames and a throwing handler, and keeps serving clients', async () => {
    const { hub, port } = makeHub(null);
    let calls = 0;
    hub.onClient = () => {
      calls++;
      throw new Error('handler bug');
    };
    const { ws } = await connect(port);
    for (const f of ['null', '{}', '{"type":"switch_iface"}', '{"type":"switch_iface","iface":7}']) {
      ws.send(f);
    }
    ws.send('{"type":"export"}'); // valid → reaches the (throwing) handler
    await new Promise((r) => setTimeout(r, 100));
    expect(calls).toBe(1);
    await expect(connect(port)).resolves.toBeDefined();
    ws.close();
  });

  it('passes each connection its own socket to onClient', async () => {
    const { hub, port } = makeHub(null);
    const seen: unknown[] = [];
    hub.onClient = (_m, _r, client) => void seen.push(client);
    const a = await connect(port);
    const b = await connect(port);
    for (const c of [a, b, a]) {
      c.ws.send('{"type":"export"}');
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(seen).toHaveLength(3);
    expect(seen[0]).toBe(seen[2]);
    expect(seen[0]).not.toBe(seen[1]);
    a.ws.close();
    b.ws.close();
  });

  it('answers export_busy without asking onClient to build an export while one is in flight', async () => {
    const { hub, port } = makeHub(null);
    const onClient = vi.fn();
    hub.onClient = onClient;
    const other = { readyState: 1, bufferedAmount: 0, send: vi.fn(), terminate: vi.fn() };
    (hub as unknown as { sendTo: (ws: unknown, m: ServerMessage) => void }).sendTo(other, { type: 'log', ndjson: 'x' });
    const { ws, msgs } = await connect(port);
    ws.send('{"type":"export"}');
    await new Promise((r) => setTimeout(r, 100));
    expect(onClient).not.toHaveBeenCalled();
    expect(msgs[1]).toMatchObject({ type: 'error', code: 'export_busy' });
    other.send.mock.calls[0][1](); // export flushed
    ws.send('{"type":"export"}');
    await new Promise((r) => setTimeout(r, 100));
    expect(onClient).toHaveBeenCalledOnce();
    ws.close();
  });

  it('reset drops events queued by the old capture', async () => {
    const { hub, port } = makeHub(null);
    const { ws, msgs } = await connect(port);
    hub.enqueue({ event: 'opened', flight: {} } as never);
    hub.reset();
    hub.broadcastInit();
    await new Promise((r) => setTimeout(r, 250)); // > one flush interval
    expect(msgs.map((m) => m.type)).toEqual(['init', 'reset', 'init']);
    ws.close();
  });

  it('a notice reaches connected clients but is not replayed to late joiners', async () => {
    const { hub, port } = makeHub(null);
    const first = await connect(port);
    hub.notice('capture_error', 'table full');
    await new Promise((r) => setTimeout(r, 50));
    expect(first.msgs.map((m) => m.type)).toEqual(['init', 'error']);
    const late = await connect(port);
    await new Promise((r) => setTimeout(r, 50));
    expect(late.msgs.map((m) => m.type)).toEqual(['init']);
    first.ws.close();
    late.ws.close();
  });

  it('a standing notice is replayed to every later client', async () => {
    const { hub, port } = makeHub(null);
    hub.notice('untrusted_binary', 'root runs a replaceable binary', true);
    for (let i = 0; i < 2; i++) {
      const { ws, msgs } = await connect(port, { want: 2 });
      expect(msgs[1]).toMatchObject({ type: 'error', code: 'untrusted_binary' });
      ws.close();
    }
  });

  it('a repeated export request from a client past the drop limit disconnects it', () => {
    const { hub } = makeHub(null);
    const stuck = { readyState: 1, bufferedAmount: 9 << 20, send: vi.fn(), terminate: vi.fn() };
    (hub as unknown as { sendTo: (ws: unknown, m: ServerMessage) => void }).sendTo(stuck, { type: 'log', ndjson: 'x' });
    expect(stuck.terminate).toHaveBeenCalled();
    expect(stuck.send).not.toHaveBeenCalled();
  });

  it('stops replaying an error once cleared', async () => {
    const { hub, port } = makeHub(null);
    hub.error('capture_error', 'restarting');
    hub.clearError();
    const { ws, msgs } = await connect(port);
    await new Promise((r) => setTimeout(r, 50));
    expect(msgs.map((m) => m.type)).toEqual(['init']);
    ws.close();
  });
});

describe('WsHub backpressure and readiness', () => {
  it('skips a slow client past 1 MB buffered and disconnects it past 8 MB', () => {
    const { hub } = makeHub(null);
    const push = (hub as unknown as { push: (ws: unknown, d: string) => void }).push.bind(hub);
    const mk = (bufferedAmount: number) => ({ readyState: 1, bufferedAmount, send: vi.fn(), terminate: vi.fn() });
    const fast = mk(0), slow = mk(2 << 20), stuck = mk(9 << 20);
    push(fast, 'x'); push(slow, 'x'); push(stuck, 'x');
    expect(fast.send).toHaveBeenCalled();
    expect(slow.send).not.toHaveBeenCalled();
    expect(slow.terminate).not.toHaveBeenCalled();
    expect(stuck.terminate).toHaveBeenCalled();
  });

  // Fake socket whose bufferedAmount the test controls; records what was sent.
  const fakeWs = (bufferedAmount = 0) => {
    const sent: { type: string; code?: string }[] = [];
    const cbs: ((err?: Error) => void)[] = [];
    const ws = {
      readyState: 1,
      bufferedAmount,
      sent,
      cbs,
      terminate: vi.fn(),
      send: vi.fn((d: string, cb?: (err?: Error) => void) => {
        sent.push(JSON.parse(d));
        if (cb) cbs.push(cb);
      }),
    };
    return ws;
  };
  const internals = (hub: WsHub) => {
    const h = hub as unknown as { push: (ws: unknown, d: string) => void; sendTo: (ws: unknown, m: ServerMessage) => void };
    return { push: h.push.bind(hub), sendTo: h.sendTo.bind(hub) };
  };
  const BATCH = JSON.stringify({ type: 'batch', events: [] });

  it('resyncs a client with a fresh init once it drains after skipped batches', () => {
    const { hub } = makeHub(null);
    const { push } = internals(hub);
    const ws = fakeWs(2 << 20);
    push(ws, BATCH); // skipped
    expect(ws.sent).toEqual([]);
    ws.bufferedAmount = 0;
    push(ws, BATCH);
    expect(ws.sent.map((m) => m.type)).toEqual(['init', 'batch']);
    push(ws, BATCH);
    expect(ws.sent.map((m) => m.type)).toEqual(['init', 'batch', 'batch']); // one resync only
  });

  it('never terminates a client while its export is in flight, then resyncs it', () => {
    const { hub } = makeHub(null);
    const { push, sendTo } = internals(hub);
    const ws = fakeWs(0);
    sendTo(ws, { type: 'log', ndjson: 'x' });
    expect(ws.sent.map((m) => m.type)).toEqual(['log']);
    ws.bufferedAmount = 70 << 20; // the export frame itself
    push(ws, BATCH);
    expect(ws.terminate).not.toHaveBeenCalled();
    expect(ws.sent).toHaveLength(1);
    ws.bufferedAmount = 0;
    ws.cbs[0](); // export flushed
    push(ws, BATCH);
    expect(ws.sent.map((m) => m.type)).toEqual(['log', 'init', 'batch']);
  });

  it('terminates a client whose export never drains', () => {
    vi.useFakeTimers();
    const { hub } = makeHub(null);
    const { sendTo } = internals(hub);
    const ws = fakeWs(0);
    sendTo(ws, { type: 'log', ndjson: 'x' });
    vi.advanceTimersByTime(60_000);
    expect(ws.terminate).toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('answers an export with an error when the client is too far behind or already exporting', () => {
    const { hub } = makeHub(null);
    const { sendTo } = internals(hub);
    const behind = fakeWs(2 << 20);
    sendTo(behind, { type: 'log', ndjson: 'x' });
    expect(behind.sent).toEqual([expect.objectContaining({ type: 'error', code: 'export_busy' })]);
    const busy = fakeWs(0);
    sendTo(busy, { type: 'log', ndjson: 'x' });
    sendTo(busy, { type: 'log', ndjson: 'x' });
    expect(busy.sent.map((m) => m.type)).toEqual(['log', 'error']);
    const other = fakeWs(0); // one export in flight hub-wide
    sendTo(other, { type: 'log', ndjson: 'x' });
    expect(other.sent.map((m) => m.type)).toEqual(['error']);
    busy.cbs[0]();
    sendTo(other, { type: 'log', ndjson: 'x' });
    expect(other.sent.map((m) => m.type)).toEqual(['error', 'log']);
  });

  it('refuses connections until marked ready', async () => {
    const port = portSeq++;
    const hub = new WsHub(port, () => ({ homeAirports: HOME, backend: BACKEND, flights: [] }), { host: '127.0.0.1', token: null, ready: false });
    hubs.push(hub);
    await expect(connect(port)).rejects.toThrow('rejected');
    hub.markReady();
    await expect(connect(port)).resolves.toBeDefined();
  });
});
