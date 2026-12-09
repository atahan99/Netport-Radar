import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';

// Keep reverse-DNS + process lookup off the network / OS so tests are hermetic.
vi.mock('dns/promises', () => ({ reverse: vi.fn().mockRejectedValue(new Error('no dns')) }));
vi.mock('../server/geo', async (orig) => ({
  ...(await orig<typeof import('../server/geo')>()),
  geoLookup: (ip: string) =>
    ip === '8.8.8.8' || ip === '9.9.9.9'
      ? { lat: 35.7, lng: 139.7, country: 'JP', city: 'Tokyo', org: 'X', asn: '1', confidence: 'city' }
      : null,
}));
vi.mock('../server/process-names', () => ({
  lookupProcess: vi.fn(() => null),
  startProcessPolling: vi.fn(),
  stopProcessPolling: vi.fn(),
  noteLookupMiss: vi.fn(),
}));

import { FlowTracker, type FlowTrackerOpts } from '../server/flow-tracker';
import { lookupProcess } from '../server/process-names';
import type { RawPacket } from '../server/capture';
import type { FlightEvent, HomeAirport } from '../src/types';

const mockLookup = lookupProcess as Mock;
const HOME: HomeAirport = { id: 'primary', label: 'Istanbul', lat: 41, lng: 29, ip: '192.168.1.5', isVpn: false };

function pkt(over: Partial<RawPacket> = {}): RawPacket {
  return {
    srcIp: '192.168.1.5',
    dstIp: '8.8.8.8',
    srcPort: 50000,
    dstPort: 443,
    protocol: 'TCP',
    detectedProtocol: 'HTTPS',
    length: 100,
    direction: 'outbound',
    isIPv6: false,
    ...over,
  };
}

function setup(extra: Partial<FlowTrackerOpts> = {}) {
  const events: FlightEvent[] = [];
  const tracker = new FlowTracker({
    getHomeAirports: () => [HOME],
    onEvent: (e) => events.push(e),
    onSourceIp: () => {},
    ...extra,
  });
  return { events, tracker };
}

const opened = (events: FlightEvent[]) =>
  events.find((e): e is Extract<FlightEvent, { event: 'opened' }> => e.event === 'opened');

beforeEach(() => {
  vi.useFakeTimers();
  mockLookup.mockReturnValue(null);
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('DNS hold (taxi)', () => {
  it('does not open before 2s without a hostname, then opens', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt());
    await vi.advanceTimersByTimeAsync(1500);
    expect(opened(events)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1000); // > 2s total
    expect(opened(events)).toBeDefined();
    tracker.stop();
  });

  it('opens immediately when a hostname is present on the first packet', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ host: 'x.com' }));
    await vi.advanceTimersByTimeAsync(300); // one tick
    expect(opened(events)?.flight.hostname).toBe('x.com');
    tracker.stop();
  });
});

describe('phase machine', () => {
  it('walks opened(cruise) → hold → cruise → descent → closed', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ host: 'x.com', length: 500 })); // bytes → opens as cruise
    await vi.advanceTimersByTimeAsync(300);
    await vi.advanceTimersByTimeAsync(5200); // idle > 5s → hold
    tracker.ingest(pkt({ host: 'x.com', length: 500 })); // data resumes → cruise
    await vi.advanceTimersByTimeAsync(300);
    tracker.ingest(pkt({ tcpFin: true, length: 0 })); // FIN → descent
    await vi.advanceTimersByTimeAsync(300);
    await vi.advanceTimersByTimeAsync(2100); // descent timer → closed

    const seq = events
      .filter((e) => e.event === 'opened' || e.event === 'phase' || e.event === 'closed')
      .map((e) => (e.event === 'phase' ? `phase:${e.phase}` : e.event));
    expect(seq).toEqual(['opened', 'phase:hold', 'phase:cruise', 'phase:descent', 'closed']);
    expect(opened(events)?.flight.phase).toBe('cruise');
    tracker.stop();
  });

  it('a flight that opened with 0 bytes (taxi) moves to cruise when bytes arrive', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ host: 'x.com', length: 0 }));
    await vi.advanceTimersByTimeAsync(300);
    expect(opened(events)?.flight.phase).toBe('taxi');
    tracker.ingest(pkt({ length: 100 }));
    expect(events.filter((e) => e.event === 'phase').map((e) => e.event === 'phase' && e.phase)).toEqual(['cruise']);
    tracker.stop();
  });

  it('force-closes a stale flow after 120s of silence', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ host: 'x.com' }));
    await vi.advanceTimersByTimeAsync(300);
    await vi.advanceTimersByTimeAsync(121_000);
    expect(events.some((e) => e.event === 'closed')).toBe(true);
    tracker.stop();
  });
});

describe('ingest drops (never become flights)', () => {
  it('drops loopback, multicast, broadcast, PTR self-noise, and geo-probe IPs', async () => {
    const { events, tracker } = setup({ selfProbeIps: new Set(['9.9.9.9']) });
    tracker.ingest(pkt({ dstIp: '127.0.0.1' }));
    tracker.ingest(pkt({ dstIp: '224.0.0.251' }));
    tracker.ingest(pkt({ dstIp: '255.255.255.255' }));
    tracker.ingest(pkt({ dstIp: '8.8.4.4', host: '4.4.8.8.in-addr.arpa' }));
    tracker.ingest(pkt({ dstIp: '9.9.9.9' }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(events.filter((e) => e.event === 'opened')).toHaveLength(0);
    tracker.stop();
  });

  it("drops a running traceroute's probes and the ICMP replies, and only those", async () => {
    let active: { ip: string } | null = { ip: '8.8.8.8' };
    const { events, tracker } = setup({ tracerouteActive: () => active });
    tracker.ingest(pkt({ protocol: 'UDP', detectedProtocol: 'UDP', dstPort: 33440 }));
    tracker.ingest(
      pkt({ protocol: 'ICMP', detectedProtocol: 'ICMP', direction: 'inbound', srcIp: '10.0.0.1', dstIp: '192.168.1.5', srcPort: 0, dstPort: 0 }),
    );
    await vi.advanceTimersByTimeAsync(3000);
    expect(events.filter((e) => e.event === 'opened')).toHaveLength(0);
    tracker.ingest(pkt({ protocol: 'UDP', detectedProtocol: 'UDP', dstPort: 33440, dstIp: '1.1.1.1' })); // other target
    active = null;
    tracker.ingest(pkt({ protocol: 'UDP', detectedProtocol: 'UDP', dstPort: 33441 })); // run over
    await vi.advanceTimersByTimeAsync(3000);
    expect(events.filter((e) => e.event === 'opened')).toHaveLength(2);
    tracker.stop();
  });
});

describe('getFlight', () => {
  it('returns an open flight by id, undefined otherwise', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt());
    await vi.advanceTimersByTimeAsync(3000);
    const id = opened(events)!.flight.id;
    expect(tracker.getFlight(id)?.dstIp).toBe('8.8.8.8');
    expect(tracker.getFlight('nope')).toBeUndefined();
    tracker.stop();
  });
});

