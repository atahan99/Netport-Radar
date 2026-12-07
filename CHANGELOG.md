# Changelog

Notable changes. Versions follow [semver](https://semver.org/); dates are UTC.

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
- Arctic: badges, the flight ID and the Log's in/out labels were 2.3–2.8:1 on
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
