// server/geo.ts
// Where an IP is and what it is called: GeoIP lookup, reverse-DNS cache, and
// the home-airport clustering of observed source IPs.

import * as dns from 'dns/promises';
import geoip from 'geoip-lite';
import { open as openMmdb, type Reader, type CityResponse, type AsnResponse } from 'maxmind';
import { LRUCache } from 'lru-cache';
import type { HomeAirport } from '../src/types.ts';
import { greatCircleKm } from '../src/lib/interpolate.ts';

// ── GeoIP + reverse DNS ────────────────────────────────────────────────────
const dnsCache = new LRUCache<string, string>({ max: 2000, ttl: 1000 * 60 * 30 });

export async function resolveHostname(ip: string): Promise<string> {
  const cached = dnsCache.get(ip);
  if (cached) return cached;
  try {
    const names = await dns.reverse(ip);
    const result = names[0] ?? ip;
    dnsCache.set(ip, result);
    return result;
  } catch {
    dnsCache.set(ip, ip);
    return ip;
  }
}

export type GeoConfidence = 'city' | 'country';

export interface GeoInfo {
  lat: number;
  lng: number;
  country: string;
  city: string;
  org: string;
  asn?: string;
  confidence: GeoConfidence;
}

// Optional, off by default: point NETPORT_MMDB_CITY / NETPORT_MMDB_ASN at
// MaxMind GeoLite2 .mmdb files (free account, downloaded by the user — we bundle
// nothing) for city-accurate destinations + real org/ASN. Without them we use
// the bundled geoip-lite (country-accurate, no ASN). Lazy-loaded once.
let cityReader: Reader<CityResponse> | null = null;
let asnReader: Reader<AsnResponse> | null = null;
// Async-load the optional readers at module init — done long before the 2s DNS
// hold lets any flight need geo, so geoLookup stays synchronous.
void (async () => {
  const { NETPORT_MMDB_CITY, NETPORT_MMDB_ASN } = process.env;
  if (NETPORT_MMDB_CITY) {
    try {
      cityReader = await openMmdb<CityResponse>(NETPORT_MMDB_CITY);
      console.log(`[geo] using MaxMind city DB: ${NETPORT_MMDB_CITY}`);
    } catch (e) {
      console.warn('[geo] could not open NETPORT_MMDB_CITY — falling back to geoip-lite:', e);
    }
  }
  if (NETPORT_MMDB_ASN) {
    try {
      asnReader = await openMmdb<AsnResponse>(NETPORT_MMDB_ASN);
    } catch (e) {
      console.warn('[geo] could not open NETPORT_MMDB_ASN:', e);
    }
  }
})();

export function geoLookup(ip: string): GeoInfo | null {
  if (cityReader) {
    const c = cityReader.get(ip);
    if (c?.location) {
      const asn = asnReader?.get(ip);
      const city = c.city?.names?.en ?? '';
      return {
        lat: c.location.latitude ?? 0,
        lng: c.location.longitude ?? 0,
        country: c.country?.iso_code ?? c.registered_country?.iso_code ?? 'XX',
        city,
        org: asn?.autonomous_system_organization ?? 'Unknown',
        asn: asn?.autonomous_system_number ? `AS${asn.autonomous_system_number}` : undefined,
        confidence: city ? 'city' : 'country',
      };
    }
    // mmdb miss → fall through to geoip-lite below
  }
  const geo = geoip.lookup(ip);
  if (!geo) return null;
  const city = geo.city ?? '';
  return {
    lat: geo.ll?.[0] ?? 0,
    lng: geo.ll?.[1] ?? 0,
    country: geo.country ?? 'XX',
    city,
    org: 'Unknown',
    confidence: city ? 'city' : 'country',
  };
}

// ── Home airport detection (cluster source IPs) ────────────────────────────
export function detectHomeAirports(
  sourceIps: string[],
  lookup: (ip: string) => GeoInfo | null = geoLookup,
): HomeAirport[] {
  // IPv6 and country-only hits land on a country centroid, often far from home → fake VPN home.
  const valid = sourceIps
    .map((ip) => {
      const geo = ip.includes(':') ? null : lookup(ip);
      return geo?.confidence === 'city' ? { ip, ...geo } : null;
    })
    .filter((x): x is { ip: string } & GeoInfo => x !== null);
  if (valid.length === 0) return [];

  const clusters: (typeof valid)[] = [];
  for (const point of valid) {
    const hit = clusters.find(
      (c) => greatCircleKm(point.lat, point.lng, c[0].lat, c[0].lng) < 100,
    );
    if (hit) hit.push(point);
    else clusters.push([point]);
  }
  // Biggest cluster (most distinct source IPs) = primary; others = VPN exits.
  clusters.sort((a, b) => b.length - a.length);

  return clusters.slice(0, 3).map((cluster, i) => {
    const rep = cluster[0];
    const place = rep.city ? `${rep.city}, ${rep.country}` : rep.country;
    return {
      id: i === 0 ? 'primary' : `vpn-${i}`,
      label: i === 0 ? place : `${place} (VPN)`,
      lat: rep.lat,
      lng: rep.lng,
      ip: rep.ip,
      isVpn: i > 0,
      source: 'lookup',
    };
  });
}
