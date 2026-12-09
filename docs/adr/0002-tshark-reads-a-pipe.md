# ADR 0002: `cat | tshark -r /dev/stdin` instead of `tshark -i -`

Status: accepted (2026-12-05, commit `1dec542`). Code: `startDecoder` in
`server/capture.ts`, `startRawCapture` in `server/capture-raw.ts`.

## Context

In brokered mode the root broker runs `dumpcap -w -` and streams its output
to the unprivileged server over a Unix socket. The server has to dissect that
stream with tshark, as your user.

tshark offers two ways to read a stream:

- `tshark -i -` treats stdin as a capture interface. tshark hands the stream
  to its own dumpcap.
- `tshark -r <file>` reads a capture file, which can be a pipe.

On Wireshark 5 with `--process-info`, dumpcap writes pcapng with process
blocks. With `-i -`, tshark's own dumpcap counted those blocks as packets, and
at the first pause in the stream tshark stopped and exited 0. Brokered capture
died within seconds, and after two quick deaths the supervisor gave up. The
fault reproduced offline by replaying a saved stream with one pause in it.

## Decision

The decoder runs `/bin/sh -c 'cat | exec "$0" "$@"' tshark -r /dev/stdin …`.

- `-r` reads the stream directly, with no second dumpcap in between.
- `-r` refuses Node's stdin, which is a socketpair, so `cat` turns it into a
  real pipe.
- The shell script is a constant. The tshark path and arguments go in as
  `$0` and `$@`, never into the script text.
- The shell runs in its own process group, so stopping the decoder also stops
  `cat`.

The tcpdump backend works differently. macOS libpcap can't read pcap from a
pipe, so the broker runs `tcpdump -i <iface> -Z <user>`: tcpdump opens the
device as root, drops to your user before it parses anything, and its text
output goes over the same socket. The server only splits lines.

## Alternatives considered

- Keep `tshark -i -` and turn off `--process-info` in brokered mode. That
  loses per-packet process names, the main reason to use Wireshark 5.
- Hand the socket to `tshark -r /dev/stdin` without `cat`. tshark refuses a
  socketpair as stdin.

## Consequences

- One extra process (`cat`) per capture instance.
- Live sudo run after the change: 40 s, 187 batches, no errors, clean
  shutdown.
- `tests/decoder-exit.test.ts` covers the decoder's exit path, and
  `tests/tshark-real.test.ts` runs the installed tshark with the production
  field list. Before running it, stop any running server: the test looks for
  leftover `tshark -r /dev/stdin` processes and would find the server's.
