# ADR 0003: the server owns facts, the client owns animation

Status: accepted. Code: `server/flow-tracker.ts`, `server/ws.ts`,
`src/types.ts`, `src/lib/live.ts`, `src/lib/live-state.ts`.

## Context

A flight has two kinds of state. Facts come from packets: the 5-tuple, the
phase (`taxi`, `cruise`, `hold`, `descent`, `landed`), byte counters, host
name, process, pin. Animation is where the plane is drawn along its arc at
this frame. Facts change a few times per second per flow; animation changes
every frame.

Browsers disconnect: a laptop sleeps, a tab reloads, the server restarts or
switches interface. A WebSocket can also fall behind on a busy machine.

## Decision

- The server owns facts and nothing else. `FlowTracker` runs the phase
  machine and emits `FlightEvent`s: `opened`, `updated` (only the changed
  fields), `phase`, `closed`, `hostname`. `WsHub` batches them every 100 ms.
- The client owns animation. `arcProgress` is computed on the client from the
  phase and the time spent in it. The server sends it as 0 and never updates
  it.
- Every connect starts with `init`: a snapshot of every open flight from
  `FlowTracker.snapshot()`. The client replaces its flight list with it;
  `init` is authoritative. A client that misses a message because it fell
  behind gets a fresh `init` once it has drained.
- By default nothing about flights is written to disk. The session log is an in-memory
  NDJSON buffer (200,000 lines, then the oldest half is dropped), written to
  a file only when `NETPORT_SESSION_LOG` names a directory. The browser keeps
  filter settings in `sessionStorage`, not flights.

## Alternatives considered

- Server-computed positions. Sending every plane's position each frame
  would multiply the feed by the frame rate, and the client would still have
  to smooth between updates.
- Event log with client replay from the start. A reconnecting client would
  need the whole history, and a skipped event would leave a flight that never
  lands.
- A database for flows. It would put a record of every host you talked to on
  disk by default.

## Consequences

- Reconnect and server restart are handled by one path. Flight ids repeat
  after a server restart, so the client matches flights by id and start time.
- Backpressure is simple: past 1 MB buffered the hub skips a client's
  messages and marks it for a fresh `init`; past 8 MB it disconnects it.
- Two browsers can draw the same plane at slightly different points on its
  arc. Nothing depends on them agreeing.
- Exported sessions and replay (`npm run replay`) carry events, not
  positions, so replay animates the same way as live capture.
