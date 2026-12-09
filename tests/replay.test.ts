// The committed capture (one HTTPS and one HTTP request to example.com, recorded in a
// container) goes through the real tshark, the parser and the tracker on its own clock.
import { describe, it, expect, vi } from 'vitest';

vi.mock('dns/promises', () => ({ reverse: vi.fn().mockRejectedValue(new Error('no dns')) }));
vi.mock('../server/process-names', () => ({ lookupProcess: vi.fn(() => null) }));

import { join } from 'path';
import { tsharkVersionText } from '../server/capture';
import { FlowTracker } from '../server/flow-tracker';
import { inferLocalIps, makeReplay, readPcap } from '../server/replay';
import type { Flight, FlightEvent, HomeAirport } from '../src/types';

const FILE = join(import.meta.dirname, 'fixtures', 'example-com.pcap');
const HOME: HomeAirport = { id: 'primary', label: 'Home', lat: 41, lng: 29, ip: '172.17.0.2', isVpn: false };

function run() {
  const packets = readPcap(FILE);
  const events: FlightEvent[] = [];
  // The replay owns the clock, so it exists before the tracker that reads it.
  const replay = makeReplay(packets, (p) => tracker.ingest(p), () => tracker.tick());
  const tracker: FlowTracker = new FlowTracker({
    getHomeAirports: () => [HOME],
    onEvent: (e) => events.push(e),
    onSourceIp: () => {},
    now: replay.now,
  });
  replay.advance(packets.at(-1)!.t + 10 * 60_000); // long enough for every flow to land and expire
  return { packets, events, replay };
}

describe.skipIf(tsharkVersionText() === null)('pcap replay', () => {
  it('turns the capture into the flights that were on the wire', () => {
    const { packets, events, replay } = run();
    expect(replay.done()).toBe(true);
    expect(packets.every((p) => p.p.direction === (p.p.srcIp === '172.17.0.2' ? 'outbound' : 'inbound'))).toBe(true);

    const opened = events.filter((e) => e.event === 'opened').map((e) => (e as { flight: Flight }).flight);
    const web = opened.filter((f) => f.hostname === 'example.com' && !f.isLan);
    expect(web.map((f) => f.port).sort()).toEqual([443, 80].sort());
    expect(web.every((f) => f.direction === 'outbound' && f.dstIp === '172.66.147.243')).toBe(true);
    expect(opened.some((f) => f.detectedProtocol === 'DNS' && f.dstIp === '192.168.65.7')).toBe(true);
    // Every flight that opened also closed: the clock really ran on packet time.
    const closed = new Set(events.filter((e) => e.event === 'closed').map((e) => e.id));
    expect(opened.every((f) => closed.has(f.id))).toBe(true);
  });

  it('gives the same events on every run', () => {
    const strip = (es: FlightEvent[]) => JSON.stringify(es).replace(/\d{13}/g, 'T').replace(/-[0-9A-F]{6}"/g, '-ID"');
    expect(strip(run().events)).toBe(strip(run().events));
  });
});

describe('inferLocalIps', () => {
  it('picks the busiest IPv4 and IPv6 address', () => {
    const lines = ['10.0.0.2\t1.1.1.1', '8.8.8.8\t10.0.0.2', '\t\tfd00::2\t2606::1', '\t\t2606::2\tfd00::2'];
    expect(inferLocalIps(lines)).toEqual(new Set(['10.0.0.2', 'fd00::2']));
  });
});
