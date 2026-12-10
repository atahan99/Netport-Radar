# Route verification: design

Date: 2026-12-07. Status: accepted. Pin moving was superseded by
[0002-pin-placement.md](0002-pin-placement.md) (flag plus airport codes).
This note is the design as it was proposed. The pin check as built is
described in [ARCHITECTURE.md](../../ARCHITECTURE.md#pin-check-and-traceroute).

## Intent

GeoIP is often wrong for CDN, anycast and cloud addresses, and the map then
shows a confident `city` pin in the wrong place. The project's own rule is
"the display must not lie about where this goes" (`server/flow-tracker.ts`,
destination placement). This feature lets the radar catch and correct its own
wrong pins using signals tshark already sees, without sending traffic of its
own. Secondary: flag connections that look suspicious.

## Goals

1. Passive pin check (primary). Use the TCP handshake RTT as a physical
   upper bound on distance. If the GeoIP pin is farther than physics allows,
   the pin is impossible.
2. Pin correction. An impossible pin is moved to the farthest point that
   *is* possible, on the great circle from home toward the GeoIP pin. The
   original GeoIP location stays visible on the flight card.
3. On-demand traceroute. A button on the flight card runs `traceroute` to
   that flight's IP and shows the hops in the card.
4. Suspicious badge (secondary). Flag a flow that had no visible DNS
   lookup for its IP *and* no TLS SNI / HTTP Host (hard-coded IP).

## Non-goals

- Any background or automatic probing (ping, traceroute, latency sweeps).
- Inferring a *better* city than GeoIP gave (we only clamp distance).
- Verification on the tcpdump fallback backend (no RTT field there).
- Checking UDP/QUIC flows (no TCP handshake, so no RTT). They stay unchecked.

## Must not happen

- The app's own traceroute packets appearing on the map as flights.
- A correct pin being moved (false positive). Bias every threshold toward
  *not* flagging.
- Any user-controlled string reaching a shell. The traceroute target comes
  from the WebSocket, which is a trust boundary.

## Constraints

- No new dependencies. `traceroute` ships with macOS (`/usr/sbin/traceroute`)
  and needs no root; the privilege broker is unchanged.
- tshark backend only; the feature is silently off on tcpdump/none.
- Existing event types are reused: `opened` / `updated` (patch) on
  `FlightEvent`; the new client message is validated in `parseClientMessage`
  (`server/ws.ts`) like `switch_iface`.

## Approaches considered

| | A: Flag only | B: Flag + move pin (chosen) | C: Background active probes |
|---|---|---|---|
| Complexity | Low | Low to medium | Medium |
| Probe traffic | None | None | Constant |
| Map honesty | Wrong pin stays, marked | Pin moved to a possible spot | Most accurate |
| Risk | Users still see wrong spot | Moved spot is a bound, not truth | Probes pollute capture, rate limits |

Decision (2026-12-07): B. C was ruled out (no probe traffic). B over A
because the primary goal is that the pin itself is not wrong.

Consequence: this changes already-specified pin placement. The moved pin is
still an estimate; the card must say so.

Revisit if false positives show up in practice (raise the margin), or the
QUIC share grows enough that an RTT source for QUIC is worth it.

## Design

### Data flow

```
tshark ──(+3 fields)──▶ RawPacket{rttMs?, dnsAnswers?} ──▶ FlowTracker
                                                         │
     DNS answers ──▶ seenIps LRU (ip → true) ────────────┤
     first rttMs on a flow ──▶ geoCheck ──▶ 'updated' patch {dstLat,dstLng,geoCheck,...}
                                                         ▼
                                                 WS ──▶ client map + FlightCard
FlightCard [Traceroute] ──▶ WS {type:'traceroute', id} ──▶ server execFile ──▶ WS result
```

### Capture (`server/capture.ts`)

Append to `TSHARK_FIELDS`: `tcp.analysis.initial_rtt` (seconds, on packets
after the handshake), `dns.a` and `dns.aaaa` (answers; needs
`occurrence=a` handling for these fields, or a separate aggregator, decided
during implementation; note `-E occurrence=f` is set today). Parse into
`RawPacket.rttMs` and `RawPacket.dnsAnswers: string[]`. Field positions in the
parser shift, so update the parser and its tests together.

### The check (`server/flow-tracker.ts`)

- Keep a small `LRUCache<string, true>` of IPs seen in DNS answers (lru-cache
  is already a dependency), TTL about 30 min, matching the existing hostname
  cache.
- On the first `rttMs` for a flow with `geoConfidence` `city` or `country`:
  - `maxKm = rttMs * 100 + MARGIN_KM` (fibre carries about 200 km/ms one way,
    and RTT is a round trip; `MARGIN_KM` depends on how the home pin was found,
    see "Home-location trust").
  - `distKm` = haversine(home of this flight, GeoIP pin). If there is an
    existing haversine helper in `src/lib` / `server/net-utils.ts`, reuse it.
  - `distKm <= maxKm` gives `geoCheck: 'ok'`.
  - Otherwise `geoCheck: 'moved'`; the new `dstLat/dstLng` is the point at
    `maxKm - MARGIN_KM` (floor 0) along the great circle from home to the GeoIP
    pin. Keep the original in `geoLat/geoLng/geoCity`.
  - Emit one `updated` patch. Never re-check a flow after its first RTT.
- Flows with no RTT ever have no `geoCheck` (UI: "not checked").
- LAN and `geoConfidence: 'none'` flows are never checked.
- Suspicious: when a flow opens with a public IP, no `sni`/host, and the IP is
  not in the DNS-answer LRU, set `noDns: true`. Caveat in the card copy: DNS
  over HTTPS hides answers, so this means "no lookup seen", not "malicious".

### Types (`src/types.ts`)

`Flight` gains optional `rttMs`, `geoCheck: 'ok' | 'moved'`, `geoLat`,
`geoLng`, `geoCity`, `noDns`. All are optional so `init`, replay and fixtures
stay valid.

### Traceroute

- Client message `{ type: 'traceroute', id: string }`, by flight id rather
  than IP, so the server looks up the IP itself; validated in
  `parseClientMessage`.
- Server: `execFile('/usr/sbin/traceroute', ['-n', '-q', '1', '-w', '1', '-m',
  '30', ip])`, no shell, IP re-validated with `net.isIP`. One run at a time;
  a second request while running gets a "busy" reply. Hard timeout about 40 s.
- Reply: `{ type: 'traceroute_result', id, hops: {n, ip?, ms?}[], error? }`,
  sent only to the requesting socket (`sendTo`).
- Self-traffic: while a run is active, packets to the target with UDP dst port
  33434 to 33534 and inbound ICMP from hops must not create flights. The
  mechanism is open (for example, extend the existing `selfProbeIps` idea with
  a port range). Optional: geolocate hop IPs via the existing `lookupGeo` for
  the card.
- Windows/Linux: the binary path differs (`tracert`, `/usr/bin/traceroute`),
  so disable the button where the binary is missing.

### UI

- Map: a `geoCheck: 'moved'` pin is drawn dashed/ghosted so a corrected pin is
  visibly an estimate. Confirm the client retargets an arc when `dstLat/dstLng`
  arrive in an `updated` patch mid-flight; today arcs may be computed only on
  `opened`.
- FlightCard: a "Location check" row: `✓ RTT 38 ms, consistent` /
  `⚠ RTT 4 ms → within ~550 km. GeoIP said Tokyo; pin moved.` /
  `not checked (UDP/QUIC)`. `noDns` shows as a small "no DNS seen" badge.
  Traceroute button and a collapsible hop list.

## Home-location trust (2026-12-07)

The bound is measured from the flight's home pin, which may itself be a
GeoIP guess. `HomeAirport` gains `source: 'env' | 'lookup' | 'fallback'`
(set in `server/home.ts`; VPN homes are `'lookup'`).

- `env` (NETPORT_HOME_LAT/LNG): margin `MARGIN_KM` (about 150 km).
- `lookup` (ipapi.co / ipify + GeoIP): margin `MARGIN_KM + 500 km`.
- `fallback` (the `0,0` "Local" home): no check at all.

VPN flights stay correct: the RTT covers you to the VPN exit to the
destination, so the exit-to-destination distance is still bounded by it.

## Calls made after review

- Country-level pins are flagged, never moved. A centroid clamped along
  the great circle can land in a neighbouring country while the card still
  shows the original flag. Only `city` pins get `geoCheck: 'moved'`; an
  impossible `country` pin gets `geoCheck: 'impossible'` (dashed, not moved).
- `noDns` is decided once, at the first of: SNI/Host seen (never flagged) or
  5 s after open. Flows whose remote IP was first seen in the first 2 minutes
  after capture start are never flagged (DNS looked up before capture began).
- Tests are FlowTracker unit tests fed `RawPacket`s, not a replay
  fixture. `server/scripts/replay.ts` and the NDJSON log are unchanged, so
  exported sessions don't carry `geoCheck` (accepted for v1).
- Platforms: macOS and Linux (`traceroute -n -q 1 -w 1 -m 30` works on
  both; the server runs `/usr/sbin/traceroute` when it exists and looks in
  `PATH` otherwise). Windows hides the button.

## Left to implementation

Exact `MARGIN_KM`, the dashed-pin styling, where haversine lives, how
`dns.a` multi-values are read from tshark, the self-traffic filter mechanism,
and the hop-list layout. Tests: unit tests for the RTT bound and great-circle
clamp (pure function) and `parseClientMessage` for the new message; one
replay fixture with a known-wrong CDN pin.

## Known limits

- Local TCP-terminating proxies and accelerators (transparent proxies,
  satellite/cellular PEPs) answer the handshake locally (about 1 ms), which
  can flag a pin that was correct.
- A flow whose RTT arrives before the home location is resolved waits for a
  later round-trip time.
- UDP/QUIC flows are never checked.
