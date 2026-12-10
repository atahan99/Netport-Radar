# Setup

You need Node 22.18 or newer (the server runs as TypeScript on Node's own
type stripping, with no transpiler) and Wireshark, which provides `tshark` and
`dumpcap` (`brew install --cask wireshark` or `brew install wireshark` on
macOS, `apt install tshark` on Debian and Ubuntu). Wireshark 5 is recommended;
4.x works. Without Wireshark the server falls back to `tcpdump`, which guesses
protocols from port numbers and sees no host names.

## Without sudo (recommended)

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

## With sudo

```bash
npm install
npm run build             # as your user, so dist/ is never root-owned
sudo npm run serve        # http://localhost:8080
```

The server starts a small root broker for capture and drops itself to your
user. Read [Limitations](limitations.md) before using this mode.

## Run with Docker (Linux)

The image is for Linux hosts only. Docker Desktop on macOS and Windows runs
containers inside a Linux VM, so the container would capture the VM's traffic.

```bash
docker run -d --name netport-radar --init \
  --network host \
  --cap-drop ALL --cap-add NET_RAW --cap-add NET_ADMIN \
  --read-only --tmpfs /tmp \
  ghcr.io/atahan99/netport-radar:1.0.0
```

Then open http://localhost:8080. `docker logs netport-radar` shows the startup
lines, and `docker rm -f netport-radar` removes it.

`--network host` puts the container in the host's network namespace: it
captures on the host's interfaces and the two servers listen on the host's
`127.0.0.1`, so no port is published. The two capabilities are the only ones
any process in the container can get, and only `dumpcap` has them, as file
capabilities set at build time. Every process runs as uid 1000, including the
small init that `--init` adds as PID 1 to reap capture processes left behind
by a crash.
`--read-only --tmpfs /tmp` leaves `/tmp` as the only writable path.

If a capability is missing the container exits at once and says which flags
to add. Leave out `--security-opt no-new-privileges`: it makes the kernel
ignore `dumpcap`'s file capabilities, and the container exits with a message
about that too. Pass [configuration](#configuration) with `-e`, for example
`-e NETPORT_IFACE=wlan0`. With `-e NETPORT_BIND=0.0.0.0` the tokenized URL for
other devices is printed in `docker logs netport-radar`.

The container shows no process names: every flight has `—` as its process.
The image has no `lsof`, which inside a container would only list the
container's own sockets, and it ships Debian 12's tshark 4.0, which has no
per-packet process info. Traceroute runs in its default UDP mode, the one
that needs no capability.

The image is about 180 MB to pull (790 MB unpacked: Node, Wireshark's
dissectors and the GeoIP database). Release images carry a build provenance
attestation: `gh attestation verify oci://ghcr.io/atahan99/netport-radar:1.0.0
--owner atahan99`. To build it yourself, run `docker build -t netport-radar .`.

## Demo, no capture

```bash
npm install
npm run dev:demo          # simulated flights on http://localhost:5173
```

## Replay a capture file

```bash
npm run build
NETPORT_PCAP=tests/fixtures/example-com.pcap npm run serve
```

This plays a pcap or pcapng file through the same tshark, parser and flow
tracker as a live capture, at the speed it was recorded. It needs tshark but no
capture permission, and under sudo the server drops to your user before it
reads the file. The replay starts when the page connects and plays once.
Flights leave from your current location, the capturing host is taken to be
the address on the most packets, and process names appear only if the file
was recorded with `dumpcap --process-info`.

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

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| "No capture backend available" | Install Wireshark. |
| "Port 8090 is already in use" (or 8080) | `lsof -ti tcp:8090 \| xargs kill` |
| "No capture permission" banner | Set up capture access (see Quick start) or run with sudo. |
| Server exits: "privilege drop failed" | Run `sudo` from your normal account, or set `NETPORT_NO_PRIVDROP=1` (one root process). |
| "dist/ is owned by root" | `sudo chown -R "$USER" dist` |
| `sudo: npm: command not found` (nvm, fnm) | `sudo "$(command -v npm)" run serve` |
| `[security] Root runs …` warning | See [Limitations](limitations.md). |
