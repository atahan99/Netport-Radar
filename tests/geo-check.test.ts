import { describe, expect, it } from 'vitest';
import { checkPin } from '../server/geo-check';
import { airportsInNames } from '../server/airports';

const home = (source: 'env' | 'lookup' | 'fallback' = 'env') => ({ lat: 41, lng: 29, source });
const tokyo = { lat: 35.7, lng: 139.7, confidence: 'city' as const };

describe('checkPin', () => {
  it('ok when the pin is within the RTT bound', () => {
    expect(checkPin(home(), { lat: 50.1, lng: 8.7, confidence: 'city' }, 45)).toEqual({
      geoCheck: 'ok', lat: 50.1, lng: 8.7,
    });
  });

  it('flags an impossible pin and leaves it where GeoIP put it', () => {
    expect(checkPin(home(), tokyo, 4)).toEqual({ geoCheck: 'impossible', lat: 35.7, lng: 139.7 });
    expect(checkPin(home(), { ...tokyo, confidence: 'country' }, 4)!.geoCheck).toBe('impossible');
  });

  it('gives a lookup home extra margin', () => {
    const vienna = { lat: 48.2, lng: 16.4, confidence: 'city' as const };
    expect(checkPin(home('lookup'), vienna, 7)!.geoCheck).toBe('ok');
    expect(checkPin(home('env'), vienna, 7)!.geoCheck).toBe('impossible');
  });

  it('moves an impossible pin to an airport named in the host name', () => {
    const us = { lat: 37.75, lng: -97.82, confidence: 'country' as const };
    const r = checkPin(home('lookup'), us, 38.6, 'server-18-154-211-198.fra60.r.cloudfront.net')!;
    expect(r).toMatchObject({ geoCheck: 'moved', lat: 50.11, lng: 8.68, airport: { code: 'fra', city: 'Frankfurt', country: 'DE' } });
  });

  it('ignores an airport the RTT rules out, and never overrides an ok pin', () => {
    expect(checkPin(home(), tokyo, 4, 'sjc05s01-in-f1.1e100.net')!.geoCheck).toBe('impossible');
    const frankfurt = { lat: 50.1, lng: 8.7, confidence: 'city' as const };
    expect(checkPin(home(), frankfurt, 45, 'waw02s08-in-f197.1e100.net')).toEqual({ geoCheck: 'ok', lat: 50.1, lng: 8.7 });
  });

  it('returns null when there is nothing to check', () => {
    expect(checkPin(home(), { ...tokyo, confidence: 'none' }, 4)).toBeNull();
    expect(checkPin(home('fallback'), tokyo, 4)).toBeNull();
    for (const rtt of [0, -1, NaN, Infinity]) expect(checkPin(home(), tokyo, rtt)).toBeNull();
  });
});

describe('airportsInNames', () => {
  it('reads airport codes the way CDNs write them', () => {
    const codes = (n: string) => airportsInNames(n).map((a) => a.code);
    expect(codes('waw02s08-in-f197.1e100.net')).toEqual(['waw']);
    expect(codes('whatsapp-chatd-edge-shv-01-sof1.facebook.com')).toEqual(['sof']);
    expect(codes('FRA16S18-IN-F10.1E100.NET')).toEqual(['fra']);
  });

  it('ignores words, plain codes and unknown codes', () => {
    for (const n of ['www.google.com', 'prod.ftl4.netflix.com', 'ec2-3-92-129-183.compute-1.amazonaws.com', 'fra.example.com', 'abc12.example.com', ''])
      expect(airportsInNames(n)).toEqual([]);
    expect(airportsInNames(undefined)).toEqual([]);
  });
});
