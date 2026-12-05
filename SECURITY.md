# Security policy

## Reporting a vulnerability

Please report it privately through GitHub's
[private vulnerability reporting](../../security/advisories/new) instead of
opening a public issue. Include the version or commit, your OS and capture mode
(inline or brokered), and steps to reproduce.

Only the latest release and `main` get fixes.

## In scope

- The root broker and privilege drop (`server/priv-broker.ts`, `server/privdrop.ts`,
  `server/broker-protocol.ts`).
- The pcap socket handoff (`server/pcap-socket.ts`).
- The WebSocket gate (origin check on loopback, token beyond it) and the static
  file server (`server/ws.ts`, `server/static.ts`).
- Anything that lets captured traffic or a web page reach root, files outside
  `dist/`, or the live feed without the token.

## Known trade-offs (not bugs)

These are documented in the README under "Known limitations":

- On loopback, clients that send no `Origin` header (local processes) are
  accepted. Other local accounts on a shared machine can read the feed.
- LAN mode (`NETPORT_BIND`) is plain HTTP/WebSocket, with the token in the URL.
- tshark dissects untrusted traffic as your user, without a sandbox.
- Under sudo, `dumpcap`/`tcpdump` are resolved from `PATH` and run as root.
- Under sudo, process names of system daemons (not other login users) are
  attributed and sent to feed clients.
