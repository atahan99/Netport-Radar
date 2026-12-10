// server/flow-tracker.ts
// Correlates RawPackets into flows (one per logical connection), runs the
// phase machine, and emits FlightEvents. Server owns phase + metrics; the
// client animates arcProgress.

import { LRUCache } from 'lru-cache';
import type { Flight, FlightEvent, FlightPhase, HomeAirport } from '../src/types.ts';
import { classify } from '../src/lib/classify.ts';
import { liveryColor, normalizeProcess } from '../src/lib/livery.ts';
import type { RawPacket } from './capture.ts';
import { geoLookup, resolveHostname } from './geo.ts';
import { lookupProcess } from './process-names.ts';
import { checkPin, type PinCheck } from './geo-check.ts';
import {
  DNS_HOLD_MS,
  HOLD_IDLE_MS,
  DESCENT_MS,
  STALE_MS,
  CLOSED_TTL_MS,
  EMIT_MIN_MS,
  TICK_MS,
  MAX_FLOWS,
  MAX_PTR_INFLIGHT,
  MAX_BEACON_KEYS,
} from './config.ts';
import {
  isLoopback,
  isMulticast,
  isPrivate,
  lanCity,
  hashIp,
  callsign,
  flagEmoji,
  ipv6Prefix64,
  canonicalHost,
} from './net-utils.ts';

// DoH can't be seen by DPI: the DNS lives inside TLS, so frame.protocols shows
// only tls/http2 and the flow is detected as HTTPS. When the SNI/hostname is a
// known public resolver, reclassify it to DoH, which draws a drone in the DNS
// family. The match is by name list, not by dissection.
const DOH_HOSTS = new Set([
  'dns.google',
  'cloudflare-dns.com',
  'one.one.one.one',
  'mozilla.cloudflare-dns.com',
  'dns.quad9.net',
  'doh.opendns.com',
  'dns.nextdns.io',
]);

interface Flow {
  flight: Flight;
  storageKey: string; // current key in `flows` (kept in sync on rekey)
  opened: boolean;
  createdAt: number;
  launchAt: number; // end of taxi / when opened
  lastPacketAt: number;
  closedAt?: number;
  descentAt?: number;
  finRst: boolean;
  hostnameResolved: boolean;
  processResolved: boolean;
  missNoted: boolean; // onProcessMiss already fired for this flow
  pktProc?: { pid: number; name: string }; // from the packet itself (Wireshark 5 --process-info)
  lastEmittedBytes: number;
  lastEmittedBps: number;
  lastEmitAt: number;
  bpsBuckets: number[]; // rolling 3s window — ring of TICK_MS byte buckets
  bpsBucket: number; // absolute index of the newest bucket (floor(t / TICK_MS))
  geoChecked: boolean; // first finite rttMs already spent on the pin check
  aliases: string[]; // other connections' tuples routed to this flow in byTuple (unindexed with it)
  ptrName?: string; // reverse DNS, kept even when SNI names the flight: CDN PTRs carry airport codes
  noDnsDecided: boolean;
  pin: { lat: number; lng: number; city: string; confidence: 'city' | 'country' | 'none' };
}

export interface FlowTrackerOpts {
  getHomeAirports: () => HomeAirport[];
  onEvent: (e: FlightEvent) => void;
  onSourceIp: (ip: string) => void; // feed home-airport detection
  selfProbeIps?: Set<string>; // geo-lookup provider IPs — never become flights
  tracerouteActive?: () => { ip: string } | null; // a running traceroute's packets never become flights
  // A young flow is still unattributed — ask the lsof poller to hurry up
  // (adaptive cadence). Debounced downstream; safe to call every tick.
  onProcessMiss?: () => void;
  // The flow table is full and a new flow was dropped (throttle downstream).
  onFlowLimit?: () => void;
  // Replay: the capture's own clock. The caller then drives tick() as that clock advances.
  now?: () => number;
}

// Only poke the poller for flows younger than this — if lsof hasn't seen the
// socket by now (retention window passed), it never will.
const PROCESS_MISS_WINDOW_MS = 5000;

// Throughput ring: 12 × TICK_MS (250ms) byte buckets = a rolling 3s window,
// O(1) per packet instead of one array entry per packet.
const BPS_BUCKET_COUNT = 12;
const BPS_WINDOW_S = (BPS_BUCKET_COUNT * TICK_MS) / 1000;

// noDns: a flow with no DNS answer and no SNI/Host is suspicious, but only
// once we have watched DNS long enough to know what it looked like.
const STARTUP_GRACE_MS = 120_000;
const NO_DNS_DELAY_MS = 5_000;

