import { describe, it, expect, vi, afterEach } from 'vitest';
import { resolvePrimaryHome } from '../server/home';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('resolvePrimaryHome source', () => {
  it('env override -> env', async () => {
    vi.stubEnv('NETPORT_HOME_LAT', '41.01');
    vi.stubEnv('NETPORT_HOME_LNG', '28.97');
    expect((await resolvePrimaryHome()).source).toBe('env');
  });

  it('ipapi success -> lookup', async () => {
    vi.stubEnv('NETPORT_HOME_LAT', '');
    vi.stubEnv('NETPORT_HOME_LNG', '');
    vi.stubGlobal('fetch', vi.fn(async () => ({
      json: async () => ({ latitude: 1, longitude: 2, city: 'X', country_code: 'YY', ip: '1.2.3.4' }),
    })));
    expect((await resolvePrimaryHome()).source).toBe('lookup');
  });

  it('all fetches fail -> fallback', async () => {
    vi.stubEnv('NETPORT_HOME_LAT', '');
    vi.stubEnv('NETPORT_HOME_LNG', '');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await resolvePrimaryHome()).toMatchObject({ lat: 0, lng: 0, source: 'fallback' });
  });
});
