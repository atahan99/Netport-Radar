// src/lib/flags.ts
// Security flags derived from fields the server already sends. One source for
// the board, session stats, map chips and the flight card.

import type { Flight } from '@/types';

export const FLAG_KEYS = ['noDns', 'pinImpossible', 'pinUnverified', 'regularInterval'] as const;
export type FlagKey = (typeof FLAG_KEYS)[number];
export type FlightFlags = Record<FlagKey, boolean>;

export const FLAG_LABELS: Record<FlagKey, string> = {
  noDns: 'no DNS seen',
  pinImpossible: 'impossible pin',
  pinUnverified: 'pin unverified',
  regularInterval: 'regular interval',
};

type FlagFields = Pick<Flight, 'noDns' | 'geoCheck' | 'geoConfidence' | 'beaconMs'>;

// The RTT rules out where GeoIP put the pin. A city-level claim is then wrong
// (impossible); a country centroid was only ever a guess (unverified).
export function flightFlags(f: FlagFields): FlightFlags {
  const tooFar = f.geoCheck === 'impossible';
  return {
    noDns: f.noDns === true,
    pinImpossible: tooFar && f.geoConfidence === 'city',
    pinUnverified: tooFar && f.geoConfidence !== 'city',
    regularInterval: f.beaconMs !== undefined,
  };
}

export function flagReasons(f: FlagFields): string[] {
  const flags = flightFlags(f);
  return FLAG_KEYS.filter((k) => flags[k]).map((k) =>
    k === 'regularInterval' ? `${FLAG_LABELS[k]} (every ${fmtPeriod(f.beaconMs!)})` : FLAG_LABELS[k],
  );
}

const fmtPeriod = (ms: number) => (ms < 120_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);

export const isFlagged = (f: FlagFields): boolean =>
  f.noDns === true || f.geoCheck === 'impossible' || f.beaconMs !== undefined;

// Text (not color alone) so the verdict is readable without seeing the map.
export function geoCheckText(f: Flight): string {
  if (!f.geoCheck || f.rttMs === undefined)
    return f.protocol === 'TCP' ? 'Location not checked yet' : `Location not checked (${f.protocol} has no handshake to time)`;
  const rtt = `RTT ${f.rttMs} ms`;
  if (f.geoCheck === 'ok') return `✓ ${rtt} — location consistent`;
  if (f.geoCheck === 'moved') {
    const said = f.geoCity && f.geoCity !== 'Unknown' ? f.geoCity : f.geoCountry || 'elsewhere';
    return `✓ ${rtt}. Server name points to ${f.city}; GeoIP said ${said}, which is too far.`;
  }
  const said = f.city && f.city !== 'Unknown' ? f.city : f.country;
  return `⚠ ${rtt} → within ~${Math.round(f.rttMs * 100)} km. GeoIP said ${said || 'elsewhere'}; location unverified.`;
}
