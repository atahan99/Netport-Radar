# Pin placement for impossible pins — design

**Date:** 2026-12-07 · **Status:** Accepted · **Amends:** `2026-12-07-route-verification-design.md`

## Why

A live sudo run (home Antalya) showed the RTT check catches wrong pins
correctly, but moving a pin to the farthest possible point on the great circle
put Netflix (GeoIP Milpitas, RTT 55 ms) in Greenland. RTT gives a distance
bound, not a direction. Any rule that picks a new spot without more
information is a guess, and guessing is more than a packet map needs.

## Decision (user, 2026-12-07): flag, plus airport codes

- **Impossible pins stay where GeoIP put them**, drawn with the amber dashed outline, labelled
  "est.". The card says: `⚠ RTT 55 ms → within ~5500 km. GeoIP said
  Milpitas; location unverified.` Applies to city and country pins alike.
- **Airport codes are the one exception.** CDNs name servers after the
  nearest airport (`server-…fra60.r.cloudfront.net`, `waw02s08-…1e100.net`,
  `…-sof1.facebook.com`). If the reverse-DNS name or SNI has such a code and that
  airport fits the RTT bound, the pin moves there: `geoCheck: 'moved'`,
  city/country/flag become the airport's, GeoIP's are kept in
  `geoCity`/`geoCountry`. No dashed outline, no "est.": it is the server's
  real location. Card: `✓ RTT 19 ms. Server name points to Frankfurt; GeoIP
  said US, which is too far.`
- Never overrides a pin the RTT calls `ok`.

## Approaches considered

| | Approach | Outcome |
|---|---|---|
| Clamp to the RTT radius (shipped first) | farthest point toward GeoIP | Greenland, ocean; dropped |
| Snap to nearest hub city | ~40 hubs, pick one in range | always a guess; picks skewed to the range edge (Dublin for every US pin); dropped as overthinking |
| **Flag + airport codes (chosen)** | leave the pin, move only on a named airport | honest; exact where CDNs name POPs |

## Details

- Codes: `server/airports.ts`, ~55 IATA and CDN city codes. A token matches
  `^[a-z]{3}\d+([a-z]\d+)?$` after splitting the name on `.` and `-`.
- Reverse DNS is kept on the flow (`ptrName`) even when SNI already named the
  flight. A name that arrives after an `impossible` verdict re-runs the airport
  step once; a match emits one more patch.
