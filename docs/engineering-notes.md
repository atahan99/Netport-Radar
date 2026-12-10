# Engineering notes

- RTT-bounded pin check. On the tshark backend, the TCP handshake time caps
  how far a server can be: about 100 km per millisecond of round trip, plus a
  margin. A GeoIP pin beyond that is drawn dashed with "est." and the card
  says the location is unverified.
- CDN airport codes. CDNs name servers after airports (`fra60.cloudfront.net`,
  `sof2.fbcdn.net`). If the SNI or reverse-DNS name carries one of 55 codes
  and it fits the RTT bound, the pin moves to that airport.
- Regular-interval detection. The tracker notes when each new connection to
  a destination starts and flags the destination when its last 5 starts are
  evenly spaced. Starts less than a second apart count as one, so an IPv4 and
  IPv6 race does not hide the rhythm.
- Process attribution. With Wireshark 5 on macOS each packet carries its
  process (`--process-info`). Elsewhere `lsof` is polled every 2 s, every 1 s
  for a few seconds after an unattributed flow appears, and closed sockets are
  remembered for 3 s so short connections still get a name.
- One flight per host. Once a packet names the host, IPv4 and IPv6
  connections to it and parallel connections merge into one flight, and their
  byte counters add up.
- Bounded memory under floods. At most 4,000 flows; when full, the most idle
  flow is evicted, with a per-tick budget that gives outbound flows four times
  the share of inbound ones, since inbound source addresses can be spoofed.
  tshark resets its dissector state every 500,000 packets.
- Backpressure for slow clients. A WebSocket client more than 1 MB behind
  skips messages and gets a fresh snapshot once it catches up; past 8 MB it is
  disconnected.
- Deterministic replay. The tracker runs on packet timestamps, so a test
  feeds a recorded capture through the real tshark twice and requires the
  same events both times. `npm run bench` times the tracker alone at about
  2 million packets a second on an Apple M-series laptop.

## Design decisions

- The parser accepts both spellings of a boolean. Wireshark 5 prints `True`
  and `False` in `-T fields` output where older versions print `1` and `0`,
  and a parser that only knows `1` never sees a FIN or RST, so no flow ever
  closes. A CI test runs the real tshark against the production field list.
- The decoder runs `cat | tshark -r /dev/stdin`. The usual `tshark -i -`
  hands stdin to its own dumpcap, which on Wireshark 5 counts the
  process-info blocks as packets and stops at the first pause in the stream
  ([ADR 0002](adr/0002-tshark-reads-a-pipe.md)).
- Impossible pins stay where GeoIP put them and are flagged. Moving one to
  the farthest possible point toward GeoIP's guess put Netflix in Greenland,
  because a round-trip time bounds distance and says nothing about direction
  ([design](design/0002-pin-placement.md)).
- Reverse DNS is a display label only. A PTR record is set by whoever owns
  the IP, so the remote party controls it. It never merges flights or marks a
  flow as DoH, and SNI replaces it.

More in [docs/adr/](adr/) and [docs/design/](design/).
