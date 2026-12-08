# Testing

## Automated

```bash
npm run check                 # tsc (app + server), eslint, vitest
npx vitest run --coverage     # server/ and src/lib/ coverage
npm audit --omit=dev          # runtime dependencies (CI fails on high/critical)
npm run test:e2e              # browser smoke test (demo mode, headless Chromium)
```

The unit tests cover the capture parsers (fixture strings, so CI needs no capture
tools), the flow tracker's phase machine, parallel-connection merging and
snapshot, the pin check and airport codes, the traceroute output parser, the
capture supervisor and its 30 s retry, the privilege drop's fail-closed checks,
the WebSocket hub's origin/token gate, 16-client cap, `export_busy` reply and
inbound validation, the static server's path confinement, the pcap socket's
nonce check, the `lsof` parser and retention, and the live client's reconnect
and init handling against a fake WebSocket. A globe test checks that shared
plane geometry and materials survive three-globe's `dispose`. The board, flight
card, filter panel, filter chips and scene announcer have component tests on
happy-dom. The map and globe views and the process wiring in `server/index.ts`
are checked live instead (below).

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

# Paths outside dist/ must return 404.
curl -s --path-as-is -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/../../etc/passwd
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
uid=…` with a non-zero uid. If the drop fails, the server exits. On SIGINT the
broker and capture processes must exit and the socket directory must be removed.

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
