# Changelog

Notable changes. Versions follow [semver](https://semver.org/); dates are UTC.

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

See the [releases](../../releases) and tags `v0.1.0` to `v0.3.1` (2026-11-06).
