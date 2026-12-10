// src/lib/live-state.ts
// The live client's flight list and how server messages change it. Kept apart
// from the WebSocket/rAF wiring in live.ts so it can be tested directly.
// Everything arriving over the socket is treated as untrusted input.

import { CRUISE_TARGET } from '@/config';
import { AIRCRAFT_TYPES, FLIGHT_PHASES, type Flight, type FlightEvent, type FlightPhase, type HomeAirport, type ServerMessage } from '@/types';

export interface LiveFlight extends Flight {
  phaseStartedAt: number; // client clock (performance.now) when current phase began
  cruiseBase: number; // arcProgress when cruise/descent began (for resume)
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isLat = (v: unknown) => isNum(v) && Math.abs(v) <= 90;
const isLng = (v: unknown) => isNum(v) && Math.abs(v) <= 180;
// Views index lookup tables by these, so an unknown value would throw in render.
const isPhase = (v: unknown): v is FlightPhase => (FLIGHT_PHASES as readonly unknown[]).includes(v);
const isType = (v: unknown) => (AIRCRAFT_TYPES as readonly unknown[]).includes(v);
// Interpolated into marker cssText, so only plain hex colors.
const isColor = (v: unknown) => isStr(v) && /^#[0-9a-f]{3,8}$/i.test(v);
// Values whose allowed set is narrower than their primitive type.
const FIELD_CHECKS: Record<string, (v: unknown) => boolean> = {
  phase: isPhase,
  aircraftType: isType,
  liveryColor: isColor,
  geoCheck: (v) => v === 'ok' || v === 'moved' || v === 'impossible',
  dstLat: isLat,
  dstLng: isLng,
  geoLat: isLat,
  geoLng: isLng,
};
// Optional fields the server adds after open; absent on the target until then.
const OPTIONAL_PATCH_KEYS: Record<string, string> = {
  rttMs: 'number',
  geoCheck: 'string',
  geoLat: 'number',
  geoLng: 'number',
  geoCity: 'string',
  geoCountry: 'string',
  noDns: 'boolean',
  beaconMs: 'number',
};

// Home airports are drawn at lat/lng and labelled; drop entries the render loops can't use.
function validHomeAirports(list: unknown[]): HomeAirport[] {
  return list.filter(
    (a): a is HomeAirport =>
      isObj(a) && isStr(a.id) && isStr(a.label) && isLat(a.lat) && isLng(a.lng) && typeof a.isVpn === 'boolean',
  );
}

// The fields the views read without null checks. A flight missing any of them
// would throw inside a render or rAF loop.
export function isFlight(v: unknown): v is Flight {
  return (
    isObj(v) &&
    isStr(v.id) &&
    isStr(v.process) &&
    isStr(v.hostname) &&
    isPhase(v.phase) &&
    isStr(v.homeAirportId) &&
    isColor(v.liveryColor) &&
    isType(v.aircraftType) &&
    isStr(v.detectedProtocol) &&
    isStr(v.country) &&
    isLat(v.dstLat) &&
    isLng(v.dstLng) &&
    isNum(v.bytesTotal) &&
    isNum(v.packetsTotal) &&
    isNum(v.startedAt) &&
    isNum(v.arcProgress) &&
    typeof v.isLan === 'boolean'
  );
}

// Shape check only — per-event fields are checked in apply().
export function parseServerMessage(raw: unknown): ServerMessage | null {
  if (!isStr(raw)) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(v) || !isStr(v.type)) return null;
  switch (v.type) {
    case 'init':
      return Array.isArray(v.homeAirports) && isObj(v.backend) && Array.isArray(v.backend.interfaces) && Array.isArray(v.flights)
        ? ({ ...v, homeAirports: validHomeAirports(v.homeAirports) } as unknown as ServerMessage)
        : null;
    case 'home_update':
      return Array.isArray(v.homeAirports)
        ? { type: 'home_update', homeAirports: validHomeAirports(v.homeAirports) }
        : null;
    case 'batch':
      return Array.isArray(v.events) ? (v as unknown as ServerMessage) : null;
    case 'reset':
      return { type: 'reset' };
    case 'stats': {
      const s = v.stats;
      if (!isObj(s) || !(s.lastPacketAgoMs === null || isNum(s.lastPacketAgoMs))) return null;
      const counts = ['packetsPerSec', 'rejectedLines', 'flows', 'maxFlows', 'tableFull', 'restarts', 'wsSkipped'];
      return counts.every((k) => isNum(s[k])) ? (v as unknown as ServerMessage) : null;
    }
    case 'log':
      return isStr(v.ndjson) ? (v as unknown as ServerMessage) : null;
    case 'error':
      return isStr(v.code) && isStr(v.message) ? (v as unknown as ServerMessage) : null;
    case 'traceroute_result': {
      if (!isStr(v.id) || !Array.isArray(v.hops)) return null;
      const hops = v.hops.flatMap((h) =>
        isObj(h) && isNum(h.n)
          ? [{ n: h.n, ...(isStr(h.ip) ? { ip: h.ip.slice(0, 45) } : {}), ...(isNum(h.ms) ? { ms: h.ms } : {}) }]
          : [],
      );
      return { type: 'traceroute_result', id: v.id, hops, ...(isStr(v.error) ? { error: v.error.slice(0, 200) } : {}) };
    }
    default:
      return null;
  }
}

