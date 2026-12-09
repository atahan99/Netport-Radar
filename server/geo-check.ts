import { greatCircleKm } from '../src/lib/interpolate.ts';
import type { HomeSource } from '../src/types.ts';
import { airportsInNames, type Airport } from './airports.ts';

export type { HomeSource };
export type GeoCheck = 'ok' | 'moved' | 'impossible';
export interface PinCheck { geoCheck: GeoCheck; lat: number; lng: number; airport?: Airport }

export const KM_PER_RTT_MS = 100;
export const MARGIN_KM = 150;
// A looked-up home is only city-accurate, so allow extra slack.
export const LOOKUP_EXTRA_KM = 500;

// The RTT says how far the server can be, not where it is, so an impossible
// pin is only moved when its host name names an airport that fits the bound.
export function checkPin(
  home: { lat: number; lng: number; source: HomeSource },
  pin: { lat: number; lng: number; confidence: 'city' | 'country' | 'none' },
  rttMs: number,
  ...hostNames: (string | undefined)[]
): PinCheck | null {
  if (pin.confidence === 'none' || home.source === 'fallback') return null;
  if (!Number.isFinite(rttMs) || rttMs <= 0) return null;

  const maxKm = rttMs * KM_PER_RTT_MS + MARGIN_KM + (home.source === 'lookup' ? LOOKUP_EXTRA_KM : 0);
  const fits = (lat: number, lng: number) => greatCircleKm(home.lat, home.lng, lat, lng) <= maxKm;
  if (fits(pin.lat, pin.lng)) return { geoCheck: 'ok', lat: pin.lat, lng: pin.lng };
  const airport = airportsInNames(...hostNames).find((a) => fits(a.lat, a.lng));
  if (airport) return { geoCheck: 'moved', lat: airport.lat, lng: airport.lng, airport };
  return { geoCheck: 'impossible', lat: pin.lat, lng: pin.lng };
}
