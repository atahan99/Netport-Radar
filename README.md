# Netport-Radar

[![CI](https://github.com/atahan99/Netport-Radar/actions/workflows/ci.yml/badge.svg)](https://github.com/atahan99/Netport-Radar/actions/workflows/ci.yml)
[![CodeQL](https://github.com/atahan99/Netport-Radar/actions/workflows/codeql.yml/badge.svg)](https://github.com/atahan99/Netport-Radar/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node >=22.18](https://img.shields.io/badge/node-%3E%3D22.18-339933.svg)](package.json)

Netport-Radar is a local network monitor that draws every TCP, UDP and ICMP
flow on your machine as a flight from your computer to the remote server, on a
2D map or a 3D globe, labelled with the process that opened it. Wireshark shows
you packets, Little Snitch decides which connections may happen, and Sniffnet
counts traffic. This tool answers where the traffic goes and which program sent
it, and it uses the TCP handshake time to check whether the GeoIP location is
physically possible. It is read-only and never blocks or alters your traffic.
The only packets it sends itself are listed under
[What leaves the machine](#what-leaves-the-machine).

![Demo mode with simulated traffic: the departures board and live flights on the 2D map, a flagged flight selected with its security check, then the 3D globe with city lights](docs/demo.gif)

*Demo mode (`npm run dev:demo`), simulated traffic.*

## Quick start

You need Node 22.18 or newer (the server runs as TypeScript on Node's own
type stripping, with no transpiler) and Wireshark, which provides `tshark` and `dumpcap`
(`brew install --cask wireshark` or `brew install wireshark` on macOS,
`apt install tshark` on Debian and Ubuntu). Wireshark 5 is recommended; 4.x
works. Without Wireshark the server falls back to `tcpdump`, which guesses
protocols from port numbers and sees no host names.

### Without sudo (recommended)

Give your account capture access once:

- macOS: install Wireshark's ChmodBPF helper. It gives the `access_bpf` group
  read access to the capture devices.
- Linux: run `sudo dpkg-reconfigure wireshark-common` (answer yes) and
  `sudo usermod -aG wireshark "$USER"`, then log in again. Alternatively,
  `sudo setcap cap_net_raw,cap_net_admin=eip` on `dumpcap` (and on `tcpdump`
  if you use that backend).

`tshark -D` should now list interfaces without sudo. Then:

```bash
npm install
npm start                 # builds, then serves http://localhost:8080
```

Nothing runs as root.

### With sudo

```bash
npm install
npm run build             # as your user, so dist/ is never root-owned
sudo npm run serve        # http://localhost:8080
```

The server starts a small root broker for capture and drops itself to your
user. Read [Limitations](#limitations) before using this mode.

### Run with Docker (Linux)

The image is for Linux hosts only. Docker Desktop on macOS and Windows runs
containers inside a Linux VM, so the container would capture the VM's traffic
and never see your machine's. On macOS, use one of the two setups above.

```bash
docker run -d --name netport-radar --init \
  --network host \
  --cap-drop ALL --cap-add NET_RAW --cap-add NET_ADMIN \
  --read-only --tmpfs /tmp \
  ghcr.io/atahan99/netport-radar:0.7.0
```

Then open http://localhost:8080. `docker logs netport-radar` shows the startup
lines, and `docker rm -f netport-radar` removes it.

- `--network host` puts the container in the host's network namespace. It
  captures on the host's interfaces, and the two servers listen on the host's
  `127.0.0.1`, the same as a run from source. No port is published.
- `--cap-drop ALL --cap-add NET_RAW --cap-add NET_ADMIN` leaves these two
  capabilities as the only ones any process in the container can get. In the
  image only `dumpcap` has them, as file capabilities set at build time. The
  server and `tshark` run as uid 1000 with none.
- `--init` adds Docker's small init as PID 1 (also uid 1000) so capture
  processes left behind by a crash are reaped.
- `--read-only --tmpfs /tmp` makes the image's filesystem immutable. The
  server only writes a compile cache under `/tmp`.

No process in the container is root. This is the capability-based capture from
[Without sudo](#without-sudo-recommended), set up inside the image instead of
on your system ([ADR 0001](docs/adr/0001-sudo-root-broker.md)). If a capability
is missing the container exits at once and says which flags to add. Leave out
`--security-opt no-new-privileges`: it makes the kernel ignore `dumpcap`'s file
capabilities, and the container exits with a message about that too.

Pass [configuration](#configuration) with `-e`, for example
`-e NETPORT_IFACE=wlan0`. With `-e NETPORT_BIND=0.0.0.0` the tokenized URL for
other devices is printed in `docker logs netport-radar`.

What the container can't do:

- Process names. Every flight shows `—` as its process. The image has no
  `lsof`, and inside a container it would only list the container's own
  sockets. Seeing the host's would take `--pid=host` and root, which this
  image avoids.
- The image ships Debian 12's tshark 4.0, so there is no per-packet process
  info either way.
- Traceroute runs in its default UDP mode, the one that needs no capability.

The image is about 180 MB to pull (790 MB unpacked: Node, Wireshark's
dissectors and the GeoIP database). Release images carry a build provenance
attestation: `gh attestation verify oci://ghcr.io/atahan99/netport-radar:0.7.0
--owner atahan99`. To build it yourself, run `docker build -t netport-radar .`.

### Demo, no capture

```bash
npm install
npm run dev:demo          # simulated flights on http://localhost:5173
```

### Replay a capture file

```bash
npm run build
NETPORT_PCAP=tests/fixtures/example-com.pcap npm run serve
```

This plays a pcap or pcapng file through the same tshark, parser and flow
tracker as a live capture, at the speed it was recorded. It needs tshark but no
capture permission, and under sudo the server drops to your user before it
reads the file. The replay starts when the page connects and plays once. The
flow tracker runs on the packet timestamps, so the same file always gives the
same flights. Flights leave from your current location; the capturing host is
taken to be the address on the most packets, and process names appear only if
the file was recorded with `dumpcap --process-info`.

## How it works

![Data flow: the root broker captures raw packets and lsof data and streams them over a root-only Unix socket to the unprivileged server, which dissects them, tracks flows and serves the browser over WebSocket.](docs/architecture.svg)

1. Under sudo, a root broker (`server/priv-broker.ts`) runs `dumpcap` and
   `lsof`. It parses nothing.
2. `dumpcap` writes raw pcap into a Unix socket; the server, now running as
   you, feeds it to `tshark -r /dev/stdin` for dissection.
3. The flow tracker turns packets into flights: phase, bytes, host name,
   process, GeoIP pin and the pin check.
4. A WebSocket on `127.0.0.1:8090` sends a snapshot on connect, then batched
   changes every 100 ms.
5. The React client animates the planes and draws the map or globe.

Without sudo, steps 1 and 2 collapse into one `tshark` process running as you.
[ARCHITECTURE.md](ARCHITECTURE.md) has the details.

## Security design

### Threat model

The tool sees every host you talk to and parses traffic other people control.
It treats these as hostile:

- Packets on the wire. Protocol dissectors have a long CVE history, so they
  never run as root.
- Web pages in your browser. Browsers don't apply CORS to WebSockets, so any
  site could try to open the loopback feed.
- Local processes. Any process on the machine can connect to loopback.
- Your LAN, if you turn on remote viewing.

### Privileges under sudo

| Process | Runs as | Does |
| --- | --- | --- |
| broker | root | starts the capturer, polls `/usr/sbin/lsof` |
| `dumpcap` | root | writes raw pcap, parses nothing |
| `tshark -r /dev/stdin` | you | all protocol dissection |
| server | you | flow tracker, WebSocket and HTTP servers |

With the tcpdump backend, `tcpdump -Z <you>` opens the device as root and drops
to your user before it parses anything.

- The pcap stream goes over a Unix socket in a fresh root-owned `0700`
  directory, so only root can connect to it and your processes can't redirect
  root's connection.
- The privilege drop fails closed: if `setgid`, `setgroups` or `setuid`
  fails, or the process is still uid 0 or still has supplementary groups, the
  server exits.
- After the drop the broker treats the server as untrusted. It accepts `init`
  once, takes the `-Z` user from its own `SUDO_USER`, and only switches to
  interfaces that exist.
- The broker never looks binaries up in `PATH`. The capturer's absolute path
  is resolved once before the drop and reused on every restart, and the broker
  loads no third-party packages. If that binary or a directory above it could
  be replaced by a non-root account, it logs a `[security]` warning and the
  browser shows a notice.

The [Docker image](#run-with-docker-linux) has no root process and no broker.
Everything in it runs as uid 1000, and only `dumpcap` can use the two network
capabilities the container is started with.

### Network exposure

- Both servers bind `127.0.0.1`. The WebSocket accepts only localhost browser
  origins, so a website you visit can't read the feed.
- `NETPORT_BIND=0.0.0.0` opens the dashboard to your LAN and requires a
  per-boot token on every WebSocket connection.
- At most 16 WebSocket clients. Inbound frames are capped at 4 KB and must
  match one of three message shapes (export, interface switch, traceroute),
  each rate-limited.
- The static server only serves files indexed from `dist/` at startup. Any
  other path, `..` included, gets `index.html`. Responses forbid framing
  (`X-Frame-Options: DENY`, `frame-ancestors 'none'`).

### What leaves the machine

- One geolocation lookup of your public IP per session over HTTPS (`ipapi.co`,
  falling back to `api.ipify.org` plus the local GeoIP database). Set
  `NETPORT_HOME_LAT` and `NETPORT_HOME_LNG` to skip it.
- Reverse DNS lookups for remote IPs, at most 32 at a time.
- Traceroute probes, only when you click Traceroute on a flight card.
- Map tiles from CARTO, and Esri imagery for the Earth theme, requested by
  the browser.

Session logs stay in memory unless you set `NETPORT_SESSION_LOG=<dir>`.
Accepted risks are listed in [SECURITY.md](SECURITY.md).

## Notable engineering

- RTT-bounded pin check. On the tshark backend, the TCP handshake time caps
  how far a server can be: about 100 km per millisecond of round trip, plus a
  margin. A GeoIP pin beyond that is drawn dashed with "est." and the card
  says the location is unverified.
- CDN airport codes. CDNs name servers after airports (`fra60.cloudfront.net`,
  `sof2.fbcdn.net`). If the SNI or reverse-DNS name carries one of about 55
  codes and it fits the RTT bound, the pin moves to that airport.
- Process attribution. With Wireshark 5 on macOS each packet carries its
  process (`--process-info`). Elsewhere `lsof` is polled every 2 s, every 1 s
  for a few seconds after an unattributed flow appears, and closed sockets are
  remembered for 3 s so short connections still get a name.
- Bounded memory under floods. At most 4,000 flows; when full, the most idle
  flow is evicted, with a per-tick budget that gives outbound flows four times
  the share of inbound ones, since inbound source addresses can be spoofed.
  tshark resets its dissector state every 500,000 packets.
- Backpressure for slow clients. A WebSocket client more than 1 MB behind
  skips messages and gets a fresh snapshot once it catches up; past 8 MB it is
  disconnected.

## Design decisions

- Wireshark 5 prints booleans in `-T fields` output as `True`/`False`; older
  versions printed `1`/`0`. The parser checked for `1`, so on Wireshark 5 no
  flow ever closed on FIN or RST. The parser now accepts both, and a CI test
  runs the real tshark against the production field list.
- Brokered capture died within seconds on Wireshark 5. `tshark -i -` hands
  stdin to its own dumpcap, which counted the process-info blocks as packets,
  and tshark stopped at the first pause in the stream. The decoder now runs
  `cat | tshark -r /dev/stdin` ([ADR 0002](docs/adr/0002-tshark-reads-a-pipe.md)).
- The first pin check moved an impossible pin to the farthest possible point
  toward GeoIP's guess. That put Netflix in Greenland, because a round-trip
  time bounds distance, not direction. Impossible pins now stay where GeoIP
  put them and are flagged ([design](docs/design/0002-pin-placement.md)).
- Reverse DNS used to merge flows by host name and could mark a flow as DoH.
  A PTR record is set by whoever owns the IP, so the remote party controls it.
  It is now only a display label: it never merges flights, and SNI replaces it.

Design notes are in [docs/design/](docs/design/) and decision records in
[docs/adr/](docs/adr/).

## Features

- 2D map (MapLibre) and 3D globe (three.js), six themes: Midnight, Slate,
  Daylight, Terminal, Earth and Neon. A theme sets the map, the panels, the
  board and the direction colours together. Earth uses satellite imagery in 2D
  and the globe's city lights in 3D.
- Departures and Arrivals boards, a Log tab with every connection, and a
  flight card with host, process, bytes, the pin check and on-demand
  traceroute (macOS and Linux).
- Security flags: a "no DNS seen" badge for connections to an IP that no DNS
  answer mentioned, dashed "est." pins the round-trip time rules out, and a
  "regular interval" flag with the period when connections to one destination
  start on a steady timer. Flagged flights show as SECURITY CHECK rows on the board and are marked on
  the map and in session stats.
- Grouped view: one arc per destination country instead of a plane per
  connection.
- Filters for protocol family, LAN, IPv6, DNS traffic, direction and country,
  plus search.
- Session stats with running totals and a country summary, collapsed to one
  line by default. "Where it goes" ranks the companies receiving your traffic
  (needs `NETPORT_MMDB_ASN`). Expanded, a Capture block shows packets per
  second, the time since the last packet, the flow table size, and warnings
  for a stalled capture, a full flow table or capture restarts.
- A warning when the page and the server are different builds, and a notice
  when the default route moves to another interface than the captured one.
- A keyboard shortcut sheet (`?`), screen-reader support and
  `prefers-reduced-motion`.
- Session log and diagnostics export, and replay of recorded sessions
  (`npm run replay -- session.ndjson`, with `--speed` and `--loop`).

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `F` | Filters |
| `L` | Legend |
| `G` | Switch between 2D and 3D |
| `A` | Group by country |
| `[` / `]` | Previous / next flight |
| `Esc` | Close the open panel, or clear the selection |
| `?` | Keyboard shortcuts |

## Configuration

Environment variables. Under sudo, put them after `sudo`:
`sudo NETPORT_BIND=0.0.0.0 npm run serve`. With Docker, pass them with `-e`.

| Variable | Effect |
| --- | --- |
| `NETPORT_BIND` | Bind address (default `127.0.0.1`). Anything other than loopback turns on token auth and prints a tokenized URL. |
| `NETPORT_HOME_LAT`, `NETPORT_HOME_LNG`, `NETPORT_HOME_LABEL` | Home location; skips the public-IP lookup. |
| `NETPORT_MMDB_CITY`, `NETPORT_MMDB_ASN` | Paths to MaxMind GeoLite2 City and ASN databases. |
| `NETPORT_IFACE` | Capture interface (default: the default route's). |
| `NETPORT_PCAP` | Replay this capture file instead of capturing. |
| `NETPORT_BACKEND` | Force `tshark` or `tcpdump`. |
| `NETPORT_SESSION_LOG` | Directory to write the session log to on shutdown. |
| `NETPORT_NO_PRIVDROP` | Under sudo, keep one root process instead of the broker. |

## Limitations

- Under sudo, `npm` and every module the server imports run as root
  until the privilege drop. Use the no-sudo setup if that matters to you.
- If you see `[security] Root runs …, which a non-root user could replace`,
  the capturer root runs (usually Homebrew's, under `/opt/homebrew`) sits in a
  directory your account can write to. Anything running as you could swap it
  and get root on your next sudo start. Capture continues.
- Process names per packet only work on macOS with Wireshark 5. Elsewhere
  they come from polling `lsof`: connections that close between polls can stay
  unnamed, and UDP port reuse can mislabel a flow.
- The pin check covers TCP on the tshark backend only. Transparent proxies and
  satellite or cellular accelerators answer the handshake locally, which can
  make a correct pin look impossible.
- The "regular interval" flag is a prompt to look, not a verdict. Update
  checks, heartbeats, telemetry and mail sync connect on a timer too and get
  the same flag. It needs 5 connection starts, so at least four periods of
  observation (four hours for an hourly timer), and only sees periods between
  5 seconds and 1 hour. It misses a program that varies its timing by more
  than 15% and one that keeps a single connection open.
- The Docker image works on Linux hosts only and shows no process names
  (see [Run with Docker](#run-with-docker-linux)).
- Windows is untested; inline capture only, and no process names (there is no
  `lsof`). The `start`, `serve` and `dev:demo` scripts set environment
  variables in POSIX syntax, so they don't run in cmd or PowerShell as written.

The full list of accepted risks is in [SECURITY.md](SECURITY.md).

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| "No capture backend available" | Install Wireshark. |
| "Port 8090 is already in use" (or 8080) | `lsof -ti tcp:8090 \| xargs kill` |
| "No capture permission" banner | Set up capture access (see Quick start) or run with sudo. |
| Server exits: "privilege drop failed" | Run `sudo` from your normal account, or set `NETPORT_NO_PRIVDROP=1` (one root process). |
| "dist/ is owned by root" | `sudo chown -R "$USER" dist` |
| `sudo: npm: command not found` (nvm, fnm) | `sudo "$(command -v npm)" run serve` |
| `[security] Root runs …` warning | See [Limitations](#limitations) and [SECURITY.md](SECURITY.md). |
| Not sure capture permissions are right | `tshark -D` should list interfaces without sudo. |

## Roadmap

Planned:

- A hosted demo page.

Not planned: blocking or altering traffic, Windows support.

## Development and testing

```bash
npm run server            # capture server, WebSocket on :8090
npm run dev               # Vite on :5173, in a second terminal
npm run check             # tsc (app + server), eslint, vitest
npm run test:e2e          # Playwright smoke test in demo mode
```

[ARCHITECTURE.md](ARCHITECTURE.md) covers the data flow and modules, and
[TESTING.md](TESTING.md) the CI jobs and live verification steps.

## Screenshots

| 2D map | 3D globe |
| --- | --- |
| ![2D map with live flights](docs/screenshot-map-2d.png) | ![3D globe view](docs/screenshot-globe-3d.png) |

| Flight card | Filters |
| --- | --- |
| ![Flight card with the location check: the round-trip time rules out GeoIP's San Francisco, so the pin is drawn dashed as an estimate](docs/screenshot-flight-card.png) | ![Filter drawer](docs/screenshot-filters.png) |

| Grouped view, Earth globe | Log tab and session stats |
| --- | --- |
| ![Grouped view: one arc per destination country on the city-lights globe](docs/screenshot-grouped-night.png) | ![Log tab with full connection detail and the session stats expanded to show the flags](docs/screenshot-log-country.png) |

## Credits and licence

Basemaps © [CARTO](https://carto.com/attributions), map data ©
[OpenStreetMap](https://www.openstreetmap.org/copyright) contributors. This
product includes GeoLite2 data created by MaxMind, via
[geoip-lite](https://github.com/geoip-lite/node-geoip). Globe textures from
[three-globe](https://github.com/vasturiano/three-globe) (NASA imagery), country
shapes from [Natural Earth](https://www.naturalearthdata.com/).

Built with AI pair-programming (Claude Code). The security model, design decisions, review and live testing are mine.

MIT licensed. See [LICENSE](LICENSE).
