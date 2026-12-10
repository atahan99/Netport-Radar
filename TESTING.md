# Testing

## Automated

CI (`.github/workflows/ci.yml`) runs three check jobs on every push to `main`
and every pull request:

- `check`: Linux, Node 24, with a real tshark installed. Runs `npm run check`,
  `npm run build`, a coverage table in the job summary (no threshold) and
  `npm audit --omit=dev --audit-level=high`.
- `check-node22`: Linux, Node 22 (the oldest supported), `npm run check`.
- `check-macos`: macOS, Node 24, `npm run check` (no tshark, so the real
  tshark test skips itself).

A fourth job, `smoke`, runs the Playwright test. A fifth, `docker`, builds the
image, checks that it refuses to start without its capabilities, starts it
with the documented flags, checks that every process is uid 1000, and waits
for a request made by the runner to appear in the WebSocket feed. It then runs
the image as root with `SUDO_UID`, `SUDO_GID` and `SUDO_USER` set, which is
the sudo path: a request must appear in the feed through the broker, with
`dumpcap` and the broker as uid 0 and `tshark` and the server as uid 1000, and
the job fails if any other process is root. It is not a required check.
`release.yml` publishes the image on a version tag. CodeQL runs in its own
workflow (`codeql.yml`) on pushes, pull requests and weekly. Actions are pinned
to commit SHAs.

Locally:

```bash
npm run check                 # tsc (app + server), eslint, vitest
npx vitest run --coverage     # server/ and src/lib/ coverage
npm audit --omit=dev          # runtime dependencies (CI fails on high/critical)
npm run test:e2e              # browser smoke test (demo mode, headless Chromium)
```

`npm run check` runs 393 tests in 50 files. On the server side they cover:

- the capture parsers, on fixture strings, so CI needs no capture tools
- the flow tracker's phase machine, parallel-connection merging, snapshot and
  regular-interval rule, on an injected clock
- the pin check, the airport codes and the traceroute output parser
- the capture supervisor and its 30 s retry
- the privilege drop's fail-closed checks, the broker's `init` validation,
  `binaryTrust` and the rule that the broker loads no third-party package
- the pcap socket's stream handoff and directory mode
- the WebSocket hub's origin/token gate, 16-client cap, `export_busy` reply,
  `init` protocol version, `stats` broadcast and inbound validation
- the control-message handler's rate limits and replies, and the static
  server's path confinement
- the `lsof` parser and retention, and the default-route notice decision

On the client side they cover the live client's reconnect and `init` handling
against a fake WebSocket (including a protocol version mismatch and `stats`),
the themes and the keyboard shortcuts. A globe test checks that shared plane
geometry and materials survive three-globe's `dispose`. The board, flight
card, filter panel, filter chips, session stats (with the Capture block) and
scene announcer have component tests on happy-dom. The map and globe views and
the process wiring in `server/index.ts` are checked live instead (below).

`tests/replay.test.ts` is the end-to-end test: `tests/fixtures/example-com.pcap`
(44 packets, one HTTPS and one HTTP request to example.com, recorded inside a
container so it holds no personal traffic) goes through the real tshark, the
parser and the flow tracker on the capture's own clock. It checks the DNS,
HTTPS and HTTP flights and that two runs give the same events. It is skipped
where tshark is missing. `npm run bench` repeats that capture to 500,000
packets and times the tracker alone: about 2 million packets a second on an
Apple M-series laptop.

## Live checks

### Servers and the WebSocket feed

```bash
lsof -iTCP:8080 -sTCP:LISTEN -P -n
lsof -iTCP:8090 -sTCP:LISTEN -P -n
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/
node --input-type=module -e "
import WebSocket from 'ws';
const ws = new WebSocket('ws://127.0.0.1:8090', { headers: { Origin: 'http://127.0.0.1:8080' } });
let n = {};
ws.on('message', (d) => { const m = JSON.parse(d); n[m.type] = (n[m.type] ?? 0) + 1; });
setTimeout(() => { console.log(JSON.stringify(n)); ws.close(); process.exit(0); }, 5000);
"
```

### Hardening

```bash
# A malformed frame must be dropped; the server keeps running.
node -e 'const W=require("ws");const w=new W("ws://127.0.0.1:8090");w.on("open",()=>{w.send("null");setTimeout(()=>process.exit(0),500)})'
lsof -ti tcp:8090 -sTCP:LISTEN

# Paths outside dist/ never reach the filesystem: any path not indexed from
# dist/ at startup gets index.html (200), so this prints <!doctype html>.
curl -s --path-as-is http://127.0.0.1:8080/../../etc/passwd | head -c 15; echo

# Responses forbid framing.
curl -sI http://127.0.0.1:8080/ | grep -iE "x-frame-options|content-security-policy"
```

