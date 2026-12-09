// netport-radar — shared types. Single source of truth, imported everywhere.

// taxi: waiting for DNS (max 2s), at home airport · cruise: data flowing along
// the arc · hold: idle >5s near destination · descent: FIN/RST · landed: closed.
// Shared by the server (bind) and the client (connect).
export const WS_PORT = 8090;
// Bump when a ServerMessage changes shape: a page built for another version warns.
// A new optional Flight field is not a bump: an older page skips it.
export const PROTOCOL_VERSION = 1;

export const FLIGHT_PHASES = ['taxi', 'cruise', 'hold', 'descent', 'landed'] as const;
export type FlightPhase = (typeof FLIGHT_PHASES)[number];

export const AIRCRAFT_TYPES = [
  'widebody',
  'narrowbody',
  'cargo',
  'helicopter',
  'privatejet',
  'satellite',
  'drone',
  'ambulance',
  'stealth',
  'broadcast',
] as const;
export type AircraftType = (typeof AIRCRAFT_TYPES)[number];

export type DetectedProtocol =
  | 'HTTPS'
  | 'HTTP'
  | 'TCP'
  | 'UDP'
  | 'ICMP'
  | 'ICMPv6'
  | 'DNS'
  | 'mDNS'
  | 'LLMNR'
  | 'DoT'
  | 'DoH'
  | 'DoQ'
  | 'QUIC'
  | 'WireGuard'
  | 'OpenVPN'
  | 'IKEv2'
  | 'IPSec-ESP'
  | 'L2TP'
  | 'PPTP'
  | 'GRE'
  | 'VXLAN'
  | 'Geneve'
  | 'SSH'
  | 'Tor'
  | 'RTMP'
  | 'RTP'
  | 'RTSP'
  | 'SRT'
  | 'WebRTC'
  | 'Steam'
  | 'EAC'
  | 'BattleNet'
  | 'XMPP'
  | 'MQTT'
  | 'Unknown';

export type HomeSource = 'env' | 'lookup' | 'fallback';

export interface HomeAirport {
  id: string; // 'primary' | 'vpn-1' | 'vpn-2'
  label: string; // e.g. "Istanbul, TR"
  lat: number;
  lng: number;
  ip: string;
  isVpn: boolean;
  source?: HomeSource;
}

export interface Flight {
  // Identity
  id: string; // e.g. "CHR-4F2A"
  process: string; // normalized e.g. "chrome"
  processRaw: string; // raw OS name e.g. "Google Chrome Helper"
  pid: number;

  // Network
  protocol: string; // raw: TCP/UDP/ICMP
  detectedProtocol: DetectedProtocol;
  port: number; // remote port
  srcIp: string;
  dstIp: string;
  srcPort: number;
  dstPort: number;
  isIPv6: boolean;

  // Geography
  homeAirportId: string;
  dstLat: number;
  dstLng: number;
  country: string; // ISO e.g. "US"
  countryFlag: string; // e.g. "🇺🇸"
  geoConfidence: 'city' | 'country' | 'none'; // city=accurate, country=centroid guess, none=unknown shelf
  city: string;
  org: string;
  asn: string;
  hostname: string; // may be IP string before DNS resolves
  rttMs?: number;
  geoCheck?: 'ok' | 'moved' | 'impossible';
  geoLat?: number;
  geoLng?: number;
  geoCity?: string;
  geoCountry?: string; // GeoIP's country, kept when the pin moved to an airport
  noDns?: boolean;
  beaconMs?: number; // connections to this destination start at this regular interval
  sni?: string;

  // Classification
  aircraftType: AircraftType;
  phase: FlightPhase;
  liveryColor: string; // hex

  // Metrics
  bytesTotal: number;
  bytesTx: number;
  bytesRx: number;
  bytesPerSec: number;
  packetsTotal: number;
  durationMs: number;
  arcProgress: number; // 0.0–1.0

  // Meta
  direction: 'outbound' | 'inbound';
  isLan: boolean;
  startedAt: number;
  landedAt?: number; // Date.now() when the flight closed (for the board linger)
}

// ── WebSocket protocol (server → client only) ──────────────────────────────

export interface BackendInfo {
  capture: 'tshark' | 'tcpdump' | 'none';
  dpiMode: 'full' | 'port-based';
  iface: string;
  interfaces: string[];
}

// Capture health, counted by the server since it started. No kernel drop counts:
// the capture pipeline does not expose them.
export interface CaptureStats {
  packetsPerSec: number;
  lastPacketAgoMs: number | null; // null: no packet yet
  rejectedLines: number; // decoder lines the parser could not use
  flows: number; // flow table size, closed flows included until they expire
  maxFlows: number;
  tableFull: number; // new flows that found the table full (one flow evicted, or the new one dropped)
  restarts: number; // capture process restarts and deaths
  wsSkipped: number; // messages not sent to clients that were too far behind
}

export type FlightEvent =
  | { event: 'opened'; flight: Flight }
  | { event: 'updated'; id: string; patch: Partial<Flight> }
  | { event: 'phase'; id: string; phase: FlightPhase }
  | { event: 'closed'; id: string; bytesTotal: number; durationMs: number }
  | { event: 'hostname'; id: string; hostname: string; sni?: string };

export type ServerMessage =
  // init is authoritative: the client replaces its flight list with `flights`
  // (every open flow), so reconnects and server restarts never leave stale or
  // duplicate flights behind.
  | { type: 'init'; protocol: number; homeAirports: HomeAirport[]; backend: BackendInfo; flights: Flight[] }
  | { type: 'stats'; stats: CaptureStats }
  | { type: 'batch'; events: FlightEvent[] }
  | { type: 'home_update'; homeAirports: HomeAirport[] }
  | { type: 'reset' }
  | { type: 'log'; ndjson: string }
  | { type: 'traceroute_result'; id: string; hops: { n: number; ip?: string; ms?: number }[]; error?: string }
  | { type: 'error'; code: string; message: string };

// Client → server control: interface switching and log export.
export type ClientMessage =
  | { type: 'switch_iface'; iface: string }
  | { type: 'export' }
  | { type: 'traceroute'; id: string };