describe('destination placement', () => {
  it('LAN (RFC1918) parks at home and labels it', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ dstIp: '192.168.1.50', host: 'nas.local' }));
    await vi.advanceTimersByTimeAsync(300);
    const f = opened(events)!.flight;
    expect(f.isLan).toBe(true);
    expect(f.country).toBe('LAN');
    expect(f.city).toBe('Local network');
    expect(f.dstLat).toBe(HOME.lat);
    tracker.stop();
  });

  it('CGNAT/Tailscale labels as Tailscale / CGNAT', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ dstIp: '100.100.5.5', host: 'peer.ts' }));
    await vi.advanceTimersByTimeAsync(300);
    expect(opened(events)!.flight.city).toBe('Tailscale / CGNAT');
    tracker.stop();
  });

  it('un-geolocatable public IP → deterministic unknown shelf (country ??)', async () => {
    const a = setup();
    a.tracker.ingest(pkt({ dstIp: '192.0.2.55', host: 'mystery' }));
    await vi.advanceTimersByTimeAsync(300);
    const f1 = opened(a.events)!.flight;
    expect(f1.country).toBe('??');
    expect(f1.city).toBe('Unknown location');
    a.tracker.stop();

    const b = setup();
    b.tracker.ingest(pkt({ dstIp: '192.0.2.55', srcPort: 51000, host: 'mystery' }));
    await vi.advanceTimersByTimeAsync(300);
    const f2 = opened(b.events)!.flight;
    expect(f2.dstLat).toBe(f1.dstLat); // deterministic for the same IP
    expect(f2.dstLng).toBe(f1.dstLng);
    b.tracker.stop();
  });
});

describe('livery precedence', () => {
  it('process color wins; a later hostname does not overwrite it', async () => {
    mockLookup.mockReturnValue({ process: 'brave', processRaw: 'Brave', pid: 99 });
    // reverse-DNS resolves to a CDN name AFTER the process is already known
    const dns = await import('dns/promises');
    (dns.reverse as Mock).mockResolvedValueOnce(['cdn.fastly.net']);
    const { events, tracker } = setup();
    tracker.ingest(pkt({ dstIp: '203.0.113.7' })); // no host on the packet
    await vi.advanceTimersByTimeAsync(2500);
    expect(opened(events)!.flight.process).toBe('brave');
    expect(opened(events)!.flight.liveryColor).toBe('#FB542B'); // brave, not a hostname hash
    tracker.stop();
  });
});

describe('per-packet process (Wireshark 5 --process-info)', () => {
  it('uses the packet\'s process over lsof', async () => {
    mockLookup.mockReturnValue({ process: 'brave', processRaw: 'Brave', pid: 99 });
    const { events, tracker } = setup();
    tracker.ingest(pkt({ host: 'a.com', pid: 4242, procName: 'curl' }));
    await vi.advanceTimersByTimeAsync(2500);
    const f = opened(events)!.flight;
    expect(f.processRaw).toBe('curl');
    expect(f.pid).toBe(4242);
    tracker.stop();
  });
});

describe('late aircraft upgrade', () => {
  it('emits an updated patch when volume crosses the cargo threshold', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ host: 'big.com', length: 500 }));
    await vi.advanceTimersByTimeAsync(300); // opened as widebody
    tracker.ingest(pkt({ host: 'big.com', length: 11_000_000 })); // > 10MB
    await vi.advanceTimersByTimeAsync(300);
    const upgrade = events.find(
      (e) => e.event === 'updated' && e.patch.aircraftType === 'cargo',
    );
    expect(upgrade).toBeDefined();
    tracker.stop();
  });
});

describe('metric cadence', () => {
  it('emits metric patches at most once per second per flow', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ host: 'x.com', length: 1000 }));
    await vi.advanceTimersByTimeAsync(300); // opened
    // drip data every 250ms for ~3s
    for (let i = 0; i < 12; i++) {
      tracker.ingest(pkt({ host: 'x.com', length: 1000 }));
      await vi.advanceTimersByTimeAsync(250);
    }
    const metricPatches = events.filter(
      (e) => e.event === 'updated' && 'bytesTotal' in e.patch,
    );
    // ~3s of dripping → at most ~3-4 metric patches (1/s), not 12
    expect(metricPatches.length).toBeLessThanOrEqual(5);
    tracker.stop();
  });
});

describe('IPv4/IPv6 flow merge', () => {
  it('merges v4 and v6 packets to the same hostname into one flight', async () => {
    const { events, tracker } = setup();
    tracker.ingest(
      pkt({
        dstIp: '142.250.80.46',
        srcPort: 51000,
        host: 'dns.google',
        length: 200,
      }),
    );
    tracker.ingest(
      pkt({
        dstIp: '2001:4860:4860::8888',
        srcPort: 52000,
        isIPv6: true,
        host: 'dns.google',
        length: 300,
      }),
    );
    await vi.advanceTimersByTimeAsync(300);
    const opens = events.filter((e) => e.event === 'opened');
    expect(opens).toHaveLength(1);
    const f = opens[0].flight;
    expect(f.bytesTotal).toBe(500);
    expect(f.isIPv6).toBe(true);
    tracker.stop();
  });

  it('merges IPv6 addresses in the same /64 without a hostname', async () => {
    const { events, tracker } = setup();
    tracker.ingest(
      pkt({
        dstIp: '2001:db8:1::1',
        srcPort: 53000,
        isIPv6: true,
        length: 100,
      }),
    );
    tracker.ingest(
      pkt({
        dstIp: '2001:db8:1::2',
        srcPort: 53000,
        isIPv6: true,
        length: 150,
      }),
    );
    await vi.advanceTimersByTimeAsync(2500);
    const opens = events.filter((e) => e.event === 'opened');
    expect(opens).toHaveLength(1);
    expect(opens[0].flight.bytesTotal).toBe(250);
    tracker.stop();
  });
});