// Copy only fields the flight already has (or the listed optional ones), with the same
// primitive type. The loop runs over our own field names, never the message's, so a
// patch cannot name a property to write.
function applyPatch(lf: LiveFlight, patch: unknown): void {
  if (!isObj(patch)) return;
  const target = lf as unknown as Record<string, unknown>;
  for (const k of new Set([...Object.keys(target), ...Object.keys(OPTIONAL_PATCH_KEYS)])) {
    if (k === 'id' || !Object.hasOwn(patch, k)) continue;
    const val = patch[k];
    const want = Object.hasOwn(OPTIONAL_PATCH_KEYS, k) ? OPTIONAL_PATCH_KEYS[k] : typeof target[k];
    if (typeof val !== want) continue;
    if (typeof val === 'number' && !Number.isFinite(val)) continue;
    if (FIELD_CHECKS[k] && !FIELD_CHECKS[k](val)) continue;
    target[k] = val;
  }
}

export class LiveState {
  readonly flights: LiveFlight[] = [];
  readonly byId = new Map<string, LiveFlight>();

  // Replace everything with the server's snapshot (init).
  seed(snapshot: unknown[], now: number): void {
    this.clear();
    for (const f of snapshot) {
      if (isFlight(f)) this.add(f, now);
    }
  }

  clear(): void {
    this.flights.length = 0;
    this.byId.clear();
  }

  remove(index: number): LiveFlight {
    const [lf] = this.flights.splice(index, 1);
    this.byId.delete(lf.id);
    return lf;
  }

  // Drop landed flights older than ttl, and beyond maxLanded keep only the newest:
  // a port scan lands hundreds of flows a second, and every frame walks this list.
  pruneLanded(now: number, ttl: number, maxLanded: number): LiveFlight[] {
    const landed = this.flights.filter((f) => f.phase === 'landed');
    const drop = new Set(landed.filter((f) => now - f.phaseStartedAt > ttl));
    const kept = landed.filter((f) => !drop.has(f));
    if (kept.length > maxLanded) {
      kept.sort((a, b) => a.phaseStartedAt - b.phaseStartedAt);
      for (const f of kept.slice(0, kept.length - maxLanded)) drop.add(f);
    }
    if (drop.size === 0) return [];
    for (let i = this.flights.length - 1; i >= 0; i--) {
      if (drop.has(this.flights[i])) this.remove(i);
    }
    return [...drop];
  }

  // Returns true when the change should reach the views immediately
  // (membership or phase), false for metric-only updates.
  apply(e: FlightEvent, now: number): boolean {
    if (!isObj(e)) return false;
    if (e.event === 'opened') {
      if (!isFlight(e.flight)) return false;
      const existing = this.byId.get(e.flight.id);
      if (existing) {
        // Snapshot + a batch queued before it can both carry the same flight.
        applyPatch(existing, e.flight);
        return true;
      }
      this.add(e.flight, now);
      return true;
    }
    if (!isStr(e.id)) return false;
    const lf = this.byId.get(e.id);
    if (!lf) return false;
    if (e.event === 'updated') {
      applyPatch(lf, e.patch);
      return false;
    }
    if (e.event === 'hostname') {
      if (!isStr(e.hostname)) return false;
      lf.hostname = e.hostname;
      if (isStr(e.sni)) lf.sni = e.sni;
      return false;
    }
    if (e.event === 'phase') {
      if (!isPhase(e.phase)) return false;
      const changed = lf.phase !== e.phase;
      if (changed) {
        lf.phaseStartedAt = now;
        lf.cruiseBase = lf.arcProgress;
      }
      lf.phase = e.phase;
      return changed;
    }
    if (e.event === 'closed') {
      if (isNum(e.bytesTotal)) lf.bytesTotal = e.bytesTotal;
      if (isNum(e.durationMs)) lf.durationMs = e.durationMs;
      lf.landedAt = Date.now();
      if (lf.phase !== 'landed') {
        lf.phase = 'landed';
        lf.phaseStartedAt = now;
        return true;
      }
    }
    return false;
  }

  private add(f: Flight, now: number): void {
    // The server always sends arcProgress 0. A flight already past cruise would sit at home
    // (hold) or sweep the whole arc (descent), so start it at the hold point.
    const at = f.phase === 'hold' || f.phase === 'descent' ? CRUISE_TARGET : f.arcProgress;
    const lf: LiveFlight = { ...f, arcProgress: at, phaseStartedAt: now, cruiseBase: at };
    this.byId.set(lf.id, lf);
    this.flights.push(lf);
  }
}