### Privilege paths

| Mode | Command | Expected process tree |
| --- | --- | --- |
| Inline | `npm run server` (with ChmodBPF/`setcap`) | One process as your user; `tshark` and `lsof` run as you |
| Brokered | `npm run build && sudo npm run serve` | Server and `tshark -r /dev/stdin` as you; broker, `dumpcap` and `lsof` as root |
| Brokered, tcpdump | `sudo NETPORT_BACKEND=tcpdump npm run serve` | `tcpdump -i <if> -Z <you>` running as you after the drop |
| No drop | `sudo NETPORT_NO_PRIVDROP=1 npm run serve` | One root process (explicit opt-out) |

```bash
ps -axo user,pid,ppid,command | grep -E "server/index.ts|priv-broker|dumpcap|tshark|tcpdump" | grep -v grep
```

A brokered start logs `[security] dropped to uid=…` and `[security] effective
uid=…` with a non-zero uid. If the drop fails, the server exits. If the
capturer root runs, or a directory above it, is not root-owned or is group or
world writable (Homebrew on Apple Silicon), the log also shows `[security] Root
runs <path>, which a non-root user could replace` and the toolbar shows a
warning icon that opens the Warnings tab; capture keeps running. On SIGINT the
broker and capture processes must exit and the socket directory
(`/tmp/netport-*`) must be removed.

### Docker image

On a Linux host this captures the host's traffic. On Docker Desktop (macOS,
Windows) it captures the Docker VM's, which is still enough to check the
mechanics; reach the servers with `docker exec`, since the VM's loopback is
not the Mac's.

```bash
docker build -t netport-radar:dev .

# Must exit 1 and name the missing flags.
docker run --rm --network host --cap-drop ALL netport-radar:dev

docker run -d --name radar --init --network host \
  --cap-drop ALL --cap-add NET_RAW --cap-add NET_ADMIN \
  --read-only --tmpfs /tmp netport-radar:dev

docker top radar -eo uid,pid,args          # every UID is 1000
docker exec radar grep -E 'Cap(Eff|Bnd)' /proc/1/status   # CapBnd ends in 3000

# Waits for init, then for a flight to example.com.
docker exec -i -w /app radar node --input-type=module - < docker/smoke.mjs &
curl -s -o /dev/null https://example.com   # on Docker Desktop: docker exec radar node -e "fetch('https://example.com')"
wait

docker stop radar && docker rm radar       # stops within a second, exit code 0
```

### Process attribution

`lookupProcess` keys on `TCP|UDP:localPort`. The `lsof` poll runs every 2 s when
idle and every 1 s, plus an immediate debounced poll, while a young flow is
unattributed (`noteLookupMiss`, sent as a `boost` message to the broker in
brokered runs). Rows for closed sockets are kept for `PROCESS_RETAIN_MS` (3 s) so
short flows such as a burst of `curl` requests still resolve, then they expire.
UDP ephemeral port reuse and unprivileged `lsof` (your own sockets only) are
known limits.

On macOS with Wireshark 5, the startup log shows `process-info=on`. Run
`curl -s https://example.com >/dev/null` a few times: each short flight should
show `curl`, which the `lsof` poll alone often misses. `tests/tshark-real.test.ts`
runs the installed tshark with the production field list (it's skipped when
tshark isn't installed; CI installs it). Stop any running server first: the
test checks for leftover `tshark -r /dev/stdin` processes and finds the server's.

### Pin check and traceroute

Open a few CDN-heavy sites (Instagram, Amazon). A flight whose server name
carries an airport code (`sof2.fbcdn.net`, `fra60.cloudfront.net`) should sit
at that airport, and its card should say the name points there. Pins the
round-trip time rules out stay dashed with "est.". Click Traceroute on a card:
hops should appear within 40 s, and no probe flights should show up on the map.

### Self-noise

The geolocation hosts (`ipapi.co`, `api.ipify.org`) are resolved into
`selfProbeIps` around each home lookup, and their traffic is dropped for about
10 s afterwards. ipapi.co shares Cloudflare anycast IPs, so a permanent filter
would hide unrelated sites. The flow tracker also drops
loopback, multicast, and `*.in-addr.arpa` / `*.ip6.arpa` PTR lookups.

### Browser

`npm run test:e2e` runs the Playwright smoke test (also in CI): map, board,
toolbar, legend, flight card and the 3D globe in demo mode. To reuse an
existing Chromium instead of downloading one, set `PW_CHROMIUM_PATH`.

For manual checks, run `npm run dev:demo`, or `npm run dev` with a live server, and check the views
in a browser at desktop and phone widths (375 px). A browser tab in the
background throttles `requestAnimationFrame`, so check animation and throughput
numbers in a foreground tab.
