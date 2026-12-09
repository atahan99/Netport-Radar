import { describe, it, expect } from 'vitest';
import { flightFlags, flagReasons, isFlagged } from '../src/lib/flags';
import { makeFlight } from './helpers';

describe('flightFlags', () => {
  it('a checked, resolved flight has no flags', () => {
    const f = makeFlight({ geoCheck: 'ok', rttMs: 20 });
    expect(flightFlags(f)).toEqual({ noDns: false, pinImpossible: false, pinUnverified: false });
    expect(isFlagged(f)).toBe(false);
    expect(isFlagged(makeFlight({ geoCheck: 'moved' }))).toBe(false);
    expect(isFlagged(makeFlight())).toBe(false); // unchecked is not a flag
  });

  it('noDns', () => {
    const f = makeFlight({ noDns: true });
    expect(flightFlags(f).noDns).toBe(true);
    expect(flagReasons(f)).toEqual(['no DNS seen']);
    expect(isFlagged(f)).toBe(true);
  });

  it('an impossible city pin is impossible; an impossible centroid guess is only unverified', () => {
    expect(flightFlags(makeFlight({ geoCheck: 'impossible', geoConfidence: 'city' }))).toMatchObject({ pinImpossible: true, pinUnverified: false });
    expect(flightFlags(makeFlight({ geoCheck: 'impossible', geoConfidence: 'country' }))).toMatchObject({ pinImpossible: false, pinUnverified: true });
  });

  it('lists every reason', () => {
    expect(flagReasons(makeFlight({ noDns: true, geoCheck: 'impossible' }))).toEqual(['no DNS seen', 'impossible pin']);
  });
});