// Regular interval: the last BEACON_STARTS connection starts to one destination are evenly spaced.
const BEACON_STARTS = 5;
const BEACON_MIN_MS = 5_000;
const BEACON_MAX_MS = 3600_000;
const BEACON_JITTER = 0.15;
const BEACON_BURST_MS = 1000; // starts closer than this to a noted one are the same start
// One stray or one missed start leaves no even run for at most this many periods.
const BEACON_KEEP_PERIODS = 6;

// Each gap is held to the median, not a coefficient of variation: over four gaps
// a CV under 0.15 still lets one gap be a third longer than the rest.
function beaconPeriod(starts: number[]): number | undefined {
  if (starts.length < BEACON_STARTS) return undefined;
  const gaps = starts.slice(1).map((t, i) => t - starts[i]);
  const sorted = [...gaps].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const even = gaps.every((g) => g >= BEACON_MIN_MS && g <= BEACON_MAX_MS && Math.abs(g - median) <= BEACON_JITTER * median);
  // Whole seconds: a millisecond of drift must not re-patch every flagged flight.
  return even ? Math.round(median / 1000) * 1000 : undefined;
}

const isEnding = (f: Flow) => f.finRst || f.closedAt !== undefined;
const EVICTIONS_PER_TICK = 50;
// Parallel connections remembered per flight (oldest dropped first), so spoofed
// traffic can't grow the tuple index through one flight.
const MAX_ALIASES = 64;

export class FlowTracker {
  private evictionsThisTick = 0;
  private ptrInflight = 0;
  private flows = new Map<string, Flow>();
  // Secondary indexes so findFlow() is O(1) instead of scanning every flow per
  // packet. Only open flows live here — closed flows are unindexed in close().
  private byTuple = new Map<string, Flow>(); // literal 5-tuple of flow.flight
  private byHost = new Map<string, Flow>(); // host-form storage key (flowKey with host)
  private timer?: ReturnType<typeof setInterval>;
  private dnsIps = new LRUCache<string, true>({ max: 5000, ttl: 24 * 3600_000 });
  // Connection starts per destination; no ttl, so replay stays on the capture's clock.
  private beacons = new LRUCache<string, { starts: number[]; periodMs?: number; regularAt: number }>({ max: MAX_BEACON_KEYS });
  private now: () => number;
  private startedAt: number;

  private opts: FlowTrackerOpts;

