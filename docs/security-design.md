# Security design

## Threat model

The tool sees every host you talk to and parses traffic other people control.
It treats these as hostile:

- Packets on the wire. Protocol dissectors have a long CVE history, so they
  never run as root.
- Web pages in your browser. Browsers don't apply CORS to WebSockets, so any
  site could try to open the loopback feed.
- Local processes. Any process on the machine can connect to loopback.
- Your LAN, if you turn on remote viewing.

## Privileges under sudo

| Process | Runs as | Does |
| --- | --- | --- |
| broker | root | starts the capturer, polls `/usr/sbin/lsof` |
| `dumpcap` | root | writes raw pcap, parses nothing |
| `tshark -r /dev/stdin` | you | all protocol dissection |
| server | you | flow tracker, WebSocket and HTTP servers |

With the tcpdump backend, `tcpdump -Z <you>` opens the device as root and drops
to your user before it parses anything.

- The pcap stream goes over a Unix socket in a root-owned `0700` directory
  that the server creates before it drops privileges. Only root can connect
  to it, and your processes can't redirect root's connection.
- The privilege drop fails closed: if `setgid`, `setgroups` or `setuid`
  fails, or the process is still uid 0 or still has supplementary groups, the
  server exits.
- After the drop the broker treats the server as untrusted. It accepts `init`
  once, takes the `-Z` user from its own `SUDO_USER`, and only switches to
  interfaces that exist.
- The broker never looks binaries up in `PATH`. The capturer's absolute path
  is resolved once before the drop and reused on every restart.
- The broker loads Node built-ins and project files only, and a unit test
  fails if a third-party package enters its import graph.
- If the capturer or a directory above it could be replaced by a non-root
  account, the broker logs a `[security]` warning and the toolbar shows a
  warning icon that opens the details.
- CI runs this path for real. The Docker job starts the server as root with
  the broker, waits for a request to show up as a flight, and fails if any
  process other than the broker and `dumpcap` is root.

The [Docker image](setup.md#run-with-docker-linux) has no root process and no broker.

## Network exposure

- Both servers bind `127.0.0.1`. The WebSocket accepts only localhost browser
  origins, so a website you visit can't read the feed.
- `NETPORT_BIND=0.0.0.0` opens the dashboard to your LAN and requires a token
  on every WebSocket connection: 128 random bits, new on every start,
  compared in constant time.
- At most 16 WebSocket clients. Inbound frames are capped at 4 KB and must
  match one of three message shapes (export, interface switch, traceroute),
  each rate-limited.
- A traceroute request carries a flight id, never an address. The server
  takes the IP from its own flow table and runs `traceroute` without a shell.
- The static server only serves files indexed from `dist/` at startup. Any
  other path, `..` included, gets `index.html`. Responses forbid framing
  (`X-Frame-Options: DENY`, `frame-ancestors 'none'`).

## What leaves the machine

- A geolocation lookup of your public IP over HTTPS at startup and after an
  interface switch (`ipapi.co`, falling back to `api.ipify.org` plus the
  local GeoIP database). Set `NETPORT_HOME_LAT` and `NETPORT_HOME_LNG` to
  skip it.
- Reverse DNS lookups for remote IPs, at most 32 at a time.
- Traceroute probes, only when you click Traceroute on a flight card.
- Map tiles from CARTO, and Esri imagery for the Earth theme, requested by
  the browser.

Session logs stay in memory unless you set `NETPORT_SESSION_LOG=<dir>`.
[SECURITY.md](../SECURITY.md) lists what is in scope and the accepted risks.
