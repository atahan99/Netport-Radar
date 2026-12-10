# Features

- 2D map (MapLibre) and 3D globe (three.js) in six themes: Midnight, Slate,
  Daylight, Terminal, Earth and Neon. A theme sets the map, the panels, the
  board and the direction colours together. Earth uses satellite imagery in 2D
  and the globe's city lights in 3D.
- Departures and Arrivals boards, a Log tab with every connection, and a
  flight card with host, process, bytes, the pin check and on-demand
  traceroute (macOS and Linux).
- Security flags: "no DNS seen" for a connection to an IP that no DNS answer
  mentioned, dashed "est." pins the round-trip time rules out, and "regular
  interval" with the period. Flagged flights show as SECURITY CHECK rows on
  the board and are marked on the map and in session stats.
- Grouped view: one arc per destination country instead of a plane per
  connection.
- Filters for protocol family, LAN, IPv6, DNS traffic, direction and country,
  plus search.
- Session stats with running totals and a country summary, collapsed to one
  line by default. "Where it goes" ranks the companies receiving your traffic
  (needs `NETPORT_MMDB_ASN`). A Capture block shows packets per second, the
  time since the last packet and the flow table size, and warns about a
  stalled capture, a full flow table or capture restarts.
- A toolbar warning icon that opens a Warnings tab in the info card, shown
  when root runs a replaceable capture binary or the page was built for
  another protocol version than the server's. A notice appears when the
  default route moves off the captured interface.
- Screen-reader support and `prefers-reduced-motion`.
- Session log and diagnostics export, and replay of recorded sessions
  (`npm run replay -- session.ndjson`, with `--speed` and `--loop`).

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `F` | Filters |
| `L` or `?` | Legend, which lists these shortcuts |
| `G` | Switch between 2D and 3D |
| `A` | Group by country |
| `[` / `]` | Previous / next flight |
| `Esc` | Close the open panel, or clear the selection |