describe('process attribution boost (adaptive lsof cadence)', () => {
  it('signals onProcessMiss while a young flow is unattributed', async () => {
    const misses = vi.fn();
    const { tracker } = setup({ onProcessMiss: misses });
    tracker.ingest(pkt({ host: 'x.com' }));
    await vi.advanceTimersByTimeAsync(600);
    expect(misses).toHaveBeenCalled();
    tracker.stop();
  });

  it('signals only once per flow — each new flow notes its own first miss', async () => {
    const misses = vi.fn();
    const { tracker } = setup({ onProcessMiss: misses });
    tracker.ingest(pkt({ host: 'x.com' }));
    await vi.advanceTimersByTimeAsync(2000); // many ticks inside the miss window
    expect(misses).toHaveBeenCalledTimes(1);
    tracker.ingest(pkt({ srcPort: 51111, host: 'y.com' })); // second flow → its own first miss
    expect(misses).toHaveBeenCalledTimes(2);
    tracker.stop();
  });

  it('stops signaling once the flow is past the miss window', async () => {
    const misses = vi.fn();
    const { tracker } = setup({ onProcessMiss: misses });
    tracker.ingest(pkt({ host: 'x.com' }));
    await vi.advanceTimersByTimeAsync(6000); // beyond PROCESS_MISS_WINDOW_MS
    const callsAtWindowEnd = misses.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2000);
    expect(misses.mock.calls.length).toBe(callsAtWindowEnd);
    tracker.stop();
  });

  it('never signals when the process resolves immediately', async () => {
    mockLookup.mockReturnValue({ process: 'brave', processRaw: 'Brave', pid: 99 });
    const misses = vi.fn();
    const { tracker } = setup({ onProcessMiss: misses });
    tracker.ingest(pkt({ host: 'x.com' }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(misses).not.toHaveBeenCalled();
    tracker.stop();
  });
});

describe('flow lookup (indexed findFlow)', () => {
  it('routes a hostless packet on the same literal 5-tuple to the host-keyed flow', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ host: 'x.com', length: 100 })); // stored under its host key
    tracker.ingest(pkt({ length: 200 })); // same 5-tuple, no SNI → literal-tuple hit
    await vi.advanceTimersByTimeAsync(300);
    const opens = events.filter((e) => e.event === 'opened');
    expect(opens).toHaveLength(1);
    expect(opens[0].flight.bytesTotal).toBe(300);
    tracker.stop();
  });

  it('remembers at most 64 parallel connections per flight', () => {
    const { tracker } = setup();
    for (let i = 0; i < 100; i++) tracker.ingest(pkt({ srcPort: 40000 + i, host: 'cdn.example.com', length: 10 }));
    const byTuple = (tracker as unknown as { byTuple: Map<string, unknown> }).byTuple;
    expect(byTuple.size).toBeLessThanOrEqual(65); // own tuple + 64 aliases
    tracker.stop();
  });

  it('keeps accepting parallel connections after 64 by dropping the oldest', async () => {
    const { events, tracker } = setup();
    for (let i = 0; i < 100; i++) tracker.ingest(pkt({ srcPort: 40000 + i, host: 'cdn.example.com', length: 10 }));
    tracker.ingest(pkt({ srcPort: 40099, length: 500 })); // newest connection, no SNI
    await vi.advanceTimersByTimeAsync(2100);
    const opens = events.filter((e) => e.event === 'opened');
    expect(opens).toHaveLength(1);
    tracker.stop();
  });

  it('a reused local port to a different host does not join the old flight', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ srcPort: 50000, dstIp: '1.2.3.4', host: 'a.cdn.com', length: 100 }));
    tracker.ingest(pkt({ srcPort: 50123, dstIp: '1.2.3.4', host: 'a.cdn.com', length: 100 })); // alias
    tracker.ingest(pkt({ srcPort: 50123, dstIp: '1.2.3.4', host: 'b.cdn.com', length: 300 })); // port reused
    await vi.advanceTimersByTimeAsync(2100);
    const hosts = events.filter((e) => e.event === 'opened').map((e) => e.flight.sni || e.flight.hostname);
    expect(hosts.sort()).toEqual(['a.cdn.com', 'b.cdn.com']);
    tracker.stop();
  });

  it('merges connections on different local ports to the same SNI into one flight', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ srcPort: 50000, host: 'cdn.example.com', length: 100 }));
    tracker.ingest(pkt({ srcPort: 50001, host: 'cdn.example.com', length: 150 }));
    await vi.advanceTimersByTimeAsync(300);
    const opens = events.filter((e) => e.event === 'opened');
    expect(opens).toHaveLength(1);
    expect(opens[0].flight.bytesTotal).toBe(250);
    tracker.stop();
  });

  it('absorbFlow removes the absorbed flow, merges its bytes, and routes its tuple to the keeper', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ srcPort: 50000, dstIp: '1.1.1.1', host: 'x.com', length: 100 })); // keeper
    tracker.ingest(pkt({ srcPort: 50001, dstIp: '5.6.7.8', length: 200 })); // literal-keyed, no SNI
    await vi.advanceTimersByTimeAsync(2100); // both open (DNS hold passes for the second)
    const opens = events.filter((e) => e.event === 'opened');
    expect(opens).toHaveLength(2);
    const keeperId = opens[0].flight.id;
    const absorbedId = opens[1].flight.id;

    // SNI finally shows up on the second tuple → rekey collides → absorbed into keeper
    tracker.ingest(pkt({ srcPort: 50001, dstIp: '5.6.7.8', host: 'x.com', length: 50 }));
    const closed = events.filter((e) => e.event === 'closed');
    expect(closed).toHaveLength(1);
    expect(closed[0].id).toBe(absorbedId);

    await vi.advanceTimersByTimeAsync(1300); // let a metric patch flush
    const metric = events.filter(
      (e): e is Extract<FlightEvent, { event: 'updated' }> =>
        e.event === 'updated' && 'bytesTotal' in e.patch,
    );
    expect(metric.filter((e) => e.id === keeperId).at(-1)?.patch.bytesTotal).toBe(350);

    // the absorbed tuple now routes to the keeper — no third flight
    tracker.ingest(pkt({ srcPort: 50001, dstIp: '5.6.7.8', length: 10 }));
    await vi.advanceTimersByTimeAsync(2100);
    expect(events.filter((e) => e.event === 'opened')).toHaveLength(2);
    expect(tracker.snapshot().map((f) => [f.id, f.bytesTotal])).toEqual([[keeperId, 360]]);
    tracker.stop();
  });

  it('a parallel connection whose SNI comes after its SYN stays one named flight', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ srcPort: 50000, host: 'x.com', length: 100 })); // conn A
    await vi.advanceTimersByTimeAsync(300);
    tracker.ingest(pkt({ srcPort: 50001, length: 60 })); // conn B SYN, no SNI
    tracker.ingest(pkt({ srcPort: 50001, host: 'x.com', length: 500 })); // B ClientHello → absorbed into A
    tracker.ingest(pkt({ srcPort: 50001, length: 1000 })); // rest of B
    tracker.ingest(pkt({ srcPort: 50001, length: 1000 }));
    await vi.advanceTimersByTimeAsync(2500);
    expect(events.filter((e) => e.event === 'opened')).toHaveLength(1);
    expect(tracker.snapshot().map((f) => [f.hostname, f.bytesTotal])).toEqual([['x.com', 2660]]);
    tracker.stop();
  });

  it("a parallel connection's FIN does not land the shared flight; the keeper closing drops its aliases", async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ srcPort: 50000, host: 'x.com', length: 100 }));
    tracker.ingest(pkt({ srcPort: 50001, host: 'x.com', length: 100 })); // joins by host key
    tracker.ingest(pkt({ srcPort: 50001, length: 100 })); // no SNI → still the shared flight
    tracker.ingest(pkt({ srcPort: 50001, tcpFin: true, length: 0 })); // B ends
    await vi.advanceTimersByTimeAsync(2600);
    expect(events.filter((e) => e.event === 'phase')).toHaveLength(0);
    expect(tracker.snapshot().map((f) => f.bytesTotal)).toEqual([300]);

    tracker.ingest(pkt({ srcPort: 50000, tcpFin: true, length: 0 })); // A ends → descent → closed
    await vi.advanceTimersByTimeAsync(2600);
    expect(events.filter((e) => e.event === 'closed')).toHaveLength(1);
    tracker.ingest(pkt({ srcPort: 50001, length: 10 })); // alias was unindexed → fresh flow
    await vi.advanceTimersByTimeAsync(2100);
    expect(events.filter((e) => e.event === 'opened')).toHaveLength(2);
    tracker.stop();
  });

  it('tryRekeyByHostname moves a flow to its host key so later connections merge', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ srcPort: 50000, length: 100 })); // no SNI → literal key
    await vi.advanceTimersByTimeAsync(2100); // opened
    tracker.ingest(pkt({ srcPort: 50000, host: 'x.com', length: 50 })); // SNI arrives → rekeyed
    tracker.ingest(pkt({ srcPort: 50002, host: 'x.com', length: 25 })); // new port, same host → merges
    await vi.advanceTimersByTimeAsync(1300);
    expect(events.filter((e) => e.event === 'opened')).toHaveLength(1);
    const metric = events.filter(
      (e): e is Extract<FlightEvent, { event: 'updated' }> =>
        e.event === 'updated' && 'bytesTotal' in e.patch,
    );
    expect(metric.at(-1)?.patch.bytesTotal).toBe(175);
    tracker.stop();
  });

  it('a flow closed by silence reopens when the same tuple resumes', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ host: 'x.com', length: 100 }));
    await vi.advanceTimersByTimeAsync(300);
    await vi.advanceTimersByTimeAsync(121_000); // stale → closed
    expect(events.filter((e) => e.event === 'closed')).toHaveLength(1);
    tracker.ingest(pkt({ host: 'x.com', length: 500 }));
    await vi.advanceTimersByTimeAsync(1300);
    expect(events.filter((e) => e.event === 'opened')).toHaveLength(2);
    tracker.stop();
  });

  it('closed flows do not receive new packets and do not reopen', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ host: 'x.com', length: 100 }));
    await vi.advanceTimersByTimeAsync(300); // opened
    tracker.ingest(pkt({ tcpFin: true, length: 0 }));
    await vi.advanceTimersByTimeAsync(2600); // descent → closed
    expect(events.some((e) => e.event === 'closed')).toBe(true);

    const before = events.length;
    tracker.ingest(pkt({ host: 'x.com', length: 500 })); // still in the map, but closed → ignored
    await vi.advanceTimersByTimeAsync(1300);
    expect(events.filter((e) => e.event === 'opened')).toHaveLength(1);
    expect(events.slice(before).filter((e) => e.event === 'updated')).toHaveLength(0);
    tracker.stop();
  });

  it('a reconnect right after FIN (old flight not yet closed) gets its own named flight', async () => {
    // Real order from tshark: conn A's FIN, then conn B's ClientHello in the same tick.
    const { events, tracker } = setup();
    tracker.ingest(pkt({ srcPort: 55570, host: 'example.com', length: 100 }));
    tracker.ingest(pkt({ srcPort: 55570, tcpFin: true, length: 50 }));
    tracker.ingest(pkt({ srcPort: 55573, host: 'example.com', length: 100 }));
    tracker.ingest(pkt({ srcPort: 55573, length: 200 })); // no SNI on the rest of B
    await vi.advanceTimersByTimeAsync(300);
    const b = tracker.snapshot().find((f) => f.srcPort === 55573);
    expect(b?.hostname).toBe('example.com');
    expect(b?.bytesTotal).toBe(300);
    expect(events.filter((e) => e.event === 'opened')).toHaveLength(2);
    tracker.stop();
  });

  it('a reconnect to the same host from a new port while the old flight is closed gets its own named flight', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ srcPort: 50000, dstIp: '93.184.216.34', host: 'example.com', length: 100 }));
    await vi.advanceTimersByTimeAsync(300);
    tracker.ingest(pkt({ srcPort: 50000, dstIp: '93.184.216.34', tcpFin: true, length: 0 }));
    await vi.advanceTimersByTimeAsync(2600); // descent → closed, still in the map for CLOSED_TTL_MS
    expect(events.filter((e) => e.event === 'closed')).toHaveLength(1);

    tracker.ingest(pkt({ srcPort: 50001, dstIp: '93.184.216.34', host: 'example.com', length: 100 }));
    tracker.ingest(pkt({ srcPort: 50001, dstIp: '93.184.216.34', length: 200 })); // no SNI, same tuple
    await vi.advanceTimersByTimeAsync(1300);
    const opens = events.filter((e): e is Extract<FlightEvent, { event: 'opened' }> => e.event === 'opened');
    expect(opens).toHaveLength(2);
    expect(opens[1].flight.hostname).toBe('example.com');
    expect(tracker.snapshot().map((f) => [f.hostname, f.bytesTotal])).toEqual([['example.com', 300]]);
    tracker.stop();
  });

  it('a late SNI never rekeys a live flow into a closed one', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ srcPort: 50000, host: 'x.com', length: 100 }));
    await vi.advanceTimersByTimeAsync(300);
    tracker.ingest(pkt({ srcPort: 50000, tcpFin: true, length: 0 }));
    await vi.advanceTimersByTimeAsync(2600); // closed, still under the x.com host key
    tracker.ingest(pkt({ srcPort: 50001, length: 200 })); // no SNI yet → tuple key
    await vi.advanceTimersByTimeAsync(2100); // opened
    tracker.ingest(pkt({ srcPort: 50001, host: 'x.com', length: 50 })); // rekey → host key is the closed flow
    await vi.advanceTimersByTimeAsync(1300);
    expect(events.filter((e) => e.event === 'closed')).toHaveLength(1);
    expect(tracker.snapshot().map((f) => [f.hostname, f.bytesTotal])).toEqual([['x.com', 250]]);
    tracker.stop();
  });
});

