# Limitations

- Under sudo, `npm` and every module the server imports run as root
  until the privilege drop. Use the no-sudo setup if that matters to you.
- If you see `[security] Root runs …, which a non-root user could replace`,
  the capturer root runs (usually Homebrew's, under `/opt/homebrew`) sits in a
  directory your account can write to. Anything running as you could swap it
  and get root on your next sudo start. Capture continues.
- Process names per packet only work on macOS with Wireshark 5. Elsewhere
  they come from polling `lsof`: connections that close between polls can stay
  unnamed, and UDP port reuse can mislabel a flow.
- The pin check covers TCP on the tshark backend only. Transparent proxies and
  satellite or cellular accelerators answer the handshake locally, which can
  make a correct pin look impossible.
- The "regular interval" flag is a prompt to look and proves nothing by
  itself. Update checks, heartbeats, telemetry and mail sync connect on a
  timer too and get the same flag. It needs 5 connection starts, so at least
  four periods of observation (four hours for an hourly timer), and only sees
  periods between 5 seconds and 1 hour. It misses a program that varies its
  timing by more than 15% and one that keeps a single connection open.
- The Docker image works on Linux hosts only and shows no process names
  (see [Run with Docker](setup.md#run-with-docker-linux)).
- Windows is untested; inline capture only, and no process names (there is no
  `lsof`). The `start`, `serve` and `dev:demo` scripts set environment
  variables in POSIX syntax, so they don't run in cmd or PowerShell as written.

The full list of accepted risks is in [SECURITY.md](../SECURITY.md).
