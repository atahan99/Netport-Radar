# Netport-Radar

[![CI](https://github.com/atahan99/Netport-Radar/actions/workflows/ci.yml/badge.svg)](https://github.com/atahan99/Netport-Radar/actions/workflows/ci.yml)
[![CodeQL](https://github.com/atahan99/Netport-Radar/actions/workflows/codeql.yml/badge.svg)](https://github.com/atahan99/Netport-Radar/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node >=22.18](https://img.shields.io/badge/node-%3E%3D22.18-339933.svg)](package.json)

Netport-Radar shows where your computer's network traffic goes. Each
connection is drawn as a flight from your machine to the remote server, on a
2D map or a 3D globe, with the program that opened it. Connections that look
odd get a security check: no DNS lookup before them, a location the round-trip
time rules out, or a steady timer.

It only watches. It never blocks or changes traffic. Packet capture needs
root, so a small root process does the capturing and everything that reads
network data runs as your own user.

![Demo mode with simulated traffic: the departures board and live flights on the 2D map, a flagged flight selected with its security check, then the 3D globe with city lights](docs/demo.gif)

*Demo mode (`npm run dev:demo`), simulated traffic.*

## Tech stack

| Layer | What it uses |
| --- | --- |
| Capture | `dumpcap` and `tshark` from Wireshark 5 (4.x works), with a `tcpdump` fallback; `lsof` for process names |
| Server | Node 22.18 or newer running TypeScript directly (no transpiler), `ws` for the WebSocket, `geoip-lite` and optional MaxMind databases for GeoIP |
| Client | React 19, Zustand, Tailwind CSS 4, Radix UI primitives, built with Vite |
| Map and globe | MapLibre GL for the 2D map, react-globe.gl on three.js for the 3D globe |
| Tests and CI | Vitest, a Playwright smoke test, ESLint, CodeQL, GitHub Actions on Linux and macOS |
| Packaging | A Linux Docker image for amd64 and arm64 with build provenance |

## Quick start

You need Node 22.18 or newer and Wireshark (`brew install --cask wireshark` on
macOS, `apt install tshark` on Debian and Ubuntu).

```bash
npm install
npm run build
sudo npm run serve        # http://localhost:8080
```

To try it with simulated traffic and no capture:

```bash
npm install
npm run dev:demo          # http://localhost:5173
```

[docs/setup.md](docs/setup.md) covers running without sudo (recommended once
your account has capture access), the Linux Docker image, replaying a capture
file, configuration and troubleshooting.

## Screenshots

| 2D map | 3D globe, Earth theme |
| --- | --- |
| ![2D map with live flights and the departures board](docs/screenshot-map-2d.png) | ![3D globe in the Earth theme: flights over the city-lights night side](docs/screenshot-globe-3d.png) |

| Flight card | Filters |
| --- | --- |
| ![Flight card with the location check: the round-trip time rules out GeoIP's location, so the rest of the route is drawn dashed as an estimate](docs/screenshot-flight-card.png) | ![Filter drawer open over the map](docs/screenshot-filters.png) |

| Grouped view | Log tab and session stats |
| --- | --- |
| ![Grouped view on the globe: one arc per destination country](docs/screenshot-grouped-globe.png) | ![Log tab with full connection detail and the session stats expanded to show the flags](docs/screenshot-log-country.png) |

| The six themes, 2D map | The six themes, 3D globe |
| --- | --- |
| ![The six themes on the 2D map, each labelled: Midnight, Slate, Daylight, Terminal, Earth and Neon](docs/screenshot-themes.png) | ![The six themes on the 3D globe, each labelled: Midnight, Slate, Daylight, Terminal, Earth and Neon](docs/screenshot-themes-3d.png) |

## How it works

```mermaid
flowchart LR
    NIC["Network<br/>interface"] --> BROKER["Root broker<br/>dumpcap, lsof"]
    BROKER -- "raw pcap" --> SERVER["Server, as you<br/>tshark, flow tracker"]
    SERVER -- "WebSocket" --> BROWSER["Browser<br/>map, globe, board"]
    style BROKER stroke:#e8590c,stroke-width:2px
```

Only the broker, outlined in orange, runs as root, and it parses nothing.
Under sudo the server starts it and then drops its own privileges, so the code
that reads untrusted packets never has root. The pcap stream crosses a
root-only Unix socket, and the browser gets a snapshot and then changes every
100 ms on `127.0.0.1:8090`. For each flight the tracker records the phase,
bytes, host name, owning process and GeoIP pin, and checks that pin against
the round-trip time.

Without sudo there is no broker: one `tshark` process captures and dissects
as you. [ARCHITECTURE.md](ARCHITECTURE.md) has the modules, the message types
and the details of each step.

## Documentation

| Document | What is in it |
| --- | --- |
| [Setup](docs/setup.md) | Every way to run it, configuration, troubleshooting |
| [Features](docs/features.md) | What the interface shows, and the keyboard shortcuts |
| [Security design](docs/security-design.md) | Threat model, privileges under sudo, network exposure, what leaves the machine |
| [Security policy](SECURITY.md) | Scope, accepted risks, how to report a problem |
| [Engineering notes](docs/engineering-notes.md) | The harder problems and the design decisions behind them |
| [Architecture](ARCHITECTURE.md) | Modules, message types and data flow |
| [Decision records](docs/adr/) | Three ADRs on the broker, the decoder pipe and the client model |
| [Limitations](docs/limitations.md) | What it cannot see or do |
| [Testing](TESTING.md) | CI jobs and the live verification steps |
| [Data sources](docs/data-sources.md) | Map, GeoIP and imagery sources with their licences |
| [Changelog](CHANGELOG.md) | Release notes |

## Development and testing

```bash
npm run server            # capture server, WebSocket on :8090
npm run dev               # Vite on :5173, in a second terminal
npm run check             # tsc (app + server), eslint, vitest (393 tests)
npm run test:e2e          # Playwright smoke test in demo mode
```

[TESTING.md](TESTING.md) covers the CI jobs and the live verification steps.

## Data sources, credits and licence

Map tiles come from CARTO and Esri, map data from OpenStreetMap, GeoIP from
MaxMind GeoLite2, and globe imagery from NASA.
[docs/data-sources.md](docs/data-sources.md) lists every source, its licence
and when the app contacts it.

Built with AI pair-programming (Claude Code). The security model, design decisions, review and live testing are mine.

MIT licensed. See [LICENSE](LICENSE).
