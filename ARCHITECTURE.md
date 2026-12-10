# Netport-Radar architecture

Netport-Radar is a read-only local network monitor: every connection is drawn as
a flight on a great-circle arc. Capture only reads; the server's own outbound
traffic is listed under [What leaves the machine](docs/security-design.md#what-leaves-the-machine). The
threat model is in the [security design](docs/security-design.md) and the accepted
risks in [SECURITY.md](SECURITY.md).

![Data flow: the root broker captures raw packets and lsof data, streams pcap over a root-only Unix socket to the unprivileged server, which dissects, tracks flows and serves the browser over WebSocket.](docs/architecture.svg)

## Contents

- [Data flow](#data-flow)
- [Ownership split](#ownership-split)
- [Server](#server-server)
- [Privilege separation](#privilege-separation)
- [Frontend](#frontend-src)
- [Process attribution](#process-attribution)
- [IPv4/IPv6 merging](#ipv4ipv6-merging)
- [Reverse DNS](#reverse-dns)
- [Pin check and traceroute](#pin-check-and-traceroute)
- [Replay and diagnostics](#replay-and-diagnostics)
- [Conventions](#conventions)

## Data flow

```
 root                          your user                         browser
┌──────────────────────┐      ┌──────────────────────────┐      ┌───────────────────────────┐
│ priv-broker.ts       │ pcap*│ tshark -r    (dissect)   │      │ live.ts / live-state.ts   │
│  dumpcap -w -        │─────►│   │ one line per packet  │      │  init snapshot + patches  │
│  (or tcpdump -Z)     │ unix │   ▼                      │  WS  │  animates arcProgress     │
│                      │ sock │ FlowTracker              │:8090 │   │                       │
│  lsof poller ────────┼─IPC─►│  flows, phases, metrics  │─────►│   ▼                       │
└──────────────────────┘      │   │ FlightEvent          │ JSON │ Zustand stores            │
                              │   ▼                      │/100ms│ MapView (MapLibre)        │
                              │ WsHub ── logger (memory) │      │ GlobeView (three.js)      │
                              │ static server :8080      │      │ boards, card, HUD         │
                              └──────────────────────────┘      └───────────────────────────┘
```

\* The socket carries pcap (pcapng when process info is on) on the tshark
backend, and tcpdump's text output on the tcpdump backend.

Without sudo there is no broker: `tshark` (or `tcpdump`) captures and dissects in
one process and `lsof` runs inline.

## Ownership split

- The server owns the facts: flow phase (`taxi`, `cruise`, `hold`, `descent`,
  `landed`), byte counters, process attribution, hostname and SNI.
- The client owns animation. `arcProgress`, the position along the arc, is
  computed every frame from the phase and the time spent in it. The server never
  sends positions.
- `init` carries a snapshot of every open flight, and the client rebuilds its
  list from it on every (re)connect. After that, changes arrive as patch events
  (`updated` with only the changed fields), batched every 100 ms.

[ADR 0003](docs/adr/0003-server-facts-client-animation.md) records why.

Server messages (`ServerMessage` in `src/types.ts`):

| Message | Carries |
| --- | --- |
| `init` | `protocol` (`PROTOCOL_VERSION`), home airports, backend info and every open flight. A page built for another protocol version shows a standing warning |
| `batch` | Flight events, every 100 ms |
| `home_update` | The home airports, when they change |
| `stats` | Capture health, every 2 s: packets per second, time since the last packet, lines the parser could not use, flow table size and limit, times the table was full, capture restarts, and messages skipped for slow clients. There are no kernel drop counts, because the capture pipeline does not expose them |
| `reset` | Nothing. The client drops its flights (interface switch) |
| `log` | The session log, in reply to `export` |
| `traceroute_result` | Hops for one flight |
| `error` | A code and a message: capture errors, standing warnings and one-off notices such as `route_changed` |

Every 10 s the server also checks the default route. If the interface was
chosen automatically and the route now uses another one, it sends one
`route_changed` notice per change. It never switches interface by itself.

## Server (`server/`)

| File | Role |
| --- | --- |
| `index.ts` | Entry point: preflight, inline vs brokered capture, shutdown |
| `config.ts` | Ports, bind host, token, timing constants |
| `capture.ts` | Backend detection, inline capture, the decoder for the broker's stream, line parsers |
| `geo.ts` | GeoIP lookup (bundled geoip-lite, or optional MaxMind files), reverse-DNS cache, home-airport clustering of source IPs |
| `capture-raw.ts` | What the root broker loads: spawns `dumpcap`/`tcpdump` by absolute path, `binaryTrust` ownership check. Node built-ins and project files only |
| `capture-supervisor.ts` | Keeps one capture process alive: restart once, declare dead after a second death within 30 s and retry every 30 s, stop on permission errors |
| `priv-broker.ts` | Root broker: raw capture, `lsof`, capture stream to the parent |
| `pcap-socket.ts` | Parent side of the pcap stream: Unix socket listener in a root-owned `0700` directory |
| `broker-protocol.ts` | Checks the broker applies to messages from the parent |
| `privdrop.ts` | Drop target from `SUDO_UID`/`SUDO_GID`, `setgid`/`setgroups`/`setuid`, fail-closed checks (uid, supplementary groups) |
| `home.ts` | Public-IP geolocation for the home airport |
| `flow-tracker.ts` | Packets to flows (hostname and /64 merging keys), phase machine, metrics, classification, snapshot |
| `net-utils.ts` | Address helpers for the flow tracker (loopback, LAN, /64), and the default-route notice decision |
| `geo-check.ts` | Checks a GeoIP pin against the handshake round-trip time |
| `airports.ts` | Airport and CDN city codes, read from server names |
| `replay.ts` | `NETPORT_PCAP`: reads a capture file with tshark and feeds the tracker on the packet timestamps. `bench.ts` times the tracker with it |
| `traceroute.ts` | On-demand `traceroute` to one flight's IP, one run at a time |
| `process-names.ts` | `lsof -i -nP +c0 -FpcuPn` polling (`/usr/sbin/lsof` when present), `proto:port` to process and PID |
| `control.ts` | Client control messages (`export`, `switch_iface`, `traceroute`): validation, the 2 s rate limits and the replies |
| `ws.ts` | WsHub: batching, init and error replay, stats broadcast, origin/token gate, 16-client cap, inbound validation |
| `static.ts` | Static file server for `dist/`, confined to that directory |
| `logger.ts` | In-memory NDJSON session log (capped at 200k lines) |

The phase machine: a new 5-tuple starts in `taxi` and waits up to 2 s for DNS,
then emits `opened`. Data moves it to `cruise`; more than 5 s idle moves it to
`hold`, and new data back to `cruise`. A flight that opens before any bytes
arrive stays in `taxi` until they do. FIN or RST on the flight's own connection
starts a 2 s `descent`, then `landed`, and the server drops the flow 30 s later
(the client keeps it about 60 s for the fade, at most the newest 500). A flow
with no packets for 120 s is closed.

tshark runs with `-M 500000`, so it resets its dissector state every 500,000
packets and a long session doesn't keep growing its memory.

## Privilege separation

When started through sudo on macOS or Linux, `index.ts` does the following while
it is still root:

1. Creates a root-owned `0700` directory under `/tmp` and listens on a Unix
   socket inside it. The listening descriptor keeps accepting after the drop.
   Only root can look inside the directory, so no user process can connect to
   the socket or replace the path that root later connects to. That is the
   socket's only protection; the stream carries no secret. The broker removes
   the directory when it exits.
2. Resolves the capturer (`dumpcap` next to `tshark`, or `tcpdump`) to an
   absolute path, forks the broker and sends it `init` (backend, interface,
   socket path, that path).
3. Drops to `SUDO_UID`/`SUDO_GID` and exits if that fails or leaves it at uid 0
   or with supplementary groups.

The broker sets its own `PATH` to `/usr/sbin:/usr/bin:/sbin:/bin`, checks
that the capturer path is absolute and names the backend's binary, and spawns
that same path on every restart. `binaryTrust` stats the binary and every
directory above it (also behind symlinks). If one is not root-owned or is
group or world writable, the broker logs `[security]` lines and sends a
`notice`. The client keeps it as a standing warning: a toolbar icon that
opens the Warnings tab of the info card. Capture continues. Its
imports are limited to Node built-ins and project files, and
`tests/capture-raw.test.ts` keeps third-party packages out.

For each capture instance the broker starts `dumpcap -w -` (or `tcpdump -Z
<user>`), connects to the socket and pipes the capture output into it. The
parent feeds the stream through
`cat` into `tshark -r /dev/stdin`, running as the user. The tcpdump backend
uses `-Z` to drop privileges inside tcpdump instead, and its text output is
parsed directly. [ADR 0002](docs/adr/0002-tshark-reads-a-pipe.md) explains
both choices.

After the drop, the broker treats the parent as untrusted: `init` is accepted
once, the `-Z` user comes from the broker's own environment, and every interface
name is checked. A `switch` must also name an interface in
`os.networkInterfaces()`, because dumpcap reads any other name as a file or
pipe path. The socket path must look like one `index.ts` made, since root
connects to it and deletes its directory. `lsof` rows owned by other login
users (uid at or above 501 on macOS, 1000 on Linux, other than `SUDO_UID`) are
dropped before the table reaches the parent; system daemons stay attributed.
The broker exits when the IPC channel closes, so it never
outlives the server. An interface switch restarts the capture in the broker,
which opens a new socket connection, and the parent swaps decoders.

## Frontend (`src/`)

### Stores (Zustand)

`flights` (list, selection, homes), `filters` (protocol families, LAN/IPv6,
DNS density, direction, search, country isolation, grouped view
(`aggregate`), view and theme, persisted to sessionStorage), `backend`,
`connection`, `toasts`, `diagnostics` and `traceroute` (hop lists per
flight).

### Live client

`lib/live-state.ts` holds the flight list and applies server
messages, validating each one first (`parseServerMessage`, `isFlight`, patches
limited to existing fields). `lib/live.ts` owns the socket, the reconnect logic
(each handler checks that it still owns the current socket) and the rAF loop that
animates progress every frame. It pushes to the store at most at 10 Hz, and
only after the server sent something. Landed flights are pruned and retired
on a 2 s timer instead, because a hidden tab stops `requestAnimationFrame`
while the socket keeps delivering. On reconnect, flights
missing from the new `init` snapshot are retired into the session totals.

### Render queue

`lib/render-queue.ts` keeps at most 150 flights plus 20 DNS drones.
When full, landed flights go first, then hold, then taxi; cruise and descent
are never dropped. Components subscribe only to the filter fields that affect
the queue, and the memo compares them by value.

### Views

- Shared position math: `lib/flight-pos.ts` (`flightWorldPos`) is the one
  place that computes where a plane is (LAN pinning, lifecycle pose, arc
  altitude). The 2D markers, 3D meshes, 3D hit-testing, flight card and leader
  line all use it.
- `MapView` runs two cadences. Marker positions update every other frame
  with cached elements and change-detected style writes. Trails, routes,
  destinations and chip placement rebuild at about 10 Hz. Marker DOM is in
  `lib/map-markers.ts`, layers in `lib/map-layers.ts`, theme paint in
  `lib/map-theme.ts`, and chip collision culling in `lib/chip-layout.ts`.
- `GlobeView` is lazy-loaded. It draws low-poly aircraft meshes with shared
  geometry and material caches (`lib/globe-meshes.ts`), strobes, a far-zoom LOD
  and projection-based click selection. three-globe disposes the geometry and
  materials of every plane it removes, so the shared ones have a no-op
  `dispose`. On unmount it releases the WebGL context.

### Theming

`lib/themes.ts` has six themes: Midnight, Slate, Daylight, Terminal, Earth and
Neon. Each is one object with the map colors (water, land, border, label), the
panel and board colors, the accent (outbound flights, grouped arcs, focus), the
inbound color and the flag color. `applyTheme` publishes the panel, board and
direction tokens as CSS custom properties on the root element. `index.css`
consumes them: `.hud-panel` takes the panel color and remaps the zinc scale,
and the board's row, dim, rule, hold and descent shades are `color-mix`
derivations of the board tokens. Daylight is the one light theme and also
switches the panels' zinc scale to dark ink.

The 2D map recolors the CARTO vector style per layer type (dark-matter, or
Positron for Daylight) and leaves roads in the style's own colors. Earth uses
dimmed Esri imagery. The globe uses the same land, water and border colors: a
fragment shader in `lib/globe-material.ts` maps the earth texture's luminance
bands to them. Earth's globe is the night-lights photo.

### Demo mode

`VITE_DEMO=1` swaps the live client for `lib/demo.ts`, which
simulates flights to fixed, plausible locations per host.

### Keyboard and accessibility

`lib/shortcuts.ts` handles the global keys. `F`, `L`, `G` and `A` are
ignored while typing, with a modifier held, and on key repeat; `[` and `]` are
ignored while typing. `?` opens the legend like `L`, and the legend lists the
keys. None of them fire inside an open select or a modal dialog. `Esc` always
works. `SceneAnnouncer` provides an off-screen description and a live region
for the selected flight; the boards are listboxes; `prefers-reduced-motion`
turns off orbits and flares.

## Process attribution

On Wireshark 5 (macOS for now), capture runs with `--process-info`: tshark (or
the broker's dumpcap, which then writes pcapng, since plain pcap can't carry
process blocks) tags each packet with `frame.process.pid` and
`frame.process.name`. The flow tracker takes the process from the first packet
that has one, and `lsof` becomes the fallback. `capture.ts` probes
`tshark --version` once at startup and only asks for those fields on 5.x,
because older tshark rejects unknown fields.

Otherwise `process-names.ts` polls `lsof` keyed on `proto:localPort`. The interval is 2 s
when idle. When the flow tracker sees a young unattributed flow, it signals a
miss (sent to the broker as a `boost` message in brokered runs), which triggers
an immediate poll and a 1 s interval for about 6 s. Rows for closed sockets are
kept for 3 s so very short flows can still be attributed, and then expire. Late
attribution emits `updated`, and both views recolor the plane.

## IPv4/IPv6 merging

Once a packet names the host (TLS SNI, HTTP Host or a DNS query name), the flow key becomes
`localIp>host:hostname:port:proto`, so IPv4 and IPv6 flows to the same host become
one flight. Late resolution re-keys the flow and absorbs the duplicate, adding
up the byte counters. The same happens when a second connection to the same
host gets its name: it joins the existing flight. The absorbed connection's
5-tuple keeps pointing at that flight (the newest 64 per flight), so its later
packets, which carry no SNI, still count there. If the OS reuses that local
port for a connection that names a different host, the old pointer is dropped
and the new connection gets its own flight. Hostless IPv6 flows merge
within their `/64`. Until a
hostname resolves, a v4 and v6 pair shows as two flights.

## Reverse DNS

Each new non-LAN flow gets one PTR lookup (at most 32 in flight, answers
cached 30 minutes). The answer is a display label only: it fills `hostname`
when nothing better is known, but it never re-keys or merges a flow and never
marks it DoH, because whoever owns the IP sets its PTR record. A later SNI or
HTTP Host replaces it. The PTR name is kept on the flow (`ptrName`) for the
airport-code step of the pin check.

## Pin check and traceroute

On the tshark backend, `capture.ts` reads `tcp.analysis.initial_rtt` from the
handshake. `geo-check.ts` turns it into a distance limit (about 100 km per ms,
plus 150 km, plus 500 km when home came from an IP lookup). A pin inside the
limit is `ok`. A pin outside it stays where GeoIP put it and is marked
`impossible`; the views draw it dashed with an "est." label. If the SNI or
reverse-DNS name carries an airport code (`airports.ts`) inside the limit, the
pin moves there and is marked `moved`. The flow tracker runs the check again
when the SNI arrives or the PTR lookup resolves. If the home location isn't
known yet (right after startup), the check waits for a later round-trip time.

`noDns` marks an outbound flow whose IP never appeared in a DNS answer and that
shows no SNI or HTTP host within 5 s. Only answers in inbound packets from
port 53 count (mDNS and LLMNR answers can come from anyone on the LAN), after
loopback and multicast traffic is dropped. They are remembered for 24 h, up
to 5,000 addresses. The badge is off for the first 2 minutes after
startup, while the tracker has not yet seen enough DNS traffic.

`beaconMs` marks a flight to a destination that this machine connects to at a
regular interval, and carries the period. The flow tracker notes the start
time of every new outbound 5-tuple under the server name (SNI or HTTP Host;
the IP when there is none) plus the remote port. A connection that joins an
existing flight is still its own start, but starts less than 1 s apart count
as one, so an IPv4 and IPv6 race or a pair of parallel connections does not
hide the rhythm. LAN destinations, port 53 and inbound
flows are skipped. A destination is flagged when its last 5 starts are evenly
spaced: every gap between 5 s and 1 h and within 15% of the median gap, which
becomes the period. The flight that made the fifth start gets the field, and
so does each later flight to that destination. Uneven starts do not clear the
flag at once, so one stray or one missed start does no harm. It clears when a
start arrives more than 6 periods after the last even run. A flight that
already has the field keeps it. The table holds the 2,000 most recently used
destinations with 5 timestamps each, and runs on the tracker's clock, so a
replayed capture gives the same flags. Many legitimate programs poll on a
timer, so the client words this as "regular interval" and nothing stronger.

The client derives its flags from these fields in `lib/flags.ts` (`noDns`,
an impossible or unverified pin from `geoCheck`, and the regular interval
from `beaconMs`). The board, session stats, map chips and flight card all use
those helpers.

A `traceroute` message carries only a flight id. The server looks the IP up in
the flow table, checks it is IPv4, and runs `/usr/sbin/traceroute -n -q 1 -w 1
-m 30` through `execFile` (no shell) with a 40 s timeout, one run at a time. The
flow tracker drops the probes and their ICMP replies so they never become
flights. The button is hidden on Windows and in demo mode.

## Replay and diagnostics

`npm run replay -- session.ndjson --speed 10` (`server/scripts/replay.ts`)
replays recorded `FlightEvent`s over WebSocket without capturing. In the
browser, `store/diagnostics.ts` records WebSocket close codes and lazy-chunk
failures, shown as hints in the top bar; the stethoscope button exports them as
JSON.

## Conventions

- `npm run check` (both tsconfigs, ESLint, vitest) is the gate. CI runs it on
  Linux with Node 24 and Node 22 and on macOS with Node 24, plus `npm run build`, a
  runtime-dependency `npm audit`, the Playwright smoke test and a Docker job
  that captures real traffic in the image (see [TESTING.md](TESTING.md)).
- TypeScript is strict everywhere. `src/types.ts` is the protocol definition
  shared by server and client.
- Frontend imports use the `@/` alias; the server imports `../src/` relatively.
- Pure logic lives in `src/lib` and `server/` modules with unit tests in
  `tests/`; component tests run on happy-dom.
