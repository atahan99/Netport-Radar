# ADR 0001: a sudo-started root broker next to group-based capture

Status: accepted. Code: `server/index.ts`, `server/priv-broker.ts`,
`server/privdrop.ts`, `server/pcap-socket.ts`, `server/capture-raw.ts`.

## Context

Capturing packets needs access to the capture device. There are two common
ways to get it:

- Group-based capture. On macOS, Wireshark's ChmodBPF helper gives the
  `access_bpf` group read access to `/dev/bpf*`. On Linux, `dumpcap` (and
  `tcpdump`) get `cap_net_raw,cap_net_admin` with `setcap`, usually limited to
  the `wireshark` group. After that one-time setup, capture runs as your user
  and nothing in the tool is root.
- Running the tool with `sudo`. This works on a fresh machine, but a Node
  server that parses hostile packets and serves a WebSocket should not stay
  root.

Many people try a capture tool with `sudo` first, so the tool has to be safe
when started that way.

## Decision

Support both. Without sudo, the server runs inline: one process as your user,
`tshark` (or `tcpdump`) captures and dissects, and `lsof` runs as you.

Under `sudo` on macOS or Linux, `index.ts` does three things while still root:
it creates a root-owned `0700` directory under `/tmp` and listens on a Unix
socket in it, forks `priv-broker.ts`, and sends the broker `init` with the
capturer's absolute path. Then it drops to `SUDO_UID`/`SUDO_GID` and exits if
it is still uid 0 or still holds supplementary groups. The broker keeps the
two jobs that need root: running `dumpcap -w -` (or `tcpdump -Z <user>`) and
polling `lsof`. It never parses packets. Its import graph has no third-party
packages, its `PATH` is fixed to the system directories, and it treats every
message after `init` as untrusted.

## Alternatives considered

- Group-based capture only. It has no root process at all, which is the
  smallest attack surface. It needs setup before the first run, and it
  changes the system (a group with capture rights, or file capabilities on a
  binary) for as long as it stays installed. The Docker image (Linux hosts)
  takes this path: `setcap` on `dumpcap` happens at image build, the
  container runs as uid 1000 with only `NET_RAW` and `NET_ADMIN`, and there
  is no broker.
- Refuse to run as root. Clear, but users who try `sudo` first would either
  give up or reach for `NETPORT_NO_PRIVDROP=1`, which is worse.
- A setuid helper shipped with the project. It would need an installer and
  would leave a root binary on disk after the tool is gone.

## Consequences

What the broker buys:

- Capture works with no setup beyond installing Wireshark.
- `lsof` runs as root, so sockets of system daemons are attributed, not only
  your own. The broker drops other login users' rows before they reach the
  server.
- Process info on macOS with Wireshark 5 (`--process-info`) has been verified
  live through the broker. Inline mode asks for it too; whether
  `access_bpf` alone is enough for it has not been tested.

What it costs:

- Under `sudo`, `npm`, `tsx` and every module `server/index.ts` imports run as
  root until the drop. A compromised dependency gets root at startup.
- Root runs the capturer binary. If that binary or a directory above it is
  writable by a non-root account (Homebrew on Apple Silicon), anything running
  as that account can replace it and get root on the next start. The broker
  warns (`[security]` log lines and a client notice) and keeps capturing.
- More moving parts: the socket handoff in its root-only directory, the IPC
  protocol, and a decoder process per capture instance.

The accepted risks are listed in [SECURITY.md](../../SECURITY.md).