describe('DoH reclassification', () => {
  it('only reclassifies port 443 to a known resolver; DoT on 853 stays DoT', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ srcPort: 50000, dstPort: 853, detectedProtocol: 'DoT', host: 'dns.google' }));
    tracker.ingest(pkt({ srcPort: 50001, dstIp: '8.8.4.4', host: 'dns.google' }));
    await vi.advanceTimersByTimeAsync(300);
    const byPort = Object.fromEntries(
      events.filter((e) => e.event === 'opened').map((e) => e.event === 'opened' && [e.flight.dstPort, e.flight.detectedProtocol]) as [number, string][],
    );
    expect(byPort).toEqual({ 853: 'DoT', 443: 'DoH' });
    tracker.stop();
  });
});

describe('reverse DNS is a label, not identity', () => {
  const hostnames = (events: FlightEvent[]) =>
    events.filter((e): e is Extract<FlightEvent, { event: 'hostname' }> => e.event === 'hostname');

  it('SNI still names a flight that a PTR answer labelled first', async () => {
    const dns = await import('dns/promises');
    (dns.reverse as Mock).mockResolvedValueOnce(['ptr.hosting.example']);
    const { events, tracker } = setup();
    tracker.ingest(pkt({ dstIp: '198.51.100.30' }));
    await vi.advanceTimersByTimeAsync(300);
    expect(opened(events)!.flight).toMatchObject({ hostname: 'ptr.hosting.example', sni: undefined });
    tracker.ingest(pkt({ dstIp: '198.51.100.30', host: 'real.example.com' }));
    expect(hostnames(events).at(-1)).toMatchObject({ hostname: 'real.example.com', sni: 'real.example.com' });
    expect(tracker.snapshot()[0]).toMatchObject({ hostname: 'real.example.com', sni: 'real.example.com' });
    // and it is now filed by host: a second connection with that SNI joins it
    tracker.ingest(pkt({ dstIp: '198.51.100.30', srcPort: 50001, host: 'real.example.com' }));
    expect(tracker.snapshot()).toHaveLength(1);
    tracker.stop();
  });

  it('a PTR name equal to an existing host flight neither merges into it nor becomes DoH', async () => {
    const dns = await import('dns/promises');
    (dns.reverse as Mock).mockRejectedValueOnce(new Error('no dns')).mockResolvedValueOnce(['dns.google']);
    const { events, tracker } = setup();
    tracker.ingest(pkt({ dstIp: '198.51.100.10', host: 'dns.google' })); // real SNI: DoH
    tracker.ingest(pkt({ dstIp: '198.51.100.20', srcPort: 50001 })); // someone else's IP whose PTR claims the name
    await vi.advanceTimersByTimeAsync(300);
    const flights = tracker.snapshot();
    expect(flights.map((f) => [f.dstIp, f.detectedProtocol, f.hostname])).toEqual([
      ['198.51.100.10', 'DoH', 'dns.google'],
      ['198.51.100.20', 'HTTPS', 'dns.google'],
    ]);
    expect(events.filter((e) => e.event === 'closed')).toHaveLength(0);
    tracker.stop();
  });
});

