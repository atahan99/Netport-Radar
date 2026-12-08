# Netport-Radar

A read-only network monitor that draws every connection on your machine as a
flight: each TCP/UDP/ICMP flow takes off from your computer toward the remote
IP's country, on a 2D map or a 3D globe. Capture and protocol dissection run
locally and never block, inject or modify traffic.

Capture needs root. The parts that face the network (the WebSocket and HTTP
servers, the protocol dissectors) don't, and this project is built around
keeping them apart.

![Demo: live flights on the 2D map, selecting a CloudFront flight whose server name places it in Frankfurt, then the 3D globe](docs/demo.gif)

To look around without Wireshark or root: `npm install && npm run dev:demo`
(simulated flights).

| 2D map | 3D globe |
| --- | --- |
| ![2D map with live flights](docs/screenshot-map-2d.png) | ![3D globe view](docs/screenshot-globe-3d.png) |

| Flight card | Filters |
| --- | --- |
| ![Flight card with the location check: the round-trip time rules out GeoIP's San Francisco, so the pin is drawn dashed as an estimate](docs/screenshot-flight-card.png) | ![Filter drawer](docs/screenshot-filters.png) |

| Grouped view, Night theme | Log tab and country summary |
| --- | --- |
| ![Grouped view: one arc per destination country on the Night globe](docs/screenshot-grouped-night.png) | ![Log tab with full connection detail and the US country summary](docs/screenshot-log-country.png) |

## Features

- 2D map (MapLibre) and 3D globe (three.js) views, eight themes. Night shows the globe's city lights.
- Grouped view: one arc per destination country instead of a plane per connection.
- Departures/Arrivals boards, a Log tab with every connection, and a session panel with running totals and a country summary.
- Filters for protocol family, LAN, IPv6, DNS traffic, direction and country, plus search.
- Per-process attribution. With Wireshark 5 on macOS each packet carries its process (`--process-info`); otherwise `lsof` is polled.
- SNI, HTTP host and reverse-DNS names, GeoIP placement, and optional MaxMind ASN and city data.
- Pin check: the TCP handshake time rules out impossible GeoIP pins, and CDN airport codes in server names (`fra60`, `sof2`) move the pin to the right city.
- "No DNS seen" badge for outbound connections to an IP that no DNS answer mentioned and that sent no host name.
- On-demand traceroute from the flight card (macOS and Linux).
- Root only for capture: a privilege-separated broker, with tcpdump as a fallback backend.
- Session log and diagnostics export, replay of recorded sessions, and a demo mode.
- Keyboard and screen-reader support, and `prefers-reduced-motion`.

## Tech stack

| Part | Built with |
| --- | --- |
| Capture | Wireshark 5 (`tshark`, `dumpcap`) or 4.x, `tcpdump` fallback, `lsof`, `traceroute` |
| Server | Node.js 22+ and TypeScript 6 run with tsx, `ws`, `lru-cache`, `geoip-lite`, `maxmind` |
| Frontend | React 19, Vite 8, Zustand 5, MapLibre GL 6, three.js 0.187 with react-globe.gl, Tailwind CSS 4, Radix UI, lucide-react |
| Tests and CI | Vitest 5 with happy-dom and Testing Library, Playwright, ESLint 10, GitHub Actions, CodeQL, Dependabot |

## Security design

### Threat model

The tool sees every host you talk to and parses traffic other people control.
It treats three things as hostile:

- Packets on the wire. Protocol dissectors have a long CVE history, so they never
  run as root.
- Local processes and web pages. Any local process can open the loopback
  WebSocket, and a website in your browser can try to as well (browsers don't
  apply CORS to WebSockets).
- Your LAN, if you turn on remote viewing.

### Privilege separation

`sudo npm run serve` forks a root broker, then drops the main process to your
user (`SUDO_UID`/`SUDO_GID`):

| Process | Runs as | Does |
| --- | --- | --- |
| broker | root | opens the capture device, polls `lsof` |
| `dumpcap` | root | writes raw pcap, parses nothing |
| `tshark -r /dev/stdin` | you | all protocol dissection |
| server | you | WebSocket and HTTP servers, flow tracker |

With the tcpdump backend, `tcpdump -Z <you>` opens the device as root and drops
to your user before it parses anything.

![Data flow: the root broker captures raw packets and lsof data, streams pcap over a nonce-gated Unix socket to the unprivileged server, which dissects, tracks flows and serves the browser over WebSocket.](docs/architecture.svg)

- The pcap stream goes over a Unix socket in a fresh root-owned `0700`
  directory, so your processes can't redirect root's connection, and each
  connection must open with a per-boot nonce, so other local processes can't
  inject traffic.
- Once the parent has dropped privileges, the broker treats its messages as
  untrusted: `init` is accepted once, the `-Z` user comes from the broker's own
  `SUDO_USER`, and an interface switch must name an interface that exists.
- The drop fails closed: if `setgid`, `setgroups` or `setuid` fails, or the
  process is still uid 0 or still has supplementary groups, the server exits.
- Without sudo (ChmodBPF on macOS, `setcap` on Linux) everything runs in one
  unprivileged process.

### Network exposure

- Both servers bind `127.0.0.1`. The WebSocket accepts only localhost browser
  origins, so a website you visit can't read the feed.
- `NETPORT_BIND=0.0.0.0` opens the dashboard to your LAN and requires a per-boot
  token on every WebSocket connection.
- At most 16 WebSocket clients connect at once. Inbound frames are capped at
  4 KB and must match one of three message shapes (export, interface switch,
  traceroute). Traceroute is limited to one per 2 s per connection; exports and
  interface switches share one 2 s limit across all connections, and an invalid
  switch doesn't use it up.
- The static server answers 404 for any path outside `dist/`.

### What leaves the machine

- One geolocation lookup of your public IP per session over HTTPS (`ipapi.co`,
  falling back to `api.ipify.org` with the local GeoIP database). Set
  `NETPORT_HOME_LAT`/`NETPORT_HOME_LNG` to skip it.
- Reverse DNS lookups for remote IPs (the name can place a CDN server at its airport).
- Traceroute probes, only when you click Traceroute on a flight card.
- Map tiles from CARTO, and Esri imagery for the Satellite theme.

Session logs stay in memory unless you set `NETPORT_SESSION_LOG=<dir>`.

CI runs type checks, ESLint and the unit tests on every push and PR, plus a
headless-browser smoke test of the UI, CodeQL code scanning, and a gate on any
high or critical advisory in a runtime dependency. Dependabot opens weekly,
grouped update PRs.

## Quick start

You need Node 22 or newer, and Wireshark for tshark and dumpcap
(`brew install --cask wireshark` or `brew install wireshark`, or
`apt install tshark`). Wireshark 5.0 is recommended. 4.x works too. Without
Wireshark, tcpdump gives port-based protocol guessing instead of SNI and
hostnames. The startup log prints the tshark version it found.

```bash
npm install
npm run build             # as your user, so dist/ is never root-owned
sudo npm run serve        # http://localhost:8080
```

To run without sudo, give your user capture access (Wireshark's ChmodBPF helper
on macOS; `setcap cap_net_raw,cap_net_admin=eip` on `dumpcap` and `tcpdump` on
Linux) and run `npm start`. On Windows, install Wireshark with Npcap and run
`npm start` from an Administrator terminal.

Other modes:

```bash
npm run dev:demo                    # simulated flights, no capture
npm run replay -- session.ndjson    # replay a recorded session (--speed, --loop)
```

For development, run `npm run server` (capture on `:8090`) and `npm run dev`
(Vite on `:5173`) in two terminals.

## Configuration

Environment variables, passed through sudo (`sudo NETPORT_BIND=0.0.0.0 npm run serve`):

| Variable | Effect |
| --- | --- |
| `NETPORT_BIND` | Bind address. Anything but loopback turns on token auth and prints a tokenized URL. |
| `NETPORT_HOME_LAT`, `NETPORT_HOME_LNG`, `NETPORT_HOME_LABEL` | Set the home location and skip the lookup. |
| `NETPORT_MMDB_CITY`, `NETPORT_MMDB_ASN` | MaxMind GeoLite2 databases for city-level destinations and ASN data. |
| `NETPORT_IFACE` | Capture interface (default: the default route's). |
| `NETPORT_BACKEND` | Force `tshark` or `tcpdump`. |
| `NETPORT_SESSION_LOG` | Write the session log to this directory on shutdown. |
| `NETPORT_NO_PRIVDROP` | Keep a single root process. |

## Using it

Click a plane or a row on the Departures/Arrivals board to open its flight card;
`[` and `]` step through flights and `Esc` closes panels or clears the selection.
`F` opens filters, `L` the legend, and `G` switches between 2D and 3D. `A`
switches to the grouped view: one arc per destination country instead of a
plane per connection. The board's Log tab lists every connection with its IP,
port, protocol, org, app, bytes and duration. The session panel keeps running
totals for the whole session, and its "Where it goes" list ranks the companies
receiving your traffic (it needs `NETPORT_MMDB_ASN`). Click a destination dot to
turn the panel into that country's summary. The toolbar also has eight themes
(Night shows the globe's city lights) and log/diagnostics export. The boards
work with the keyboard and screen readers, and `prefers-reduced-motion` is
honored.

GeoIP is often wrong for CDN and cloud servers, so on the tshark backend the
radar checks each TCP pin against the handshake's round-trip time (about 100 km
per ms at most). A pin that is too far stays where GeoIP put it, drawn dashed
with an "est." label, and its card says the location is unverified. If the
server's reverse-DNS name carries an airport code (`fra60.cloudfront.net`,
`sof2.fbcdn.net`) that fits the round-trip time, the pin moves to that airport.
The card also flags connections to an address that never appeared in a DNS
answer, and its Traceroute button shows the hops to that server (macOS and
Linux).

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| "No capture backend available" | Install Wireshark. |
| "Port 8090 is already in use" | `lsof -ti tcp:8090 \| xargs kill` |
| "No capture permission" banner | Run with sudo, or set up ChmodBPF / `setcap`. |
| Server exits: "privilege drop failed" | Run `sudo` from your normal account, or set `NETPORT_NO_PRIVDROP=1`. |
| "dist/ is owned by root" | `sudo chown -R "$USER" dist` |
| `sudo: npm: command not found` (nvm, fnm) | `sudo "$(command -v npm)" run serve` |
| Not sure capture permissions are right | `tshark -D` should list interfaces without sudo |

## Known limitations

- On macOS with Wireshark 5, each packet carries its process (`--process-info`),
  so even very short connections are attributed. Otherwise process names come
  from polling `lsof` by local port: connections that close before a poll stay
  unattributed, and UDP port reuse can mislabel a flow. Per-packet attribution
  on Linux and Windows hasn't been tested yet, so it stays off there.
- IPv4 and IPv6 flows to the same server merge only once a hostname is known.
- The location check only covers TCP on the tshark backend. Transparent proxies
  and satellite or cellular accelerators answer the handshake locally, which can
  make a correct pin look impossible.
- On a shared machine, other local accounts can also connect to the loopback
  WebSocket and read the feed. The origin check stops websites, not local users.
  A local process can also take all 16 WebSocket slots and lock the browser out.
- Under sudo, `dumpcap`/`tcpdump` are resolved from your `PATH` and run as root.
  The resolved paths are printed at startup; make sure they aren't writable by
  other users.
- With `NETPORT_BIND` set to a LAN address, the page and the feed are plain
  HTTP/WebSocket and the token travels in the URL. Use it on networks you trust,
  or put a TLS proxy in front.
- Under sudo, the broker hides other login users' sockets from its `lsof`
  table. On macOS with Wireshark 5 the packets themselves carry process names,
  so on a shared Mac other users' process names can still reach the feed.
- At most 4,000 flows are tracked at once, so memory stays bounded. When the
  table is full, a new flow evicts the most idle one (a limited number per tick,
  with a notice). Outbound flows get four times the budget of inbound ones: they
  are usually this machine's own traffic, while a LAN host could spoof inbound.
  A sustained flood replaces real flights with flood flights instead of hiding
  new connections.
- tshark parses untrusted traffic as your user, without a sandbox. A dissector
  bug can't reach root, but it does run with your account's rights.

## Development

```bash
npm run check             # tsc (app + server), eslint, vitest
```

[ARCHITECTURE.md](ARCHITECTURE.md) covers the data flow and modules,
[TESTING.md](TESTING.md) the live verification steps.

## Credits

Basemaps © [CARTO](https://carto.com/attributions), map data ©
[OpenStreetMap](https://www.openstreetmap.org/copyright) contributors. This
product includes GeoLite2 data created by MaxMind, via
[geoip-lite](https://github.com/geoip-lite/node-geoip). Globe textures from
[three-globe](https://github.com/vasturiano/three-globe) (NASA imagery), country
shapes from [Natural Earth](https://www.naturalearthdata.com/).

MIT licensed. See [LICENSE](LICENSE).
