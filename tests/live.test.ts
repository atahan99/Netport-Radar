// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { renderHook, cleanup } from '@testing-library/react';
import { LiveState, isFlight, parseServerMessage } from '../src/lib/live-state';
import { useLiveFlights, liveReconnect } from '../src/lib/live';
import { useFlightsStore } from '../src/store/flights';
import { useConnectionStore } from '../src/store/connection';
import { useTracerouteStore } from '../src/store/traceroute';
import { useBackendStore } from '../src/store/backend';
import { useToastStore } from '../src/store/toasts';
import { makeFlight } from './helpers';
import { flightEndpoints } from '../src/lib/arc';
import { PROTOCOL_VERSION } from '../src/types';

describe('LiveState', () => {
  it('init seeds from the snapshot and replaces stale flights', () => {
    const s = new LiveState();
    s.apply({ event: 'opened', flight: makeFlight({ id: 'OLD-1' }) }, 0);
    s.seed([makeFlight({ id: 'A' }), makeFlight({ id: 'B' }), { junk: true }], 10);
    expect(s.flights.map((f) => f.id)).toEqual(['A', 'B']);
    expect(s.byId.has('OLD-1')).toBe(false);
  });

  it('snapshot flights past cruise start at the hold point, not at home', () => {
    const s = new LiveState();
    s.seed(
      [makeFlight({ id: 'H', phase: 'hold' }), makeFlight({ id: 'D', phase: 'descent' }), makeFlight({ id: 'C', phase: 'cruise' })],
      0,
    );
    expect(s.flights.map((f) => [f.arcProgress, f.cruiseBase])).toEqual([[0.8, 0.8], [0.8, 0.8], [0, 0]]);
  });

  it('rejects out-of-range coordinates and missing counters', () => {
    for (const bad of [{ dstLat: 91 }, { dstLng: -181 }, { packetsTotal: undefined }, { startedAt: '0' }]) {
      expect(isFlight(makeFlight(bad as never)), JSON.stringify(bad)).toBe(false);
    }
    const s = new LiveState();
    s.apply({ event: 'opened', flight: makeFlight({ id: 'A', dstLat: 1, dstLng: 2 }) }, 0);
    s.apply({ event: 'updated', id: 'A', patch: { dstLat: 900, dstLng: 8, geoLng: 181 } }, 1);
    expect(s.byId.get('A')).toMatchObject({ dstLat: 1, dstLng: 8 });
    expect(s.byId.get('A')!.geoLng).toBeUndefined();
    const init = { type: 'init', homeAirports: [{ id: 'p', label: 'x', lat: 95, lng: 0, isVpn: false }], flights: [] };
    expect(parseServerMessage(JSON.stringify({ ...init, backend: { interfaces: 'en0' } }))).toBeNull();
    expect(parseServerMessage(JSON.stringify({ ...init, backend: { interfaces: [] } }))).toMatchObject({ homeAirports: [] });
  });

  it('pruneLanded drops expired landed flights and keeps only the newest past the cap', () => {
    const s = new LiveState();
    s.apply({ event: 'opened', flight: makeFlight({ id: 'LIVE' }) }, 0);
    ['OLD', 'L1', 'L2', 'L3'].forEach((id, i) =>
      s.apply({ event: 'opened', flight: makeFlight({ id, phase: 'landed' }) }, i === 0 ? 0 : 100 + i),
    );
    const gone = s.pruneLanded(200, 150, 2);
    expect(gone.map((f) => f.id).sort()).toEqual(['L1', 'OLD']);
    expect(s.flights.map((f) => f.id)).toEqual(['LIVE', 'L2', 'L3']);
    expect(s.byId.has('L1')).toBe(false);
    expect(s.pruneLanded(200, 150, 2)).toEqual([]);
  });

  it('a repeated opened updates the flight instead of duplicating it', () => {
    const s = new LiveState();
    s.apply({ event: 'opened', flight: makeFlight({ id: 'A', bytesTotal: 1 }) }, 0);
    s.apply({ event: 'opened', flight: makeFlight({ id: 'A', bytesTotal: 99 }) }, 5);
    expect(s.flights).toHaveLength(1);
    expect(s.byId.get('A')?.bytesTotal).toBe(99);
  });

  it('patches only known fields with matching types (no prototype pollution)', () => {
    const s = new LiveState();
    s.apply({ event: 'opened', flight: makeFlight({ id: 'A' }) }, 0);
    const patch = JSON.parse(
      '{"bytesTotal":42,"process":7,"newField":"x","id":"B","__proto__":{"polluted":true}}',
    );
    s.apply({ event: 'updated', id: 'A', patch }, 1);
    const f = s.byId.get('A') as unknown as Record<string, unknown>;
    expect(f.bytesTotal).toBe(42);
    expect(typeof f.process).toBe('string');
    expect(f.newField).toBeUndefined();
    expect(f.id).toBe('A');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('applies new optional geo-check fields absent at open, and rejects bad ones', () => {
    const s = new LiveState();
    s.apply({ event: 'opened', flight: makeFlight({ id: 'A', dstLat: 1, dstLng: 2 }) }, 0);
    s.apply(
      {
        event: 'updated',
        id: 'A',
        patch: { geoCheck: 'moved', geoLat: 35, geoLng: 139, geoCity: 'Tokyo', rttMs: 4, noDns: true, beaconMs: 60000, dstLat: 50, dstLng: 8 },
      },
      1,
    );
    const f = s.byId.get('A')!;
    expect(f).toMatchObject({ geoCheck: 'moved', geoLat: 35, geoLng: 139, geoCity: 'Tokyo', rttMs: 4, noDns: true });
    const ep = flightEndpoints({ id: 'primary', label: 'H', lat: 0, lng: 0, ip: '', isVpn: false } as never, f);
    expect([ep.endLat, ep.endLng]).toEqual([50, 8]);
    s.apply({ event: 'updated', id: 'A', patch: { geoCheck: 'bogus', rttMs: 'x', noDns: 1, beaconMs: '60' } }, 2);
    expect(f.geoCheck).toBe('moved');
    expect(f.rttMs).toBe(4);
    expect(f.noDns).toBe(true);
    expect(f.beaconMs).toBe(60000);
  });

  it('ignores malformed events and flights', () => {
    const s = new LiveState();
    for (const e of [null, 42, { event: 'opened' }, { event: 'opened', flight: { id: 'X' } }, { event: 'phase', id: 3 }]) {
      expect(() => s.apply(e as never, 0)).not.toThrow();
    }
    expect(s.flights).toHaveLength(0);
    expect(isFlight(makeFlight())).toBe(true);
  });

  it('drops unknown phases, aircraft types, unsafe colors and bad home airports', () => {
    for (const bad of [
      { phase: 'boarding' },
      { aircraftType: 'zeppelin' },
      { liveryColor: 'red;background:url(x)' },
    ]) {
      expect(isFlight(makeFlight(bad as never)), JSON.stringify(bad)).toBe(false);
    }
    const s = new LiveState();
    s.apply({ event: 'opened', flight: makeFlight({ id: 'A' }) }, 0);
    s.apply({ event: 'phase', id: 'A', phase: 'boarding' as never }, 1);
    s.apply(
      { event: 'updated', id: 'A', patch: { aircraftType: 'zeppelin', liveryColor: 'x;y', phase: 'nope' } as never },
      2,
    );
    const f = s.byId.get('A')!;
    expect([f.phase, f.aircraftType, f.liveryColor]).toEqual(['cruise', 'widebody', '#ffffff']);
    s.apply({ event: 'updated', id: 'A', patch: { aircraftType: 'cargo', liveryColor: '#ABC' } }, 3);
    expect([f.aircraftType, f.liveryColor]).toEqual(['cargo', '#ABC']);

    const home = { id: 'primary', label: 'x', lat: 1, lng: 2, ip: '', isVpn: false };
    const msg = parseServerMessage(
      JSON.stringify({ type: 'home_update', homeAirports: [home, { ...home, id: 'bad', lat: 'NaN' }, { ...home, id: 'nolabel', label: undefined }, { ...home, id: 'novpn', isVpn: 'no' }, null] }),
    );
    expect(msg).toEqual({ type: 'home_update', homeAirports: [home] });
  });

  it('parseServerMessage rejects bad frames', () => {
    for (const raw of ['null', '[]', '{}', '{"type":"batch"}', '{"type":"init","homeAirports":[]}', 'nope', 7]) {
      expect(parseServerMessage(raw), String(raw)).toBeNull();
    }
    expect(parseServerMessage('{"type":"reset"}')).toEqual({ type: 'reset' });
  });

  it('parseServerMessage accepts a full stats message and rejects a partial one', () => {
    const stats = { packetsPerSec: 5, lastPacketAgoMs: null, rejectedLines: 0, flows: 3, maxFlows: 4000, tableFull: 0, restarts: 0, wsSkipped: 0 };
    expect(parseServerMessage(JSON.stringify({ type: 'stats', stats }))).toEqual({ type: 'stats', stats });
    for (const bad of [{ flows: '3' }, { restarts: undefined }, { lastPacketAgoMs: 'now' }]) {
      expect(parseServerMessage(JSON.stringify({ type: 'stats', stats: { ...stats, ...bad } })), JSON.stringify(bad)).toBeNull();
    }
    expect(parseServerMessage('{"type":"stats"}')).toBeNull();
  });
});

// Minimal WebSocket stand-in: records instances, lets the test drive events.
class FakeWS {
  static OPEN = 1;
  static instances: FakeWS[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeWS.instances.push(this);
  }
  send() {}
  close() {
    this.readyState = 3;
    // Real sockets fire close asynchronously.
    setTimeout(() => this.onclose?.({ code: 1006, reason: '' }), 0);
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  message(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
}

describe('useLiveFlights reconnect', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeWS.instances = [];
    vi.stubGlobal('WebSocket', FakeWS);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    useFlightsStore.setState({ flights: [], selectedFlightId: null });
    useBackendStore.setState({ notices: [], stats: null }); // these tests send inits with no protocol
  });

  it('"Try now" leaves exactly one socket: the old one cannot schedule another', () => {
    renderHook(() => useLiveFlights(true));
    expect(FakeWS.instances).toHaveLength(1);
    liveReconnect.now(); // user clicks Try now while the first is still connecting
    expect(FakeWS.instances).toHaveLength(2);
    FakeWS.instances[1].open();
    vi.advanceTimersByTime(10_000); // old socket's onclose fires; no retry should follow
    expect(FakeWS.instances).toHaveLength(2);
  });

  it('the attempt counter keeps counting through an outage and resets on connect', () => {
    renderHook(() => useLiveFlights(true));
    const seen: number[] = [];
    for (let i = 0; i < 3; i++) {
      FakeWS.instances.at(-1)!.close();
      vi.advanceTimersByTime(3100);
      seen.push(useConnectionStore.getState().attempt);
    }
    expect(seen).toEqual([2, 3, 4]);
    FakeWS.instances.at(-1)!.open();
    expect(useConnectionStore.getState()).toMatchObject({ reconnecting: false, attempt: 0 });
  });

  it('moves ?token from the URL into sessionStorage and uses it for the socket', () => {
    history.replaceState(null, '', '/?token=s3cret&x=1');
    renderHook(() => useLiveFlights(true));
    expect(location.search).toBe('?x=1');
    expect(FakeWS.instances[0].url).toContain('token=s3cret');
    FakeWS.instances[0].close();
    vi.advanceTimersByTime(3100);
    expect(FakeWS.instances[1].url).toContain('token=s3cret');
    sessionStorage.clear();
    history.replaceState(null, '', '/');
  });

  it('pruning or a reset clears a selection whose flight is gone', () => {
    renderHook(() => useLiveFlights(true));
    const ws = FakeWS.instances[0];
    ws.open();
    const base = { homeAirports: [], backend: { capture: 'tshark', dpiMode: 'full', iface: 'en0', interfaces: [] } };
    ws.message({ type: 'init', ...base, flights: [makeFlight({ id: 'A' }), makeFlight({ id: 'B' })] });
    vi.advanceTimersByTime(200);
    useFlightsStore.getState().selectFlight('A');
    ws.message({ type: 'batch', events: [{ event: 'closed', id: 'A', bytesTotal: 1, durationMs: 1 }] });
    vi.advanceTimersByTime(200);
    expect(useFlightsStore.getState().selectedFlightId).toBe('A'); // still lingering
    vi.advanceTimersByTime(63_000); // past LANDED_TTL_MS → pruned
    expect(useFlightsStore.getState().flights.map((f) => f.id)).toEqual(['B']);
    expect(useFlightsStore.getState().selectedFlightId).toBeNull();
  });

  it('a hidden tab (no animation frames) still prunes and retires landed flights', () => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    useFlightsStore.setState({ retired: [] });
    renderHook(() => useLiveFlights(true));
    const ws = FakeWS.instances[0];
    ws.open();
    const base = { homeAirports: [], backend: { capture: 'tshark', dpiMode: 'full', iface: 'en0', interfaces: [] } };
    ws.message({ type: 'init', ...base, flights: [makeFlight({ id: 'A' }), makeFlight({ id: 'B' })] });
    ws.message({ type: 'batch', events: [{ event: 'closed', id: 'A', bytesTotal: 1, durationMs: 1 }] });
    vi.advanceTimersByTime(63_000);
    expect(useFlightsStore.getState().retired.map((f) => f.id)).toEqual(['A']);
    expect(useFlightsStore.getState().flights.map((f) => f.id)).toEqual(['B']);
  });

  it('pushes the store only when the server sent something', () => {
    renderHook(() => useLiveFlights(true));
    const ws = FakeWS.instances[0];
    ws.open();
    const base = { homeAirports: [], backend: { capture: 'tshark', dpiMode: 'full', iface: 'en0', interfaces: [] } };
    ws.message({ type: 'init', ...base, flights: [makeFlight({ id: 'A' })] });
    vi.advanceTimersByTime(200);
    const pushed = useFlightsStore.getState().flights;
    vi.advanceTimersByTime(1500); // idle: nothing arrives
    expect(useFlightsStore.getState().flights).toBe(pushed);
    ws.message({ type: 'batch', events: [{ event: 'updated', id: 'A', patch: { bytesTotal: 7 } }] });
    vi.advanceTimersByTime(200);
    expect(useFlightsStore.getState().flights).not.toBe(pushed);
    expect(useFlightsStore.getState().flights[0].bytesTotal).toBe(7);
  });

  it('a reset retires all flights so session stats keep them', () => {
    useFlightsStore.setState({ retired: [] });
    renderHook(() => useLiveFlights(true));
    const ws = FakeWS.instances[0];
    ws.open();
    const base = { homeAirports: [], backend: { capture: 'tshark', dpiMode: 'full', iface: 'en0', interfaces: [] } };
    ws.message({ type: 'init', ...base, flights: [makeFlight({ id: 'A' }), makeFlight({ id: 'B' })] });
    ws.message({ type: 'batch', events: [{ event: 'closed', id: 'A', bytesTotal: 1, durationMs: 1 }] });
    vi.advanceTimersByTime(200);
    ws.message({ type: 'reset' });
    expect(useFlightsStore.getState().retired.map((f) => f.id).sort()).toEqual(['A', 'B']);
  });

  it('a new flight clears the capture-dead banner', () => {
    renderHook(() => useLiveFlights(true));
    const ws = FakeWS.instances[0];
    ws.open();
    ws.message({ type: 'error', code: 'capture_dead', message: 'Capture keeps dying' });
    expect(useBackendStore.getState().error?.code).toBe('capture_dead');
    ws.message({ type: 'batch', events: [{ event: 'opened', flight: makeFlight({ id: 'NEW' }) }] });
    expect(useBackendStore.getState().error).toBeNull();
  });

  it('routes untrusted_binary to the standing notice, other unknown codes to a toast', () => {
    useToastStore.setState({ toasts: [] });
    renderHook(() => useLiveFlights(true));
    const ws = FakeWS.instances[0];
    ws.open();
    ws.message({ type: 'error', code: 'untrusted_binary', message: 'root runs a replaceable tshark' });
    const notice = [{ code: 'untrusted_binary', message: 'root runs a replaceable tshark' }];
    expect(useBackendStore.getState().notices).toEqual(notice);
    expect(useBackendStore.getState().error).toBeNull();
    expect(useToastStore.getState().toasts).toEqual([]);
    // An init (every connect) clears errors but leaves the notice alone.
    ws.message({ type: 'init', protocol: PROTOCOL_VERSION, homeAirports: [], backend: { capture: 'tshark', dpiMode: 'full', iface: 'en0', interfaces: [] }, flights: [] });
    expect(useBackendStore.getState().notices).toEqual(notice);
    ws.message({ type: 'error', code: 'capture_error', message: 'hiccup' });
    expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual(['hiccup']);
    useBackendStore.setState({ notices: [] });
    useToastStore.setState({ toasts: [] });
  });

  it('an init from another protocol version (or none) sets a standing warning; a matching one clears it', () => {
    renderHook(() => useLiveFlights(true));
    const ws = FakeWS.instances[0];
    ws.open();
    const base = { type: 'init', homeAirports: [], backend: { capture: 'tshark', dpiMode: 'full', iface: 'en0', interfaces: [] }, flights: [] };
    const codes = () => useBackendStore.getState().notices.map((n) => n.code);
    ws.message(base); // a server older than the field
    expect(codes()).toEqual(['protocol_mismatch']);
    ws.message({ ...base, protocol: PROTOCOL_VERSION + 1 });
    expect(codes()).toEqual(['protocol_mismatch']);
    expect(useBackendStore.getState().notices[0].message).toContain(`server ${PROTOCOL_VERSION + 1}`);
    ws.message({ ...base, protocol: PROTOCOL_VERSION });
    expect(codes()).toEqual([]);
  });

  it('stats reach the backend store and are dropped when the socket closes', () => {
    renderHook(() => useLiveFlights(true));
    const ws = FakeWS.instances[0];
    ws.open();
    const stats = { packetsPerSec: 5, lastPacketAgoMs: 100, rejectedLines: 0, flows: 3, maxFlows: 4000, tableFull: 0, restarts: 0, wsSkipped: 0 };
    ws.message({ type: 'stats', stats });
    expect(useBackendStore.getState().stats).toEqual(stats);
    ws.close();
    vi.advanceTimersByTime(1);
    expect(useBackendStore.getState().stats).toBeNull();
  });

  it('init retires flights missing from the snapshot and clears traceroutes', () => {
    useFlightsStore.setState({ retired: [] });
    renderHook(() => useLiveFlights(true));
    const ws1 = FakeWS.instances[0];
    ws1.open();
    const base = { homeAirports: [], backend: { capture: 'tshark', dpiMode: 'full', iface: 'en0', interfaces: [] } };
    ws1.message({ type: 'init', ...base, flights: [makeFlight({ id: 'A' }), makeFlight({ id: 'B' })] });
    useTracerouteStore.getState().start('A');
    ws1.close();
    vi.advanceTimersByTime(3100);
    const ws2 = FakeWS.instances[1];
    ws2.open();
    // A finished while offline; the restarted server reuses its id for a new connection.
    const reusedA = makeFlight({ id: 'A', startedAt: makeFlight().startedAt + 60_000 });
    ws2.message({ type: 'init', ...base, flights: [makeFlight({ id: 'B' }), reusedA] });
    expect(useFlightsStore.getState().retired.map((f) => f.id)).toEqual(['A']);
    expect(useTracerouteStore.getState().byId).toEqual({});
  });

  it('init after a reconnect replaces the flight list with the snapshot', () => {
    renderHook(() => useLiveFlights(true));
    const ws1 = FakeWS.instances[0];
    ws1.open();
    const base = { homeAirports: [], backend: { capture: 'tshark', dpiMode: 'full', iface: 'en0', interfaces: [] } };
    ws1.message({ type: 'init', ...base, flights: [] });
    ws1.message({ type: 'batch', events: [{ event: 'opened', flight: makeFlight({ id: 'STALE' }) }] });
    ws1.close();
    vi.advanceTimersByTime(3100); // retry
    const ws2 = FakeWS.instances[1];
    ws2.open();
    ws2.message({ type: 'init', ...base, flights: [makeFlight({ id: 'FRESH' })] });
    vi.advanceTimersByTime(200); // let the rAF loop push to the store
    expect(useFlightsStore.getState().flights.map((f) => f.id)).toEqual(['FRESH']);
  });
});
