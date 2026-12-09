# Changelog

Notable changes. Versions follow [semver](https://semver.org/); dates are UTC.

## Unreleased

### Added
- A "regular interval" security flag. A flight is flagged when this machine
  has opened at least 5 connections to the same destination (server name or
  IP, plus port) with even spacing: every gap between 5 seconds and 1 hour and
  within 15% of the median gap. The flag shows the period, for example
  "regular interval (every 60 s)". Update checks, heartbeats, telemetry and
  mail sync also connect on a timer, so the flag is a prompt to look and
  nothing more. The new optional `beaconMs` field on a flight does not change
  the protocol version.

### Changed
- Six themes replace the eight: Midnight (default), Slate, Daylight, Terminal,
  Earth and Neon. A theme now sets the map, the panels, the board and the
  direction colours together. Before, a theme recoloured the map and set an
  accent, and the panels stayed black with an amber board.
- A stored theme name maps to its successor: Matrix and Amber CRT to Terminal,
  Cyberpunk to Neon, Blueprint to Slate, Arctic to Daylight, Satellite and
  Night to Earth.
- Midnight has slightly darker water, and its panels and board are tinted off
  pure black. Earth dims the satellite imagery in 2D and shows the city-lights
  globe in 3D. Daylight is the one light theme.
- Roads and rail keep the base map's own colours in every theme. Before, the
  recoloured themes drew them in the border colour.
- The theme list in the toolbar follows the theme, as the other panels do.
- CI's `docker` job also runs the image as root with the broker active and
  checks that a request becomes a flight, that `dumpcap` runs as root and that
  `tshark` and the server do not. The sudo path on Linux had no test before.
- The pcap socket no longer uses a nonce. The socket is in a root-owned `0700`
  directory that is created before the privilege drop, so only root can
  connect to it, and the nonce guarded nothing a non-root process could reach.
- GeoIP, reverse DNS and home-airport detection moved from
  `server/capture.ts` to `server/geo.ts`. No behaviour change.
- The handler for client control messages (`export`, `switch_iface`,
  `traceroute`) moved from `main()` to `server/control.ts` and has unit tests
  for its rate limits and replies. No behaviour change.

### Security
- Under sudo, a root process stayed attached to the unprivileged server after
  the privilege drop. The TypeScript runner (`tsx`) started an esbuild helper
  while the server was still root, and the dropped server kept the pipe that
  controls it. That helper can write files, so a compromised server process
  may have been able to write as root. No exploit was attempted. The server
  now runs on Node's built-in type stripping: `tsx` and its helper are gone
  from the run path, and CI fails if any root process other than the broker
  and `dumpcap` exists after the drop. Node 22.18 or newer is required.

### Fixed
- The 3D globe drew land in the theme's water colour and oceans in its land
  colour. It now matches the 2D map.

## 0.7.0 (2026-12-09)

### Added
- pcap replay: `NETPORT_PCAP=file` plays a capture file through the real
  tshark, parser and flow tracker with no capture permission. The tracker runs
  on the packet timestamps, so a file always gives the same flights. A small
  committed capture backs an end-to-end test, and `npm run bench` times the
  tracker (about 1.9 million packets a second on an Apple M4 Max).
- Capture health: the server sends a `stats` message every 2 s, and the
  expanded session stats show it as a Capture block (packets per second, time
  since the last packet, flow table size). A stalled capture, a full flow
  table and capture restarts are marked as warnings. Kernel drop counts are
  not included, because the capture pipeline does not expose them.
- `init` carries a protocol version. A page built for another version (or
  talking to an older server) shows a standing warning to rebuild and reload.
  The Warnings tab now lists every standing warning and counts them.
- A notice when the default route moves to another interface while capture
  stays on the auto-selected one. The server does not switch by itself.

### Changed
- The board keeps one size on Departures, Arrivals and Log, whatever the row
  count, and the log uses the same text size as the other two tabs.
- The root-binary warning is a glowing warning icon at the end of the toolbar,
  in place of a banner over the map. It opens the info card on a Warnings tab.
- The Docker image is built on Node 26.

### Fixed
- The 3D globe's setup step could be skipped when the library reported ready
  before React attached its handle. The globe then turned at the library's
  default speed, about ten times too fast, and did not pause while dragged.
- The Warnings tab was unreadable in the Arctic theme (pale amber on white).
- Under sudo with Wireshark 4.0 (Debian 12), nothing was captured: the root
  broker passed `dumpcap` an option that version does not have. It now uses
  `-P`, which old and new versions accept.

## 0.6.0 (2026-12-09)

### Added
- Security flags outside the flight card. A flight with no DNS seen, an
  impossible pin or an unverified pin shows as a `SECURITY CHECK` row on the
  board, gets an amber ring on its map chip, and is counted in a Flags block
  at the top of session stats. Clicking a flag count selects the newest
  matching flight.
- The legend lists the keyboard shortcuts, and `?` opens it.
- Design records in `docs/design/` and three decision records in `docs/adr/`.
- CI runs `npm run check` on Node 22 (the oldest supported version) and on
  macOS, builds the bundle, and adds a coverage table to the job summary.
- A Docker image for Linux hosts, `ghcr.io/atahan99/netport-radar`. No process
  in it is root: it runs as uid 1000, `dumpcap` has `cap_net_raw,cap_net_admin`
  as file capabilities, and it is started with `--network host --cap-drop ALL
  --cap-add NET_RAW --cap-add NET_ADMIN`. It exits with a clear message when
  the capabilities are missing. No process names in the container.
- A `docker` CI job builds the image, runs it on the runner with the
  documented flags and checks that a request from the runner shows up as a
  flight.
- A release workflow publishes the image for `linux/amd64` and `linux/arm64`
  on a version tag, with a build provenance attestation. Dependabot watches
  the base image.

### Security
- Under sudo, the root broker no longer looks binaries up in the invoking
  user's `PATH`. The server resolves `dumpcap` or `tcpdump` once before the
  privilege drop; the broker checks the path is absolute and names the right
  binary, fixes its own `PATH` to the system directories, runs that same path
  on every restart, and calls `/usr/sbin/lsof`.
- The broker warns, in `[security]` log lines and a standing notice in the
  browser, when the capturer or a directory above it is not root-owned or is
  group/world writable (the usual Homebrew setup on Apple Silicon). Capture
  continues.
- The root broker no longer loads `geoip-lite`, `maxmind` or `lru-cache`: its
  imports are Node built-ins and project files, and a test keeps it that way.
- Reverse DNS is a display label only. A PTR name no longer merges a flow into
  a host flight or marks it DoH, and SNI replaces a PTR name that arrived
  first.
- DNS answers count for "No DNS seen" only from inbound, non-loopback,
  non-multicast packets from port 53, so mDNS and LLMNR answers can't vouch for
  an address.
- In token mode, a malformed WebSocket upgrade target no longer throws before
  authentication.
- The static server forbids framing (`X-Frame-Options: DENY`,
  `frame-ancestors 'none'`).
- A client that keeps requesting exports while past the 8 MB buffer limit is
  disconnected.
- GitHub Actions are pinned to commit SHAs, and the CI token is read-only.

### Fixed
- Arctic: sparklines and the radar follow the theme colours, the 3D globe sits
  on a pale sky without stars, and home and VPN labels are readable.
- Toolbar buttons have a visible focus ring and 3:1 borders, and are 36 px
  below 1024 px. Filters and Legend have icons that match what they open.
- Map credits no longer take the first two tab stops. Small labels are at
  least 10 px, and log lines wrap at word boundaries.
- The root-binary warning shows once as a dismissible notice instead of a
  toast on every reconnect.
- After a reload, flights in hold or descent started at the home airport
  instead of where they were on their arcs.
- A hidden browser tab kept every landed flight; they are now pruned on a
  timer.
- The client pushed to its store while nothing had changed, which re-rendered
  the views when idle.
- The flight card's progress bar updates on its own 4 Hz tick while a flight
  moves.
- Holding a shortcut key flipped its toggle at the key-repeat rate; `[` and `]`
  still repeat. Shortcuts are ignored inside an open select or a modal dialog.
- Session stats recompute once per second.
- 3D globe: a plane's mesh is rebuilt when its aircraft type changes.
- Server messages are checked for `packetsTotal`, `startedAt`, latitude and
  longitude ranges and the interface list; an unknown theme on the globe falls
  back to the default.
- "Dismiss" on the reconnecting overlay stays dismissed until the next
  connect.
- 2D map: overlays are rebuilt after a map style reload.
- A failed capturer spawn now goes through the restart path.

### Changed
- The board is styled as an airport departures display: amber on black in the
  dark themes, columns for time, flight, destination, gate (the port) and
  status, with the process and country on a second line. CRUISE is quiet;
  HOLD, DESCENT and flags carry the colour. Headers use Barlow Condensed,
  served from `public/fonts/`.
- Session stats are collapsed to one line by default.
- On phones the flight card takes the board's place instead of covering the
  map.
- `.npmrc` with `legacy-peer-deps` is gone; `npm ci` resolves peers strictly.
- Test-only globe helpers and `Theme.globeTint` were removed.
- `tsx` moved from `devDependencies` to `dependencies`: `npm run serve` needs
  it at runtime, and the image installs with `npm ci --omit=dev`.
- The server no longer prints the shell's "not found" line when no browser
  opener is installed (headless Linux, containers).

## 0.5.1 (2026-12-08)

### Fixed
- Parallel connections to the same host stay on one named flight. Packets from
  a joined connection that carry no host name still count toward it (the
  newest 64 connections per flight), and only the flight's own connection
  closing lands it. A reused local port that names a different host starts its
  own flight.
- A flight that opened before any bytes arrived stayed in taxi; it now moves to
  cruise when data starts.
- Ping, DoT and plain DNS to a known DoH resolver were labelled DoH. Only port
  443 is relabelled now.
- The pin check was skipped for flows seen before the home location loaded. It
  now waits for a later round-trip time.
- "No DNS seen" forgot DNS answers after 30 minutes, so a new connection to
  an address resolved earlier than that got the badge. Answers are now kept
  for 24 hours (up to 5,000 addresses).
- tcpdump backend: ESP, GRE and fragment lines lost the last octet of the IP,
  and DNS lines had no length.
- Traffic that isn't TCP, UDP or ICMP is labelled `IP` instead of showing up as
  a TCP flow.
- Home detection ignores IPv6 sources and country-only GeoIP results, which
  sat on a country's center and showed up as a fake VPN home.
- After two quick capture deaths the server used to give up. It now retries
  every 30 s, so capture comes back when the interface does, and the red
  banner clears once new flights arrive.
- 2D map: trails that cross the date line are drawn the short way round.
- After a reconnect, flights that finished while the browser was away were
  missing from the session totals, and an old traceroute result could show on
  a new flight with the same id. Flights are matched by id and start time, since
  a restarted server reuses ids.
- 3D globe: removing a plane freed the meshes and materials other planes
  shared. Leaving the globe still frees them, so 2D/3D toggling doesn't keep
  old renderers alive.
- The upload and download rates missed flows that opened and closed within one
  update.
- The flight card says which protocol has no handshake to time instead of
  always saying "UDP/QUIC".
- An orbiting plane near a pole could push its latitude past 90° and make the
  2D map throw.
- Home-airport entries without a label or VPN flag are dropped before they are
  drawn.

### Security
- At most 16 WebSocket clients at a time.
- A busy connection gets `export_busy` before the export is built (up to
  ~80 MB).
- Traceroute requests are throttled per connection (one per 2 s), so one
  client can't starve the others. Exports and interface switches share one
  2 s throttle across all clients, so opening more connections doesn't buy
  more ~80 MB export builds; a no-op or invalid switch doesn't count.
- The privilege drop exits if `setgroups` fails, and the brokered server exits
  if it still has supplementary groups after the drop.
- The root broker only switches to an interface that exists on the machine.
  dumpcap reads any other name as a file or pipe path.
- Host names from SNI, HTTP and DNS are cut at 253 characters.

### Changed
- tshark runs with `-M 500000`, which resets its dissector state every 500,000
  packets so a long session doesn't keep growing in memory.

## 0.5.0 (2026-12-07)

### Added
- Passive pin check (tshark backend). The TCP handshake round-trip time caps
  how far away a server can be (about 100 km per ms). A GeoIP pin farther than
  that stays where it is, with a dashed amber outline and an "est." label, and
  the flight card says the location is unverified.
- Airport codes in server names. CDNs name servers after the nearest airport
  (`fra60.cloudfront.net`, `sof2.fbcdn.net`). If the reverse-DNS name or SNI
  carries a code that fits the round-trip time, the pin moves to that airport.
- "No DNS seen" badge for outbound connections to an IP that never appeared in
  a DNS answer and had no TLS/HTTP host name.
- On-demand traceroute from the flight card (macOS and Linux). The server looks
  the IP up by flight id and runs `traceroute` without a shell, one at a time.
  Its probe packets never show up as flights.

## 0.4.0 (2026-12-05)

### Added
- Wireshark 5 support: on macOS, capture runs with `--process-info`, so each
  packet carries its process and short-lived connections get attributed. `lsof`
  stays the fallback.
- The startup log shows the tshark version and whether process info is on.
- A test that runs the installed tshark with the production field list. CI
  installs tshark for it.
- Grouped view (one arc per destination country), session stats panel, Log tab
  and the Night theme (#23 to #26).
- `SECURITY.md`, this changelog, and `engines.node` (>= 22).

### Fixed
- TCP FIN/RST were never detected on the tshark backend, because tshark prints
  booleans as `True`/`False`. Flights now land when the connection closes
  instead of waiting for the idle timeout.
- `ws` bumped past GHSA-37g9-w4hg-h9qr (memory exhaustion via ping flood).
- DoT over TLS on port 853 was always labelled DoH.
- Callsign generation lost precision after ~3.4M flows and kept every id in a
  set that never shrank.
- A hung `lsof` could stop process attribution for good; it now times out.
- Phones and tablets: the top bar no longer hides controls off-screen or covers
  the radar.
- Accessibility: the radar honours reduced motion, focus rings are visible on
  the sheet close button and boards, and the reconnect overlay takes focus.
- Reconnecting to the same host (e.g. repeated `curl`) showed a bare IP and
  undercounted bytes; each connection now gets its own named flight.
- A client that fell behind and missed updates kept stale flights forever; it
  now gets a fresh snapshot once it catches up.
- Exporting a long session disconnected the browser and produced no file.
- The home-location lookup hid traffic to unrelated sites sharing ipapi.co's
  Cloudflare IPs for the whole session; the filter now lasts ~10 s.
- A full flow table hid new connections for up to 2 minutes; the most idle
  flow is now evicted (with a per-tick budget).
- 2D map: planes were drawn up to 140 px below their position (markers were
  stacking in page flow), and callsign chips covered the home/VPN labels.
- Board rows no longer move under the pointer while you hover or use the keyboard.
- Brokered (sudo) capture on Wireshark 5 died within seconds once process info
  was on: `tshark -i -` stopped at the first pause in the stream. The decoder now
  reads the pipe with `tshark -r /dev/stdin`.
- Switching interface could leave planes from the old capture that never landed.
- The browser kept every landed flight for 60 s; a port scan could pile up
  thousands. It now keeps at most the newest 500.
- Arctic: badges, the flight ID and the Log's in/out labels were 2.3:1 to 2.8:1 on
  white; they now use darker shades (5:1 or better).
- Small grey labels on dark themes reach 4.5:1, the upload/download rates no
  longer wrap and resize the toolbar, and phone board rows show the host
  instead of the process name.
- Protocol detection matched substrings of tshark's protocol list (`srtcp` was
  labelled SRT) and missed IKEv2 on Wireshark 5, which renamed `isakmp` to `ike`.
- A UDP flow closed after 2 minutes of silence was ignored for 30 s if it
  resumed on the same ports; it now reopens.
- Session stats dropped landed flights when the browser reconnected or the
  interface changed.
- Legend and About close when keyboard focus leaves them; toast, filter-chip
  and search-clear buttons are at least 24 px; the radar panel follows the
  Arctic theme; the 2D/3D button says which view is showing.

### Security
- Under sudo, the `tshark --version` probe ran as root; it now runs as the
  invoking user, so tshark never runs as root.
- The brokered capture socket now lives in a root-owned 0700 directory under a
  sticky `/tmp`, so the unprivileged server can't redirect root's connection.
  The broker validates the path and removes the directory itself.
- The broker drops other login users' rows from its `lsof` table.
- At most one log export is in flight, with a 60 s deadline.

### Changed
- The stub capture backend `pcap` is now called `none`; the unreachable
  "port in use" overlay was removed (the server prints that fix and exits).
- CI runs on Node 24.
- The WebSocket port is defined once and shared by server and client.

## 0.3.1 and earlier

See the [tags](https://github.com/atahan99/Netport-Radar/tags) `v0.1.0` to `v0.3.1` (2026-11-06).