describe('throughput ring (bytesPerSec)', () => {
  it('computes bytesPerSec from the rolling 3s window and decays to 0 when idle', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ host: 'x.com', length: 1000 }));
    await vi.advanceTimersByTimeAsync(300); // opened
    // steady drip: 1000 bytes every 250ms for ~4s (17KB total)
    for (let i = 0; i < 16; i++) {
      tracker.ingest(pkt({ host: 'x.com', length: 1000 }));
      await vi.advanceTimersByTimeAsync(250);
    }
    const metric = () =>
      events.filter(
        (e): e is Extract<FlightEvent, { event: 'updated' }> =>
          e.event === 'updated' && typeof e.patch.bytesPerSec === 'number',
      );
    // window holds ~12 buckets × 1000B → ~4000 B/s, never the cumulative total
    const steady = metric().at(-1)!.patch.bytesPerSec!;
    expect(steady).toBeGreaterThanOrEqual(3000);
    expect(steady).toBeLessThanOrEqual(4100);

    await vi.advanceTimersByTimeAsync(4000); // idle > 3s window → ring zeroes out
    expect(metric().at(-1)!.patch.bytesPerSec).toBe(0);
    tracker.stop();
  });
});

describe('geo confidence', () => {
  it('marks country-only geoip-lite hits as low confidence', async () => {
    const { events, tracker } = setup();
    // 8.8.8.8 geolocates via bundled geoip-lite (country at minimum)
    tracker.ingest(pkt({ dstIp: '8.8.8.8', host: 'dns.google' }));
    await vi.advanceTimersByTimeAsync(300);
    const f = opened(events)!.flight;
    expect(['city', 'country']).toContain(f.geoConfidence);
    tracker.stop();
  });

  it('unknown shelf uses geoConfidence none', async () => {
    const { events, tracker } = setup();
    tracker.ingest(pkt({ dstIp: '192.0.2.55', host: 'mystery' }));
    await vi.advanceTimersByTimeAsync(300);
    expect(opened(events)!.flight.geoConfidence).toBe('none');
    tracker.stop();
  });
});

describe('snapshot (init state for reconnecting clients)', () => {
  it('includes opened flows only, and drops them once closed', async () => {
    const { tracker } = setup();
    tracker.ingest(pkt());
    expect(tracker.snapshot()).toHaveLength(0); // still in the DNS hold, never announced
    await vi.advanceTimersByTimeAsync(2500);
    expect(tracker.snapshot().map((f) => f.dstIp)).toEqual(['8.8.8.8']);
    tracker.ingest(pkt({ tcpFin: true }));
    await vi.advanceTimersByTimeAsync(2600); // descent → landed
    expect(tracker.snapshot()).toHaveLength(0);
    tracker.stop();
  });
});

