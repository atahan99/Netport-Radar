# Security policy

## Reporting a vulnerability

Please report it privately through GitHub's
[private vulnerability reporting](../../security/advisories/new) instead of
opening a public issue. Include the version or commit, your OS and capture mode
(inline or brokered, see below), and steps to reproduce.

Only the latest release and `main` get fixes.

## Capture modes

Inline: the server runs as your user, without sudo, after you give your account
capture access (ChmodBPF on macOS, `setcap` or the `wireshark` group on Linux).
One process captures and dissects; nothing is root.

Brokered: started with `sudo` on macOS or Linux. The server forks a root
broker, then drops itself to the invoking user (`SUDO_UID`/`SUDO_GID`). The
broker runs only `dumpcap` (or `tcpdump -Z <you>`) and `lsof`; all parsing
happens in the unprivileged server. See
[ADR 0001](docs/adr/0001-sudo-root-broker.md).

Container: the Docker image (Linux hosts only) is inline mode with the setup
done at image build. Every process runs as uid 1000, `dumpcap` carries
`cap_net_raw,cap_net_admin` as file capabilities, and the container is started
with `--network host --cap-drop ALL --cap-add NET_RAW --cap-add NET_ADMIN`.
There is no root process and no broker.

`sudo NETPORT_NO_PRIVDROP=1` keeps one root process that captures and
dissects as root. It is an explicit opt-out and the server logs a warning.

## In scope

- The root broker and privilege drop (`server/priv-broker.ts`,
  `server/capture-raw.ts`, `server/privdrop.ts`, `server/broker-protocol.ts`).
  The drop exits if `setgid`, `setgroups` or `setuid` fails, and a brokered
  server also exits if it still holds supplementary groups afterwards. The
  broker accepts `init` once, runs only an absolute path named `dumpcap` or
  `tcpdump`, and only switches capture to an interface listed by
  `os.networkInterfaces()`, since dumpcap treats any other name as a file or
  pipe path.
- The pcap socket handoff (`server/pcap-socket.ts`). The socket sits in a
  root-owned `0700` directory under `/tmp`, made before the privilege drop, so
  only root can connect to it. A way for a non-root process to connect is a
  vulnerability.
- The WebSocket gate (origin check on loopback, token beyond it, at most 16
  clients at once) and the static file server (`server/ws.ts`,
  `server/static.ts`).
- The traceroute runner (`server/traceroute.ts`), which a browser can trigger.
- Anything that lets captured traffic or a web page reach root, files outside
  `dist/`, or the live feed without the token.

## Accepted risks

These are known and documented, and reports about them are not treated as
vulnerabilities unless they show a way past the stated limit.

- Under sudo, `npm` and every module that `server/index.ts` imports
  (including `ws`, `geoip-lite`, `maxmind` and `lru-cache`) load and run as
  root until the privilege drop. A compromised dependency gets root at
  startup. Inline mode avoids this.
- Under sudo, root runs the capturer binary. The server resolves `dumpcap`
  (next to `tshark`) or `tcpdump` once, before the drop, from the `PATH` sudo
  passes through. The broker checks the path is absolute and names the right
  binary, sets its own `PATH` to `/usr/sbin:/usr/bin:/sbin:/bin`, and runs that
  same path on every restart. `lsof` runs as `/usr/sbin/lsof` when it exists.
  If the capturer or any directory above it is not owned by root, or is group
  or world writable, the broker logs `[security]` lines and the toolbar shows a
  warning icon that opens the details; capture continues. This is the normal case for Homebrew on
  Apple Silicon, where `/opt/homebrew` belongs to your account. The adversary
  is code already running as your account: it could replace the binary and get
  root the next time you start the tool with sudo. Inline mode has no root
  process to attack.
- On loopback, clients that send no `Origin` header (local processes) are
  accepted. Other local accounts on a shared machine can read the feed.
- Any local process, including one owned by another account on the machine,
  can hold all 16 WebSocket slots and lock the browser out. Loopback needs no
  token, so this is the same trust boundary as reading the feed; the cap keeps
  it a lockout instead of a memory exhaustion.
- LAN mode (`NETPORT_BIND`) is plain HTTP/WebSocket, with the token in the URL.
  Use it on networks you trust, or put a TLS proxy in front.
- tshark dissects untrusted traffic as your user, without a sandbox. A
  dissector bug can't reach root, but it runs with your account's rights.
- The container shares the host's network namespace (`--network host`) and
  has `NET_RAW` and `NET_ADMIN` in its bounding set. Host networking means it
  can reach everything the host can, including services on the host's
  loopback. The two capabilities allow raw sockets and interface changes such
  as promiscuous mode, addresses and routes. Only `dumpcap` can use them: it
  is the one binary with file capabilities, nothing in the image is setuid, and
  uid 1000 cannot set capabilities on other files. tshark still dissects
  untrusted traffic without a sandbox, as uid 1000 with no effective
  capabilities. A dissector bug that gave code execution could run `dumpcap`
  to capture, but could not get the capabilities for its own code, and with
  `--read-only` it cannot change the image's files. Starting the container
  with `--privileged`, as root, or with more capabilities removes these limits.
- Under sudo, the unprivileged server receives every packet on the interface,
  whoever sent it. The broker drops other login users' rows from its `lsof`
  table, but on macOS with Wireshark 5 each packet also carries its process
  (`--process-info`), so other users' process names can still reach feed
  clients. System daemons and your own processes are attributed either way.
