# Changelog

Notable changes. Versions follow [semver](https://semver.org/); dates are UTC.

## Unreleased

### Added
- Wireshark 5 support: on macOS, capture runs with `--process-info`, so each
  packet carries its process and short-lived connections get attributed. `lsof`
  stays the fallback.
- The startup log shows the tshark version and whether process info is on.
- A test that runs the installed tshark with the production field list. CI
  installs tshark for it.
- Grouped view (one arc per destination country), session stats panel, Log tab
  and the Night theme (#23 to #26).
- `SECURITY.md`, this changelog, and `engines.node` (>= 22).

### Fixed
- TCP FIN/RST were never detected on the tshark backend, because tshark prints
  booleans as `True`/`False`. Flights now land when the connection closes
  instead of waiting for the idle timeout.
- `ws` bumped past GHSA-37g9-w4hg-h9qr (memory exhaustion via ping flood).
- DoT over TLS on port 853 was always labelled DoH.
- Callsign generation lost precision after ~3.4M flows and kept every id in a
  set that never shrank.
- A hung `lsof` could stop process attribution for good; it now times out.
- Phones and tablets: the top bar no longer hides controls off-screen or covers
  the radar.
- Accessibility: the radar honours reduced motion, focus rings are visible on
  the sheet close button and boards, and the reconnect overlay takes focus.

### Changed
- CI runs on Node 24.
- The WebSocket port is defined once and shared by server and client.

## 0.3.1 and earlier

See the [releases](../../releases) and tags `v0.1.0` to `v0.3.1` (2026-11-06).