describe('resource bounds', () => {
  const udp = (i: number) =>
    pkt({ srcPort: 1024 + (i % 60000), dstIp: `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`, protocol: 'UDP', detectedProtocol: 'UDP' });
  const flowsOf = (t: FlowTracker) => (t as unknown as { flows: Map<string, { flight: { dstIp: string } }> }).flows;

  it('at MAX_FLOWS a new flow evicts the oldest never-opened one and reports it', async () => {
    const { MAX_FLOWS } = await import('../server/config');
    const onFlowLimit = vi.fn();
    const { events, tracker } = setup({ onFlowLimit });
    for (let i = 0; i < MAX_FLOWS; i++) tracker.ingest(udp(i));
    expect(onFlowLimit).not.toHaveBeenCalled();
    tracker.ingest(pkt({ dstIp: '8.8.8.8', host: 'real.example' }));
    const flows = flowsOf(tracker);
    expect(flows.size).toBe(MAX_FLOWS);
    const ips = [...flows.values()].map((f) => f.flight.dstIp);
    expect(ips).toContain('8.8.8.8');
    expect(ips).not.toContain(udp(0).dstIp); // oldest taxi flow went
    expect(onFlowLimit).toHaveBeenCalled();
    expect(events.filter((e) => e.event === 'closed')).toHaveLength(0); // never announced → no event
    tracker.stop();
  });

  it('when every slot is an opened flow, evicts the most idle one and closes it on the client', async () => {
    const { MAX_FLOWS } = await import('../server/config');
    const { events, tracker } = setup();
    for (let i = 0; i < MAX_FLOWS; i++) tracker.ingest(udp(i));
    await vi.advanceTimersByTimeAsync(2100); // all open
    for (let i = 0; i < MAX_FLOWS; i++) if (i !== 7) tracker.ingest(udp(i)); // #7 is the idlest
    const victimId = events.find(
      (e): e is Extract<FlightEvent, { event: 'opened' }> => e.event === 'opened' && e.flight.dstIp === udp(7).dstIp,
    )!.flight.id;
    tracker.ingest(pkt({ dstIp: '8.8.8.8', host: 'real.example' }));
    expect(flowsOf(tracker).size).toBe(MAX_FLOWS);
    expect(events.filter((e) => e.event === 'closed').map((e) => (e as { id: string }).id)).toEqual([victimId]);
    expect(tracker.snapshot().some((f) => f.dstIp === udp(7).dstIp)).toBe(false);
    tracker.stop();
  });

  it('budgets evictions per tick, with more room for outbound flows', async () => {
    const { MAX_FLOWS } = await import('../server/config');
    const { tracker } = setup();
    const inbound = (i: number) =>
      pkt({ srcIp: `172.16.${(i >> 8) & 255}.${i & 255}`, dstIp: '192.168.1.5', srcPort: 40000, dstPort: 1024 + i, direction: 'inbound', protocol: 'UDP', detectedProtocol: 'UDP' });
    for (let i = 0; i < MAX_FLOWS; i++) tracker.ingest(udp(i));
    for (let i = 0; i < 200; i++) tracker.ingest(inbound(i)); // same tick
    const remotes = () => [...flowsOf(tracker).values()].map((f) => JSON.stringify(f.flight));
    expect(remotes().filter((s) => s.includes('172.16.')).length).toBe(50); // budget spent
    tracker.ingest(pkt({ dstIp: '8.8.8.8', host: 'real.example' })); // outbound, still same tick
    expect(remotes().some((s) => s.includes('8.8.8.8'))).toBe(true);
    for (let i = 0; i < 300; i++) tracker.ingest(udp(MAX_FLOWS + i)); // outbound flood: bounded too
    const flood = new Set(Array.from({ length: 300 }, (_, i) => udp(MAX_FLOWS + i).dstIp));
    const admitted = [...flowsOf(tracker).values()].filter((f) => flood.has(f.flight.dstIp)).length;
    expect(admitted).toBe(200 - 51); // 4x budget minus the 50 inbound + 1 outbound already spent
    tracker.stop();
  });
});

describe('passive pin check', () => {
  const envHome = (over: Partial<HomeAirport> = {}): HomeAirport => ({ ...HOME, source: 'env', ...over });
  const geoPatches = (events: FlightEvent[]) =>
    events.filter((e) => e.event === 'updated' && 'geoCheck' in e.patch) as Extract<FlightEvent, { event: 'updated' }>[];
  const openFlow = async (t: FlowTracker, over: Partial<RawPacket> = {}) => {
    t.ingest(pkt({ host: 'x.com', ...over }));
    await vi.advanceTimersByTimeAsync(300);
  };

  it('flags an impossible pin once and leaves it in place', async () => {
    const { events, tracker } = setup({ getHomeAirports: () => [envHome()] });
    await openFlow(tracker);
    tracker.ingest(pkt({ rttMs: 4.00000000000001 }));
    tracker.ingest(pkt({ rttMs: 4 }));
    const ps = geoPatches(events);
    expect(ps).toHaveLength(1);
    expect(ps[0].patch).toEqual({ rttMs: 4, geoCheck: 'impossible' });
    tracker.stop();
  });

  it('moves the pin to an airport named in the host name', async () => {
    const { events, tracker } = setup({ getHomeAirports: () => [envHome()] });
    await openFlow(tracker, { host: 'edge-ist3.cdn.example' });
    tracker.ingest(pkt({ rttMs: 4 }));
    expect(geoPatches(events)[0].patch).toMatchObject({
      geoCheck: 'moved', dstLat: 41.01, dstLng: 28.98, city: 'Istanbul', country: 'TR', countryFlag: '🇹🇷', geoConfidence: 'city',
      geoLat: 35.7, geoLng: 139.7, geoCity: 'Tokyo', geoCountry: 'JP',
    });
    tracker.stop();
  });

  it('a host name that arrives after the verdict still moves the pin, once', async () => {
    const { events, tracker } = setup({ getHomeAirports: () => [envHome()] });
    tracker.ingest(pkt({}));
    await vi.advanceTimersByTimeAsync(2300); // no host yet: opens after the DNS hold
    tracker.ingest(pkt({ rttMs: 4 }));
    tracker.ingest(pkt({ host: 'edge-ist3.cdn.example' }));
    tracker.ingest(pkt({ host: 'edge-ist3.cdn.example' }));
    const ps = geoPatches(events);
    expect(ps.map((p) => p.patch.geoCheck)).toEqual(['impossible', 'moved']);
    expect(ps[1].patch).toMatchObject({ city: 'Istanbul', dstLat: 41.01 });
    tracker.stop();
  });

  it('uses a reverse-DNS airport even after SNI re-keyed the flow', async () => {
    let answer!: (names: string[]) => void;
    const dns = await import('dns/promises');
    (dns.reverse as Mock).mockReturnValueOnce(new Promise((r) => (answer = r)));
    const { events, tracker } = setup({ getHomeAirports: () => [envHome()] });
    tracker.ingest(pkt({ dstIp: '9.9.9.9' })); // SYN: no name yet, filed by IP
    await openFlow(tracker, { dstIp: '9.9.9.9', host: 'www.example.com' }); // ClientHello SNI re-files it by host
    tracker.ingest(pkt({ dstIp: '9.9.9.9', rttMs: 4 }));
    answer(['edge-ist3.cdn.example']);
    await vi.advanceTimersByTimeAsync(0);
    expect(geoPatches(events).map((p) => p.patch.geoCheck)).toEqual(['impossible', 'moved']);
    tracker.stop();
  });

  it('inbound flows move the remote end, never home', async () => {
    const { events, tracker } = setup({ getHomeAirports: () => [envHome()] });
    const inb = { direction: 'inbound' as const, srcIp: '8.8.8.8', dstIp: '192.168.1.5', srcPort: 443, dstPort: 50000 };
    await openFlow(tracker, { ...inb, host: 'edge-ist3.cdn.example' });
    tracker.ingest(pkt({ ...inb, rttMs: 4 }));
    const p = geoPatches(events)[0].patch;
    expect(p.geoCheck).toBe('moved');
    expect(p.dstLat).toBe(41.01);
    expect(p).not.toHaveProperty('srcLat');
    tracker.stop();
  });

  it('skips fallback homes and LAN destinations', async () => {
    const a = setup({ getHomeAirports: () => [envHome({ source: 'fallback' })] });
    await openFlow(a.tracker);
    a.tracker.ingest(pkt({ rttMs: 4 }));
    expect(geoPatches(a.events)).toHaveLength(0);
    a.tracker.stop();
    const b = setup({ getHomeAirports: () => [envHome()] });
    await openFlow(b.tracker, { dstIp: '192.168.1.9' });
    b.tracker.ingest(pkt({ dstIp: '192.168.1.9', rttMs: 4 }));
    expect(geoPatches(b.events)).toHaveLength(0);
    b.tracker.stop();
  });

  it('a flow seen before the home location loads still gets checked once it does', async () => {
    let homes: HomeAirport[] = [];
    const { events, tracker } = setup({ getHomeAirports: () => homes });
    await openFlow(tracker);
    tracker.ingest(pkt({ rttMs: 4 })); // no home yet → check not spent
    expect(geoPatches(events)).toHaveLength(0);
    homes = [envHome()];
    tracker.ingest(pkt({ rttMs: 4 }));
    expect(geoPatches(events).map((p) => p.patch.geoCheck)).toEqual(['impossible']);
    tracker.stop();
  });

  it('uses the home as of check time', async () => {
    let home = envHome({ source: 'fallback' });
    const { events, tracker } = setup({ getHomeAirports: () => [home] });
    await openFlow(tracker);
    home = envHome({ lat: 35.7, lng: 139.7 }); // home moves next to the pin
    tracker.ingest(pkt({ rttMs: 4 }));
    expect(geoPatches(events)[0].patch.geoCheck).toBe('ok');
    tracker.stop();
  });
});

