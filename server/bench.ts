// server/bench.ts — `npm run bench [file.pcap]`
// Tracker throughput on a capture: its packets repeated back to back on the capture's own
// clock, with nothing sent anywhere. Measures parse-free ingest plus the 250 ms ticks.
import { join } from 'path';
import { FlowTracker } from './flow-tracker.ts';
import { makeReplay, readPcap, type TimedPacket } from './replay.ts';

const file = process.argv[2] ?? join(import.meta.dirname, '..', 'tests', 'fixtures', 'example-com.pcap');
const t0 = performance.now();
const base = readPcap(file);
const dissectMs = performance.now() - t0;
const span = base.at(-1)!.t - base[0].t + 1;
const reps = Math.ceil(500_000 / base.length);
const packets: TimedPacket[] = [];
for (let r = 0; r < reps; r++) for (const { t, p } of base) packets.push({ t: t + r * span, p });

let events = 0;
const replay = makeReplay(packets, (p) => tracker.ingest(p), () => tracker.tick());
const tracker: FlowTracker = new FlowTracker({
  getHomeAirports: () => [],
  onEvent: () => events++,
  onSourceIp: () => {},
  now: replay.now,
});
const t1 = performance.now();
replay.advance(packets.at(-1)!.t);
const ms = performance.now() - t1;
console.log(`tshark dissect: ${base.length} packets in ${dissectMs.toFixed(0)} ms (process start included)`);
console.log(
  `tracker: ${packets.length} packets, ${events} events in ${ms.toFixed(0)} ms = ${Math.round(packets.length / (ms / 1000)).toLocaleString('en-US')} packets/s`,
);
process.exit(0); // reverse-DNS lookups may still be pending
