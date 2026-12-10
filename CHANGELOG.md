# Changelog

Notable changes. Versions follow [semver](https://semver.org/); dates are UTC.

## 1.0.0 (2026-12-10)

First release. Netport-Radar is a read-only network monitor for macOS and
Linux that draws each connection on the machine as a flight from your
computer to the remote server.

### Capture and privilege model

- Capture with `tshark`, or `tcpdump` as a fallback, as your own user once
  your account has capture access. Nothing runs as root.
- Under `sudo`, a root broker runs only `dumpcap` and `lsof`. The server drops
  to your user before it parses a packet and exits if the drop fails.
- Process names per connection: per packet with Wireshark 5 on macOS, from
  `lsof` polling elsewhere.
- Replay of a pcap or pcapng file (`NETPORT_PCAP`) through the same pipeline
  as a live capture.
- Both servers listen on `127.0.0.1`. The WebSocket accepts only localhost
  browser origins, or a per-boot token when `NETPORT_BIND` opens it to the LAN.

### What you see

- A 2D map and a 3D globe in six themes: Midnight, Slate, Daylight, Terminal,
  Earth and Neon.
- Departures and Arrivals boards, a Log tab, and a flight card with host,
  process, bytes and on-demand traceroute.
- A grouped view with one arc per destination country, filters and search.
- Session stats with totals, the companies receiving your traffic, and a
  Capture block with capture health.
- Keyboard shortcuts, screen-reader support and `prefers-reduced-motion`.
- Session log export, diagnostics export and replay of an exported session.

### Security signals

- Pin check: the TCP handshake time limits how far a server can be. A GeoIP
  pin beyond that limit is drawn dashed as an estimate, or moved when the
  server's name carries an airport code that fits.
- "No DNS seen" for a connection to an IP that no DNS answer mentioned.
- "Regular interval" for a destination this machine connects to on a steady
  timer, with the period.
- A warning when root runs a capture binary that a non-root account could
  replace, and a notice when the default route moves off the captured
  interface.

### Packaging and CI

- A Docker image for Linux hosts (`ghcr.io/atahan99/netport-radar`), amd64
  and arm64, with no root process and a build provenance attestation.
- CI runs type checks, ESLint and the unit tests on Linux and macOS, a
  Playwright smoke test, a runtime-dependency audit and CodeQL. A Docker job
  captures real traffic in the image, with and without the root broker.