describe('noDns', () => {
  const noDnsPatches = (events: FlightEvent[]) =>
    events.filter((e) => e.event === 'updated' && 'noDns' in e.patch).map((e) => (e as { patch: object }).patch);
  const afterGrace = async () => {
    const r = setup();
    await vi.advanceTimersByTimeAsync(121_000);
    return r;
  };

  // A resolver's reply: inbound, unicast, from port 53.
  const answer = (tracker: FlowTracker, ip: string, over: Partial<RawPacket> = {}) =>
    tracker.ingest(
      pkt({ direction: 'inbound', srcIp: '192.168.1.1', dstIp: '192.168.1.5', srcPort: 53, dstPort: 53000, protocol: 'UDP', dnsAnswers: [ip], ...over }),
    );
  const otherAnswer = (tracker: FlowTracker) => answer(tracker, '1.1.1.1');

  it('flags a flow with no DNS answer and no SNI 5s after open', async () => {
    const { events, tracker } = await afterGrace();
    otherAnswer(tracker);
    tracker.ingest(pkt());
    await vi.advanceTimersByTimeAsync(5000);
    expect(noDnsPatches(events)).toEqual([]); // opens at ~2s, decision due ~7s
    await vi.advanceTimersByTimeAsync(2500);
    expect(noDnsPatches(events)).toEqual([{ noDns: true }]);
    tracker.stop();
  });

  it('is false when DNS answered the IP', async () => {
    const { events, tracker } = await afterGrace();
    otherAnswer(tracker);
    answer(tracker, '8.8.8.8');
    tracker.ingest(pkt());
    await vi.advanceTimersByTimeAsync(8000);
    expect(noDnsPatches(events)).toEqual([]);
    tracker.stop();
  });

  it('ignores answers that are multicast, not from port 53, outbound or on loopback', async () => {
    const { events, tracker } = await afterGrace();
    otherAnswer(tracker);
    answer(tracker, '8.8.8.8', { dstIp: '224.0.0.251', srcPort: 5353, dstPort: 5353 }); // mDNS
    answer(tracker, '8.8.8.8', { srcPort: 5355 }); // LLMNR
    answer(tracker, '8.8.8.8', { direction: 'outbound', srcIp: '192.168.1.5', dstIp: '192.168.1.1' });
    answer(tracker, '8.8.8.8', { srcIp: '127.0.0.53', dstIp: '127.0.0.1' });
    tracker.ingest(pkt());
    await vi.advanceTimersByTimeAsync(8000);
    expect(noDnsPatches(events)).toEqual([{ noDns: true }]);
    tracker.stop();
  });

  it('is false at first SNI and not re-decided later', async () => {
    const { events, tracker } = await afterGrace();
    tracker.ingest(pkt());
    await vi.advanceTimersByTimeAsync(1000);
    tracker.ingest(pkt({ host: 'x.com' }));
    await vi.advanceTimersByTimeAsync(8000);
    expect(noDnsPatches(events)).toEqual([]);
    tracker.stop();
  });

  it('never flags when no DNS answer was ever seen (tcpdump / all-DoH)', async () => {
    const { events, tracker } = await afterGrace();
    tracker.ingest(pkt());
    await vi.advanceTimersByTimeAsync(8000);
    expect(noDnsPatches(events)).toEqual([]);
    tracker.stop();
  });

  it('never flags inbound, DNS-port or LAN flows', async () => {
    const { events, tracker } = await afterGrace();
    otherAnswer(tracker);
    tracker.ingest(pkt({ direction: 'inbound', srcIp: '8.8.8.8', dstIp: '192.168.1.5', srcPort: 443, dstPort: 50000 }));
    tracker.ingest(pkt({ dstIp: '9.9.9.9', dstPort: 853 }));
    tracker.ingest(pkt({ dstIp: '192.168.1.9', srcPort: 50001 }));
    await vi.advanceTimersByTimeAsync(8000);
    expect(noDnsPatches(events)).toEqual([]);
    tracker.stop();
  });

  it('clear() restarts the startup grace', async () => {
    const { events, tracker } = await afterGrace();
    otherAnswer(tracker);
    tracker.clear();
    otherAnswer(tracker);
    tracker.ingest(pkt());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(noDnsPatches(events)).toEqual([]);
    tracker.stop();
  });

  it('is never set for flows opened inside the startup grace', async () => {
    const { events, tracker } = setup();
    await vi.advanceTimersByTimeAsync(60_000);
    tracker.ingest(pkt());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(noDnsPatches(events)).toEqual([]);
    tracker.stop();
  });
});