  constructor(opts: FlowTrackerOpts) {
    this.opts = opts;
    this.now = opts.now ?? Date.now;
    this.startedAt = this.now();
    if (!opts.now) this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  stop() {
    clearInterval(this.timer);
  }

  /** Flow key — hostname merges v4/v6; IPv6 without host uses /64. */
  private flowKey(
    localIp: string,
    localPort: number,
    remoteIp: string,
    remotePort: number,
    proto: string,
    host?: string,
  ): string {
    const h = canonicalHost(host, remoteIp);
    if (h) return `${localIp}>host:${h}:${remotePort}:${proto}`;
    const remoteId = remoteIp.includes(':') ? `v6:${ipv6Prefix64(remoteIp)}` : `v4:${remoteIp}`;
    return `${localIp}:${localPort}>${remoteId}:${remotePort}:${proto}`;
  }

  /** Literal 5-tuple of a flow's flight (local → remote) — byTuple index key. */
  private tupleKey(f: Flight): string {
    return `${f.srcIp}:${f.srcPort}>${f.dstIp}:${f.dstPort}:${f.protocol}`;
  }

  /** Register a flow in the secondary indexes under its storage key. */
  private indexFlow(flow: Flow, storageKey: string): void {
    this.byTuple.set(this.tupleKey(flow.flight), flow);
    if (storageKey.includes('>host:')) this.byHost.set(storageKey, flow);
  }

  /** Drop a flow from the secondary indexes (idempotent; never evicts another flow). */
  private unindexFlow(flow: Flow): void {
    const tk = this.tupleKey(flow.flight);
    if (this.byTuple.get(tk) === flow) this.byTuple.delete(tk);
    if (this.byHost.get(flow.storageKey) === flow) this.byHost.delete(flow.storageKey);
    for (const a of flow.aliases) if (this.byTuple.get(a) === flow) this.byTuple.delete(a);
  }

  private findFlow(
    localIp: string,
    localPort: number,
    remoteIp: string,
    remotePort: number,
    proto: string,
    host?: string,
  ): { key: string; flow: Flow | undefined } {
    // Literal 5-tuple wins — FIN/RST and data packets without SNI must stay on-session.
    const tuple = `${localIp}:${localPort}>${remoteIp}:${remotePort}:${proto}`;
    const literal = this.byTuple.get(tuple);
    if (literal) {
      // A reused local port can hit a closed parallel connection's alias; a
      // different host name on it means a new connection, not this flight.
      const h = canonicalHost(host, remoteIp);
      const i = h ? literal.aliases.indexOf(tuple) : -1;
      if (i < 0 || h === canonicalHost(literal.flight.sni || literal.flight.hostname, literal.flight.dstIp)) {
        return { key: literal.storageKey, flow: literal };
      }
      literal.aliases.splice(i, 1);
      this.byTuple.delete(tuple);
    }

    const key = this.flowKey(localIp, localPort, remoteIp, remotePort, proto, host);
    const direct = this.flows.get(key);
    // A flow that saw FIN/RST (or is closed) only takes its own late packets. A new
    // connection to the same host gets its own flow on its tuple key — joining
    // would land its SNI packet on a flight that is about to land.
    // Closed by silence (no FIN/RST): the same tuple talking again is a resumed
    // session, not a late packet. Leaving flow undefined replaces the closed flow.
    if (direct?.closedAt !== undefined && !direct.finRst) return { key, flow: undefined };
    if (direct && !(isEnding(direct) && this.tupleKey(direct.flight) !== tuple)) return { key, flow: direct };
    if (direct) {
      const own = this.flowKey(localIp, localPort, remoteIp, remotePort, proto);
      return { key: own, flow: this.flows.get(own) };
    }

    const h = canonicalHost(host, remoteIp);
    if (h) {
      const byHost = this.byHost.get(`${localIp}>host:${h}:${remotePort}:${proto}`);
      if (byHost && !isEnding(byHost)) return { key: byHost.storageKey, flow: byHost };
    }
    return { key, flow: undefined };
  }

  // Oldest alias goes first: its connection has most likely ended, and a long-lived
  // flight must keep accepting new parallel connections.
  private addAlias(flow: Flow, tuple: string): void {
    if (flow.aliases.length >= MAX_ALIASES) {
      const old = flow.aliases.shift()!;
      if (this.byTuple.get(old) === flow) this.byTuple.delete(old);
    }
    this.byTuple.set(tuple, flow);
    flow.aliases.push(tuple);
  }

  private absorbFlow(keep: Flow, absorb: Flow, absorbKey: string): void {
    const k = keep.flight;
    const a = absorb.flight;
    k.bytesTx += a.bytesTx;
    k.bytesRx += a.bytesRx;
    k.bytesTotal += a.bytesTotal;
    k.packetsTotal += a.packetsTotal;
    if (a.isIPv6) k.isIPv6 = true;
    keep.lastPacketAt = Math.max(keep.lastPacketAt, absorb.lastPacketAt);
    // Merge throughput rings — align both to the current bucket, then add.
    const now = this.now();
    this.advanceBpsRing(keep, now);
    this.advanceBpsRing(absorb, now);
    for (let i = 0; i < BPS_BUCKET_COUNT; i++) keep.bpsBuckets[i] += absorb.bpsBuckets[i];
    if (absorb.hostnameResolved && !keep.hostnameResolved) {
      keep.flight.hostname = a.hostname;
      keep.flight.sni = a.sni;
      keep.hostnameResolved = true;
    }
    if (absorb.processResolved && !keep.processResolved) {
      keep.flight.process = a.process;
      keep.flight.processRaw = a.processRaw;
      keep.flight.pid = a.pid;
      keep.flight.liveryColor = a.liveryColor;
      keep.processResolved = true;
    }
    this.flows.delete(absorbKey);
    this.unindexFlow(absorb);
    if (!absorb.opened) this.noteStart(keep, absorb.createdAt); // it never reaches the open in tick()
    // Later packets on the absorbed connection (no SNI) keep feeding the keeper.
    for (const t of [this.tupleKey(a), ...absorb.aliases]) this.addAlias(keep, t);
    if (absorb.opened) {
      this.opts.onEvent({
        event: 'closed',
        id: a.id,
        bytesTotal: a.bytesTotal,
        durationMs: a.durationMs,
      });
    }
  }

  private tryRekeyByHostname(flow: Flow, key: string): void {
    const f = flow.flight;
    const h = canonicalHost(f.sni || f.hostname, f.dstIp);
    if (!h) return;
    const newKey = this.flowKey(f.srcIp, f.srcPort, f.dstIp, f.dstPort, f.protocol, h);
    if (newKey === key) return;

    const existing = this.flows.get(newKey);
    if (existing && existing !== flow) {
      // An ending flow keeps the host slot; this one stays on its tuple key.
      if (!isEnding(existing)) this.absorbFlow(existing, flow, key);
      return;
    }

    this.flows.delete(key);
    if (this.byHost.get(key) === flow) this.byHost.delete(key);
    this.flows.set(newKey, flow);
    flow.storageKey = newKey;
    this.byHost.set(newKey, flow); // newKey is always host-form here (h is set)
    // byTuple entry is untouched — the flight's literal tuple didn't change.
  }

  get size(): number {
    return this.flows.size;
  }

  // Every flight the client has been told about and that hasn't closed yet —
  // the state a (re)connecting client needs.
  snapshot(): Flight[] {
    const out: Flight[] = [];
    for (const flow of this.flows.values()) {
      if (flow.opened && flow.closedAt === undefined) out.push({ ...flow.flight });
    }
    return out;
  }

  // An open flight the client knows about (control messages reference it by id).
  getFlight(id: string): Flight | undefined {
    for (const flow of this.flows.values()) {
      if (flow.flight.id === id && flow.opened && flow.closedAt === undefined) return flow.flight;
    }
    return undefined;
  }

  clear(): void {
    this.flows.clear();
    this.byTuple.clear();
    this.byHost.clear();
    this.beacons.clear();
    this.startedAt = this.now();
  }

  ingest(p: RawPacket): void {
    // never shown/logged: loopback + multicast/broadcast (local discovery chatter)
    if (isLoopback(p.srcIp) || isLoopback(p.dstIp) || isMulticast(p.dstIp)) return;
    // Only a unicast reply from port 53 vouches for an IP; mDNS/LLMNR answers are anyone's to forge.
    if (p.direction === 'inbound' && p.srcPort === 53) for (const ip of p.dnsAnswers ?? []) this.dnsIps.set(ip, true);
    // self-noise: reverse-DNS (ours + the OS's) shouldn't appear as DNS flights
    if (p.host && (p.host.endsWith('.in-addr.arpa') || p.host.endsWith('.ip6.arpa'))) return;

    const out = p.direction === 'outbound';
    const localIp = out ? p.srcIp : p.dstIp;
    const localPort = out ? p.srcPort : p.dstPort;
    const remoteIp = out ? p.dstIp : p.srcIp;
    const remotePort = out ? p.dstPort : p.srcPort;
    // the one geo-lookup we make at boot shouldn't show up as a flight
    if (this.opts.selfProbeIps?.has(remoteIp)) return;
    const trace = this.opts.tracerouteActive?.();
    if (trace) {
      // traceroute: UDP probes to the target on 33434+, answered by ICMP time-exceeded/port-unreachable
      if (out && p.protocol === 'UDP' && remoteIp === trace.ip && p.dstPort >= 33434 && p.dstPort <= 33534) return;
      if (!out && p.protocol === 'ICMP') return;
    }
    const host = p.host;

    if (out) this.opts.onSourceIp(localIp);

    const { key, flow: existing } = this.findFlow(
      localIp,
      localPort,
      remoteIp,
      remotePort,
      p.protocol,
      host,
    );

    let flow = existing;
    const now = this.now();
    if (!flow) {
      // Bounded: a port scan or spoofed flood must not grow memory without
      // limit, nor lock real traffic out — evict one flow to make room.
      if (this.flows.size >= MAX_FLOWS) {
        this.opts.onFlowLimit?.();
        // evictOne is O(n), so evictions are budgeted per tick. Outbound gets 4x the
        // room (it's usually this machine's own traffic), but a LAN host can spoof our
        // source IP, so it is still bounded.
        if (this.evictionsThisTick >= EVICTIONS_PER_TICK * (out ? 4 : 1)) return;
        this.evictionsThisTick++;
        this.evictOne();
      }
      flow = this.create(p, localIp, localPort, remoteIp, remotePort, now, key);
      this.flows.delete(key); // a replaced closed flow must not lend its old Map slot (eviction order)
      this.flows.set(key, flow);
      this.indexFlow(flow, key);
    }
    if (flow.closedAt) return; // ignore packets after close

    const f = flow.flight;
    const tuple = `${localIp}:${localPort}>${remoteIp}:${remotePort}:${p.protocol}`;
    // Another connection joined by host key: its SNI-less packets must find this flow too.
    if (!this.byTuple.has(tuple)) {
      this.addAlias(flow, tuple);
      this.noteStart(flow, now);
    }
    if (p.isIPv6) f.isIPv6 = true;
    if (out) f.bytesTx += p.length;
    else f.bytesRx += p.length;
    f.bytesTotal = f.bytesTx + f.bytesRx;
    f.packetsTotal++;
    flow.lastPacketAt = now;
    this.advanceBpsRing(flow, now);
    flow.bpsBuckets[flow.bpsBucket % BPS_BUCKET_COUNT] += p.length;
    // Only the flow's own connection ending lands it — a parallel one closing must not.
    if ((p.tcpFin || p.tcpRst) && tuple === this.tupleKey(f)) flow.finRst = true;
    if (p.pid && p.procName && !flow.pktProc) flow.pktProc = { pid: p.pid, name: p.procName };
    // !f.sni, not !hostnameResolved: a reverse-DNS label must not block the real name.
    if (p.host && !f.sni) {
      f.hostname = p.host;
      f.sni = p.host;
      flow.hostnameResolved = true;
      if (flow.opened) this.opts.onEvent({ event: 'hostname', id: f.id, hostname: p.host, sni: p.host });
      this.maybeReclassifyDoH(flow);
      this.tryRekeyByHostname(flow, key);
      this.recheckGeo(flow);
    }
    if (p.rttMs !== undefined && !flow.geoChecked) this.checkGeo(flow, p.rttMs);
    // data resumes (or first bytes after a 0-byte open) → cruise
    if (flow.opened && f.bytesTotal > 0 && (f.phase === 'hold' || f.phase === 'taxi')) this.setPhase(flow, 'cruise');
  }

  // One-shot: compare the GeoIP pin with the handshake RTT. A flow that can't
  // be judged (fallback home, no pin) spends the check and stays silent; LAN flows return before it is spent.
  private checkGeo(flow: Flow, rttMs: number): void {
    const f = flow.flight;
    if (f.isLan || !Number.isFinite(rttMs) || rttMs <= 0) return;
    const home = this.resolveHome(f.srcIp);
    if (!home) return; // home not loaded yet (startup) — keep the check for a later RTT
    flow.geoChecked = true;
    const res = checkPin({ lat: home.lat, lng: home.lng, source: home.source ?? 'lookup' }, flow.pin, rttMs, flow.ptrName, f.sni);
    if (!res) return;
    f.rttMs = Math.round(rttMs * 10) / 10;
    this.applyGeo(flow, res, { rttMs: f.rttMs });
  }

  // A host name that arrives after an 'impossible' verdict may name the airport.
  private recheckGeo(flow: Flow): void {
    const f = flow.flight;
    if (f.geoCheck !== 'impossible' || f.rttMs === undefined) return;
    const home = this.resolveHome(f.srcIp);
    if (!home) return;
    const res = checkPin({ lat: home.lat, lng: home.lng, source: home.source ?? 'lookup' }, flow.pin, f.rttMs, flow.ptrName, f.sni);
    if (res?.geoCheck === 'moved') this.applyGeo(flow, res, {});
  }

  private applyGeo(flow: Flow, res: PinCheck, patch: Partial<Flight>): void {
    const f = flow.flight;
    f.geoCheck = patch.geoCheck = res.geoCheck;
    if (res.airport) {
      patch.geoLat = f.geoLat = flow.pin.lat;
      patch.geoLng = f.geoLng = flow.pin.lng;
      patch.geoCity = f.geoCity = flow.pin.city;
      patch.geoCountry = f.geoCountry = f.country;
      patch.dstLat = f.dstLat = res.lat;
      patch.dstLng = f.dstLng = res.lng;
      patch.city = f.city = res.airport.city;
      patch.country = f.country = res.airport.country;
      patch.countryFlag = f.countryFlag = flagEmoji(res.airport.country);
      patch.geoConfidence = f.geoConfidence = 'city'; // an airport is a city, not a country guess
    }
    if (flow.opened) this.opts.onEvent({ event: 'updated', id: f.id, patch });
  }

  // Victim: the oldest flow the client can't see (closed or never opened —
  // Map order is creation order), else the one idle longest. O(n), but only
  // runs while the table is full.
  private evictOne(): void {
    let victim: Flow | undefined;
    for (const flow of this.flows.values()) {
      if (flow.closedAt || !flow.opened) {
        victim = flow;
        break;
      }
      if (!victim || flow.lastPacketAt < victim.lastPacketAt) victim = flow;
    }
    if (!victim) return;
    if (victim.opened && !victim.closedAt) this.close(victim); // client drops it too
    this.unindexFlow(victim);
    this.flows.delete(victim.storageKey);
  }

  private create(
    p: RawPacket,
    localIp: string,
    localPort: number,
    remoteIp: string,
    remotePort: number,
    now: number,
    flowKey: string,
  ): Flow {
    const geo = geoLookup(remoteIp);
    const home = this.resolveHome(localIp);
    const lan = isPrivate(remoteIp);

    // Destination placement (the display must not lie about where this goes):
    //  • LAN → park at home, it orbits there (LAN orbit).
    //  • known geo → real coords.
    //  • public but un-geolocatable → a deterministic "unknown shelf" in the
    //    mid-Atlantic with country '??' — honest "somewhere, location unknown",
    //    never confused with home/LAN.
    let dstLat: number;
    let dstLng: number;
    let country: string;
    let city: string;
    let flag: string;
    let geoConfidence: Flight['geoConfidence'];
    if (lan) {
      dstLat = home?.lat ?? 0;
      dstLng = home?.lng ?? 0;
      country = 'LAN';
      city = lanCity(remoteIp);
      flag = '';
      geoConfidence = 'city';
    } else if (geo) {
      dstLat = geo.lat;
      dstLng = geo.lng;
      country = geo.country;
      city = geo.city || 'Unknown';
      flag = flagEmoji(geo.country);
      geoConfidence = geo.confidence;
    } else {
      const j = hashIp(remoteIp);
      dstLat = -5 + (j % 1000) / 100; // -5..5
      dstLng = -30 + (Math.floor(j / 1000) % 1600) / 100; // -30..-14
      country = '??';
      city = 'Unknown location';
      flag = '';
      geoConfidence = 'none';
    }

    const flight: Flight = {
      id: callsign(p.detectedProtocol),
      process: '—',
      processRaw: '',
      pid: 0,
      protocol: p.protocol,
      detectedProtocol: p.detectedProtocol,
      port: remotePort,
      srcIp: localIp,
      dstIp: remoteIp,
      srcPort: localPort,
      dstPort: remotePort,
      isIPv6: p.isIPv6,
      homeAirportId: home?.id ?? 'primary',
      dstLat,
      dstLng,
      country,
      countryFlag: flag,
      geoConfidence,
      city,
      org: geo?.org ?? 'Unknown',
      asn: geo?.asn ?? '',
      hostname: remoteIp,
      sni: undefined,
      aircraftType: classify(p.detectedProtocol, 0, 0),
      phase: 'taxi',
      liveryColor: liveryColor(remoteIp),
      bytesTotal: 0,
      bytesTx: 0,
      bytesRx: 0,
      bytesPerSec: 0,
      packetsTotal: 0,
      durationMs: 0,
      arcProgress: 0,
      direction: p.direction,
      isLan: lan,
      startedAt: now,
    };

    // async reverse DNS (in case no SNI/host comes through)
    // Capped in-flight count: under a flood most lookups are skipped (SNI/host
    // usually names the flow anyway) instead of queueing thousands of PTRs.
    if (!lan && this.ptrInflight < MAX_PTR_INFLIGHT) {
      this.ptrInflight++;
      void resolveHostname(remoteIp).then((name) => {
        this.ptrInflight--;
        // By reference: SNI may have re-keyed this flow under its hostname by now,
        // and the old key may hold another flow (IPv6 /64 keys).
        if (name === remoteIp || this.flows.get(flow.storageKey) !== flow) return;
        flow.ptrName = name;
        this.recheckGeo(flow); // short flows close before PTR answers; they are still on the map, landing
        if (flow.closedAt || flow.hostnameResolved) return;
        flow.flight.hostname = name;
        flow.hostnameResolved = true;
        // Process livery (brand color) wins; only hash the hostname when the
        // owning process is still unknown.
        if (!flow.processResolved) flow.flight.liveryColor = liveryColor(name);
        // A label only: PTR is set by whoever owns the IP, so it never merges flights or marks DoH.
        if (flow.opened) this.opts.onEvent({ event: 'hostname', id: flow.flight.id, hostname: name });
      });
    }

    const flow: Flow = {
      flight,
      storageKey: flowKey,
      opened: false,
      createdAt: now,
      launchAt: now,
      lastPacketAt: now,
      finRst: false,
      hostnameResolved: false,
      processResolved: false,
      missNoted: false,
      pktProc: p.pid && p.procName ? { pid: p.pid, name: p.procName } : undefined,
      lastEmittedBytes: -1,
      lastEmittedBps: -1,
      lastEmitAt: 0,
      bpsBuckets: new Array<number>(BPS_BUCKET_COUNT).fill(0),
      bpsBucket: Math.floor(now / TICK_MS),
      geoChecked: false,
      aliases: [],
      noDnsDecided: false,
      pin: { lat: dstLat, lng: dstLng, city, confidence: geoConfidence },
    };
    this.resolveProcess(flow);
    return flow;
  }

  // Advance a flow's throughput ring to the bucket containing `now`, zeroing
  // any skipped slots (capped at one full revolution). O(1), no allocation.
  private advanceBpsRing(flow: Flow, now: number): void {
    const bucket = Math.floor(now / TICK_MS);
    if (bucket <= flow.bpsBucket) return;
    const steps = Math.min(bucket - flow.bpsBucket, BPS_BUCKET_COUNT);
    for (let i = 1; i <= steps; i++) flow.bpsBuckets[(flow.bpsBucket + i) % BPS_BUCKET_COUNT] = 0;
    flow.bpsBucket = bucket;
  }

  // A new connection (5-tuple) to this flight's destination started at `at`. The
  // destination is flagged while its last BEACON_STARTS starts are evenly spaced, and
  // stays flagged over uneven starts until BEACON_KEEP_PERIODS periods pass without an
  // even run. A flight that got the period keeps it.
  private noteStart(flow: Flow, at: number): void {
    const f = flow.flight;
    if (f.isLan || f.direction !== 'outbound' || f.dstPort === 53) return;
    // sni only: a reverse-DNS label arrives at no fixed time and its owner sets it.
    const key = `${canonicalHost(f.sni, f.dstIp) ?? f.dstIp}:${f.dstPort}`;
    const b = this.beacons.get(key) ?? { starts: [], regularAt: 0 };
    this.beacons.set(key, b);
    // A dual-stack race or a pair of parallel connections is one start, or it would hide the rhythm.
    if (!b.starts.some((s) => Math.abs(s - at) < BEACON_BURST_MS)) {
      b.starts.push(at);
      b.starts.sort((x, y) => x - y); // an open reports its creation time, up to DNS_HOLD_MS back
      if (b.starts.length > BEACON_STARTS) b.starts.shift();
      const period = beaconPeriod(b.starts);
      if (period) {
        b.periodMs = period;
        b.regularAt = at;
      } else if (b.periodMs && at - b.regularAt > BEACON_KEEP_PERIODS * b.periodMs) b.periodMs = undefined;
    }
    if (b.periodMs && f.beaconMs !== b.periodMs) {
      f.beaconMs = b.periodMs;
      if (flow.opened) this.opts.onEvent({ event: 'updated', id: f.id, patch: { beaconMs: f.beaconMs } });
    }
  }

  private resolveHome(localIp: string): HomeAirport | undefined {
    const homes = this.opts.getHomeAirports();
    return homes.find((h) => h.ip === localIp) ?? homes.find((h) => h.id === 'primary') ?? homes[0];
  }

  // Look up the owning process (lsof poll catches up within ~2s, faster while
  // boosted). Returns true on the tick it first resolves, so the caller can
  // emit a recolor patch.
  private resolveProcess(flow: Flow): boolean {
    if (flow.processResolved) return false;
    const pp = flow.pktProc;
    const proc = pp
      ? { process: normalizeProcess(pp.name), processRaw: pp.name, pid: pp.pid }
      : lookupProcess(flow.flight.srcPort, flow.flight.protocol, flow.flight.isIPv6);
    if (!proc) {
      // Young flow with no attribution → boost the lsof cadence. First miss
      // only — re-noting on every tick kept the boost window refreshed forever.
      if (!flow.missNoted && this.now() - flow.createdAt < PROCESS_MISS_WINDOW_MS) {
        flow.missNoted = true;
        this.opts.onProcessMiss?.();
      }
      return false;
    }
    const f = flow.flight;
    f.process = proc.process;
    f.processRaw = proc.processRaw;
    f.pid = proc.pid;
    f.liveryColor = liveryColor(proc.process);
    flow.processResolved = true;
    return true;
  }

  // SNI/hostname revealed a known DoH resolver → it's DNS traffic, not HTTPS.
  private maybeReclassifyDoH(flow: Flow): void {
    const f = flow.flight;
    if (f.detectedProtocol === 'DoH' || f.dstPort !== 443) return; // ping, DoT, plain DNS to a resolver aren't DoH
    const host = (f.sni || f.hostname || '').toLowerCase();
    if (!DOH_HOSTS.has(host)) return;
    f.detectedProtocol = 'DoH';
    f.aircraftType = classify('DoH', f.bytesTotal, f.durationMs);
    if (flow.opened) {
      this.opts.onEvent({
        event: 'updated',
        id: f.id,
        patch: { detectedProtocol: f.detectedProtocol, aircraftType: f.aircraftType },
      });
    }
  }

  private setPhase(flow: Flow, phase: FlightPhase): void {
    if (flow.flight.phase === phase) return;
    flow.flight.phase = phase;
    if (flow.opened) this.opts.onEvent({ event: 'phase', id: flow.flight.id, phase });
  }

  tick(): void {
    this.evictionsThisTick = 0;
    const now = this.now();
    for (const [key, flow] of this.flows) {
      const f = flow.flight;

      // closed flows: clean up after TTL
      if (flow.closedAt) {
        if (now - flow.closedAt > CLOSED_TTL_MS) this.flows.delete(key);
        continue;
      }

      // process attribution — late resolution recolors the plane
      if (this.resolveProcess(flow) && flow.opened) {
        this.opts.onEvent({
          event: 'updated',
          id: f.id,
          patch: {
            process: f.process,
            processRaw: f.processRaw,
            pid: f.pid,
            liveryColor: f.liveryColor,
          },
        });
      }

      // emit `opened` after the DNS hold (taxi)
      if (!flow.opened) {
        if (now - flow.createdAt >= DNS_HOLD_MS || flow.hostnameResolved) {
          flow.opened = true;
          flow.launchAt = now;
          f.phase = f.bytesTotal > 0 ? 'cruise' : 'taxi';
          this.noteStart(flow, flow.createdAt); // at open, not creation: the server name is known by now
          this.opts.onEvent({ event: 'opened', flight: { ...f } });
        }
        continue;
      }

      // noDns: decided once — at first SNI/Host, or NO_DNS_DELAY_MS after open
      if (!flow.noDnsDecided) {
        if (flow.launchAt < this.startedAt + STARTUP_GRACE_MS) flow.noDnsDecided = true;
        else if (f.isLan || f.direction !== 'outbound' || f.dstPort === 53 || f.dstPort === 853) flow.noDnsDecided = true;
        else if (f.sni || now - flow.launchAt >= NO_DNS_DELAY_MS) {
          flow.noDnsDecided = true;
          // no answers seen at all = tcpdump backend or all-DoH: nothing to judge by
          if (!f.sni && this.dnsIps.size > 0 && !this.dnsIps.has(f.dstIp)) {
            f.noDns = true;
            this.opts.onEvent({ event: 'updated', id: f.id, patch: { noDns: true } });
          }
        }
      }

      // rolling 3s throughput
      this.advanceBpsRing(flow, now);
      let windowBytes = 0;
      for (const b of flow.bpsBuckets) windowBytes += b;
      f.bytesPerSec = Math.round(windowBytes / BPS_WINDOW_S);
      f.durationMs = now - flow.launchAt;

      // late aircraft upgrade (cargo / satellite emerge with volume + time)
      const upgraded = classify(f.detectedProtocol, f.bytesTotal, f.durationMs);
      if (upgraded !== f.aircraftType) {
        f.aircraftType = upgraded;
        this.opts.onEvent({ event: 'updated', id: f.id, patch: { aircraftType: upgraded } });
      }

      // phase machine
      if (flow.finRst && f.phase !== 'descent') {
        flow.descentAt = now;
        this.setPhase(flow, 'descent');
      } else if (f.phase === 'descent' && flow.descentAt && now - flow.descentAt >= DESCENT_MS) {
        this.close(flow);
        continue;
      } else if (now - flow.lastPacketAt > STALE_MS) {
        this.close(flow);
        continue;
      } else if (f.phase === 'cruise' && now - flow.lastPacketAt > HOLD_IDLE_MS) {
        this.setPhase(flow, 'hold');
      }

      // throttled metric update — fires when bytes or rate changed (so the rate
      // decays to 0 on an idle flow) but at most once a second per flow. Phase,
      // hostname, recolor, opened and closed events stay immediate.
      if (
        (f.bytesTotal !== flow.lastEmittedBytes || f.bytesPerSec !== flow.lastEmittedBps) &&
        now - flow.lastEmitAt >= EMIT_MIN_MS
      ) {
        flow.lastEmittedBytes = f.bytesTotal;
        flow.lastEmittedBps = f.bytesPerSec;
        flow.lastEmitAt = now;
        this.opts.onEvent({
          event: 'updated',
          id: f.id,
          patch: {
            bytesTotal: f.bytesTotal,
            bytesTx: f.bytesTx,
            bytesRx: f.bytesRx,
            bytesPerSec: f.bytesPerSec,
            packetsTotal: f.packetsTotal,
            durationMs: f.durationMs,
          },
        });
      }
    }
  }

  private close(flow: Flow): void {
    const f = flow.flight;
    flow.closedAt = this.now();
    this.unindexFlow(flow); // closed flows must never be served by the indexes
    f.phase = 'landed';
    this.opts.onEvent({
      event: 'closed',
      id: f.id,
      bytesTotal: f.bytesTotal,
      durationMs: f.durationMs,
    });
  }
}
