// CDNs name servers after the nearest airport (fra60.cloudfront.net, waw02s08.1e100.net,
// sof1.facebook.com). Codes for major internet hubs, plus the city codes some CDNs use.
export interface Airport { code: string; city: string; country: string; lat: number; lng: number }

const ROWS: [string, string, string, number, number][] = [
  ['fra', 'Frankfurt', 'DE', 50.11, 8.68], ['muc', 'Munich', 'DE', 48.14, 11.58], ['ham', 'Hamburg', 'DE', 53.55, 9.99],
  ['ams', 'Amsterdam', 'NL', 52.37, 4.9], ['lhr', 'London', 'GB', 51.51, -0.13], ['lon', 'London', 'GB', 51.51, -0.13],
  ['cdg', 'Paris', 'FR', 48.86, 2.35], ['par', 'Paris', 'FR', 48.86, 2.35], ['mrs', 'Marseille', 'FR', 43.3, 5.37],
  ['ist', 'Istanbul', 'TR', 41.01, 28.98], ['sof', 'Sofia', 'BG', 42.7, 23.32], ['otp', 'Bucharest', 'RO', 44.43, 26.1],
  ['waw', 'Warsaw', 'PL', 52.23, 21.01], ['vie', 'Vienna', 'AT', 48.21, 16.37], ['prg', 'Prague', 'CZ', 50.08, 14.44],
  ['bud', 'Budapest', 'HU', 47.5, 19.04], ['mxp', 'Milan', 'IT', 45.46, 9.19], ['mil', 'Milan', 'IT', 45.46, 9.19],
  ['fco', 'Rome', 'IT', 41.9, 12.5], ['mad', 'Madrid', 'ES', 40.42, -3.7], ['lis', 'Lisbon', 'PT', 38.72, -9.14],
  ['zrh', 'Zurich', 'CH', 47.37, 8.54], ['bru', 'Brussels', 'BE', 50.85, 4.35], ['dub', 'Dublin', 'IE', 53.35, -6.26],
  ['cph', 'Copenhagen', 'DK', 55.68, 12.57], ['arn', 'Stockholm', 'SE', 59.33, 18.07], ['osl', 'Oslo', 'NO', 59.91, 10.75],
  ['hel', 'Helsinki', 'FI', 60.17, 24.94], ['ath', 'Athens', 'GR', 37.98, 23.73], ['tlv', 'Tel Aviv', 'IL', 32.09, 34.78],
  ['dxb', 'Dubai', 'AE', 25.2, 55.27], ['bom', 'Mumbai', 'IN', 19.08, 72.88], ['del', 'Delhi', 'IN', 28.61, 77.21],
  ['sin', 'Singapore', 'SG', 1.35, 103.82], ['hkg', 'Hong Kong', 'HK', 22.32, 114.17], ['nrt', 'Tokyo', 'JP', 35.68, 139.69],
  ['tyo', 'Tokyo', 'JP', 35.68, 139.69], ['icn', 'Seoul', 'KR', 37.57, 126.98], ['syd', 'Sydney', 'AU', -33.87, 151.21],
  ['jnb', 'Johannesburg', 'ZA', -26.2, 28.05], ['gru', 'São Paulo', 'BR', -23.55, -46.63],
  ['iad', 'Ashburn', 'US', 39.04, -77.49], ['jfk', 'New York', 'US', 40.71, -74.01], ['lga', 'New York', 'US', 40.71, -74.01],
  ['ewr', 'Newark', 'US', 40.74, -74.17], ['nyc', 'New York', 'US', 40.71, -74.01], ['ord', 'Chicago', 'US', 41.88, -87.63],
  ['dfw', 'Dallas', 'US', 32.78, -96.8], ['atl', 'Atlanta', 'US', 33.75, -84.39], ['mia', 'Miami', 'US', 25.76, -80.19],
  ['lax', 'Los Angeles', 'US', 34.05, -118.24], ['sjc', 'San Jose', 'US', 37.34, -121.89], ['sea', 'Seattle', 'US', 47.61, -122.33],
  ['den', 'Denver', 'US', 39.74, -104.99], ['yyz', 'Toronto', 'CA', 43.65, -79.38],
];
export const AIRPORTS = new Map<string, Airport>(ROWS.map(([code, city, country, lat, lng]) => [code, { code, city, country, lat, lng }]));

// A three-letter code followed by digits, optionally another letter+digits: fra60, sof1, waw02s08.
const TOKEN = /^([a-z]{3})\d+(?:[a-z]\d+)?$/;

/** Airport codes found in host names, in order of appearance. */
export function airportsInNames(...names: (string | undefined)[]): Airport[] {
  const out: Airport[] = [];
  for (const name of names) {
    for (const token of (name ?? '').toLowerCase().split(/[.-]/)) {
      const ap = AIRPORTS.get(TOKEN.exec(token)?.[1] ?? '');
      if (ap) out.push(ap);
    }
  }
  return out;
}