describe('regular interval (beaconMs)', () => {
  const S = 1000;
  // Each start is a new 5-tuple; the tick 2 s later opens it (no host) on the injected clock.
  const run = (extra: Partial<RawPacket> = {}) => {
    let t = 1_000_000;
    let port = 40000;
    const r = setup({ now: () => t });
    const start = (at: number, over: Partial<RawPacket> = {}) => {
      t = 1_000_000 + at;
      r.tracker.ingest(pkt({ srcPort: port++, ...extra, ...over }));
      t += 2000;
      r.tracker.tick();
    };
    // beaconMs of each opened flight, in order
    const seen = () => r.events.flatMap((e) => (e.event === 'opened' ? [e.flight.beaconMs] : []));
    const every = (gaps: number[]) => {
      let at = 0;
      start(at);
      for (const g of gaps) start((at += g));
      return seen();
    };
    return { ...r, start, seen, every };
  };

  it('flags at the 5th evenly spaced start, and later flights to the same destination', () => {
    const { start, seen } = run();
    for (let i = 0; i < 4; i++) start(i * 60 * S);
    expect(seen()).toEqual([undefined, undefined, undefined, undefined]);
    start(240 * S);
    start(300 * S);
    expect(seen().slice(4)).toEqual([60_000, 60_000]);
  });

  it('allows gaps within 15% of the median and no more', () => {
    expect(run().every([60 * S, 60 * S, 60 * S, 68.9 * S]).at(-1)).toBe(60_000);
    expect(run().every([60 * S, 60 * S, 60 * S, 69.1 * S]).at(-1)).toBeUndefined();
    expect(run().every([60 * S, 51.1 * S, 60 * S, 60 * S]).at(-1)).toBe(60_000);
    expect(run().every([60 * S, 50.9 * S, 60 * S, 60 * S]).at(-1)).toBeUndefined();
    expect(run().every([20 * S, 90 * S, 45 * S, 130 * S]).at(-1)).toBeUndefined();
  });

  it('needs gaps between 5 s and 1 h', () => {
    expect(run().every([5 * S, 5 * S, 5 * S, 5 * S]).at(-1)).toBe(5000);
    expect(run().every([4.9 * S, 4.9 * S, 4.9 * S, 4.9 * S]).at(-1)).toBeUndefined();
    expect(run().every([3600 * S, 3600 * S, 3600 * S, 3600 * S]).at(-1)).toBe(3_600_000);
    expect(run().every([3601 * S, 3601 * S, 3601 * S, 3601 * S]).at(-1)).toBeUndefined();
  });

  it('ignores LAN, DNS and inbound flows, and keeps ports apart', () => {
    const even = [60 * S, 60 * S, 60 * S, 60 * S];
    expect(run({ dstIp: '192.168.1.9' }).every(even).at(-1)).toBeUndefined();
    expect(run({ dstPort: 53, protocol: 'UDP', detectedProtocol: 'DNS' }).every(even).at(-1)).toBeUndefined();
    const a = run();
    for (let i = 0; i < 5; i++) a.start(i * 60 * S, { direction: 'inbound', srcIp: '8.8.8.8', dstIp: '192.168.1.5', srcPort: 443, dstPort: 40000 + i });
    expect(a.seen()).toEqual([undefined, undefined, undefined, undefined, undefined]);
    const b = run();
    for (let i = 0; i < 5; i++) b.start(i * 60 * S, { dstPort: i < 4 ? 443 : 8443 });
    expect(b.seen()).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it('follows the server name across addresses, on a merged flight and on separate ones', () => {
    // One long flight: each new connection names the host on its first packet and joins it.
    const a = run({ host: 'poll.example' });
    for (let i = 0; i < 5; i++) a.start(i * 60 * S, { dstIp: `9.9.9.${i + 1}` });
    expect(a.seen()).toEqual([undefined]);
    expect(a.events.flatMap((e) => (e.event === 'updated' && 'beaconMs' in e.patch ? [e.patch.beaconMs] : []))).toEqual([60_000]);

    // Separate flights: SYN without a name, then the name with FIN.
    let t = 0;
    const b = setup({ now: () => t });
    for (let i = 0; i < 5; i++) {
      const conn = { srcPort: 41000 + i, dstIp: `9.9.9.${i + 1}` };
      t = 1_000_000 + i * 60 * S;
      b.tracker.ingest(pkt(conn));
      b.tracker.ingest(pkt({ ...conn, host: 'poll.example', tcpFin: true }));
      b.tracker.tick(); // opens
      b.tracker.tick(); // starts the descent
      t += 3000;
      b.tracker.tick(); // lands
    }
    expect(b.events.flatMap((e) => (e.event === 'opened' ? [e.flight.beaconMs] : []))).toEqual([undefined, undefined, undefined, undefined, 60_000]);
  });

  it('counts connections opened together as one start, and ones 5 s apart as two', () => {
    // Two connections per period, `apart` ms from each other; beaconMs of each opened flight.
    const pairs = (apart: number) => {
      let t = 0;
      const r = setup({ now: () => t });
      for (let i = 0; i < 5; i++) {
        t = 1_000_000 + i * 60 * S;
        r.tracker.ingest(pkt({ srcPort: 42000 + i }));
        t += apart;
        r.tracker.ingest(pkt({ srcPort: 43000 + i }));
        t += 2000;
        r.tracker.tick();
      }
      return r.events.flatMap((e) => (e.event === 'opened' ? [e.flight.beaconMs] : []));
    };
    expect(pairs(200)).toEqual([...Array<undefined>(8).fill(undefined), 60_000, 60_000]);
    expect(pairs(5000).every((b) => b === undefined)).toBe(true);
  });

  it('survives one stray start, and clears once no even run was seen for 6 periods', () => {
    const { start, seen } = run();
    for (let i = 0; i < 5; i++) start(i * 60 * S);
    start(270 * S); // stray, half a period after the 5th
    start(300 * S);
    expect(seen().slice(4)).toEqual([60_000, 60_000, 60_000]);
    start((240 + 6 * 60) * S); // 6 periods after the last even run (at 240 s): kept
    expect(seen().at(-1)).toBe(60_000);
    start((240 + 6 * 60 + 61) * S); // past 6 periods: cleared
    expect(seen().at(-1)).toBeUndefined();
  });

  it('remembers a bounded number of destinations', () => {
    const { start, seen, tracker } = run();
    for (let i = 0; i < 4; i++) start(i * 60 * S);
    for (let i = 0; i < 2000; i++) tracker.ingest(pkt({ dstIp: `9.${i >> 8}.${i & 255}.9`, srcPort: 30000 + i }));
    start(240 * S); // its tick opens the 2000 others, which pushes 8.8.8.8 out before its own 5th start
    expect(seen().every((b) => b === undefined)).toBe(true);
    expect((tracker as unknown as { beacons: { size: number } }).beacons.size).toBe(2000);
  });
});
