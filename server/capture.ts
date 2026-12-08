// server/capture.ts
// netport-radar capture backend. Priority: tshark (full dissection) → tcpdump
// (port-based) → none (the UI shows install instructions). Dissection runs
// locally — nothing leaves the machine.

import { spawn, execSync, execFileSync, type ChildProcess } from 'child_process';
import { existsSync } from 'fs';
import { dirname, join } from 'path';
import type { Readable } from 'stream';
import * as os from 'os';
import * as dns from 'dns/promises';
import geoip from 'geoip-lite';
import { open as openMmdb, type Reader, type CityResponse, type AsnResponse } from 'maxmind';
import { LRUCache } from 'lru-cache';
import type { DetectedProtocol, HomeAirport } from '../src/types';
import { greatCircleKm } from '../src/lib/interpolate';
import { WS_PORT } from './config';
import { resolveDropTarget } from './privdrop';

// Our own WS feed must never be captured as traffic.
const CAPTURE_FILTER = `not port ${WS_PORT}`;

export type CaptureBackend = 'tshark' | 'tcpdump' | 'none';

export interface RawPacket {
  srcIp: string;
  dstIp: string;
  srcPort: number;
  dstPort: number;
  protocol: string; // raw transport: TCP/UDP/ICMP
  detectedProtocol: DetectedProtocol;
  length: number;
  direction: 'outbound' | 'inbound';
  isIPv6: boolean;
  host?: string; // SNI / HTTP Host / DNS query name when visible (tshark)
  tcpFin?: boolean;
  tcpRst?: boolean;
  pid?: number; // per-packet process (Wireshark 5 --process-info)
  procName?: string;
  rttMs?: number; // TCP handshake RTT (tcp.analysis.initial_rtt, seconds → ms)
  dnsAnswers?: string[]; // A/AAAA addresses in a DNS response
}

// ── tshark path: prefer PATH (Homebrew), fall back to the Wireshark.app binary ──
const APP_TSHARK = '/Applications/Wireshark.app/Contents/MacOS/tshark';

export function tsharkPath(): string {
  try {
    execSync('command -v tshark', { stdio: 'ignore' });
    return 'tshark';
  } catch {
    /* not on PATH */
  }
  if (existsSync(APP_TSHARK)) return APP_TSHARK;
  return 'tshark';
}

// Absolute path a bare command name resolves to (for the boot log), or the
// name itself if it can't be resolved (Windows, not installed).
export function resolvedPath(cmd: string): string {
  if (cmd.includes('/') || process.platform === 'win32') return cmd;
  try {
    return execSync(`command -v ${cmd}`, { encoding: 'utf8' }).trim() || cmd;
  } catch {
    return cmd;
  }
}

// dumpcap ships next to tshark (Wireshark's capture-only helper, no dissectors).
export function dumpcapPath(): string {
  const t = tsharkPath();
  return t === 'tshark' ? 'dumpcap' : join(dirname(t), 'dumpcap');
}

// ── tshark version ─────────────────────────────────────────────────────────
// `tshark --version` first line: "TShark (Wireshark) 5.0.0 (v5.0.0-0-g…)".
export function parseTsharkVersion(out: string): { major: number; minor: number } | null {
  const m = /TShark \(Wireshark\) (\d+)\.(\d+)/.exec(out);
  return m ? { major: Number(m[1]), minor: Number(m[2]) } : null;
}

// Under sudo the version probe runs as the invoking user: tshark is the dissector
// the privilege split keeps away from root, even for --version.
export function versionProbeIds(): { uid?: number; gid?: number } {
  const t = resolveDropTarget();
  return t ? { uid: t.uid, gid: t.gid } : {};
}

let versionCache: string | null | undefined;
// Raw `--version` output, or null when tshark is missing. Probed once per process.
export function tsharkVersionText(): string | null {
  if (versionCache !== undefined) return versionCache;
  try {
    versionCache = execFileSync(tsharkPath(), ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      ...versionProbeIds(),
    });
  } catch {
    versionCache = null;
  }
  return versionCache;
}

// Wireshark 5 tags packets with the owning process (frame.process.*).
// shortcut: enabled on macOS only (verified via PKTAP); Linux/Windows unverified, enable after a live test there.
export function processInfoSupported(): boolean {
  if (process.platform !== 'darwin') return false;
  const v = parseTsharkVersion(tsharkVersionText() ?? '');
  return v !== null && v.major >= 5;
}

// ── Backend auto-detect ────────────────────────────────────────────────────
export function detectBackend(): CaptureBackend {
  // Force a specific backend (testing the tcpdump path on a tshark machine,
  // and the parser fixtures).
  const override = process.env.NETPORT_BACKEND;
  if (override === 'tshark' || override === 'tcpdump') return override;
  if (tsharkVersionText() !== null) return 'tshark';
  if (os.platform() !== 'win32') {
    try {
      execSync('tcpdump --version', { stdio: 'ignore' });
      return 'tcpdump';
    } catch {
      /* no tcpdump */
    }
  }
  return 'none';
}

// ── tshark — full DPI via the dissector stack ──────────────────────────────
// Tab-separated fields (-T fields) stream one line per packet — robust + fast.
const TSHARK_FIELDS = [
  'ip.src',
  'ip.dst',
  'ipv6.src',
  'ipv6.dst',
  'tcp.srcport',
  'tcp.dstport',
  'udp.srcport',
  'udp.dstport',
  'frame.protocols',
  'frame.len',
  'tls.handshake.extensions_server_name',
  'dns.qry.name',
  'http.host',
  'tcp.flags.fin',
  'tcp.flags.reset',
  'tcp.analysis.initial_rtt',
  'dns.a',
  'dns.aaaa',
];
// Appended only on Wireshark 5+: older tshark rejects unknown -e fields.
const PROCESS_FIELDS = ['frame.process.pid', 'frame.process.name'];

export function tsharkOutputArgs(processInfo: boolean): string[] {
  const fields = processInfo ? [...TSHARK_FIELDS, ...PROCESS_FIELDS] : TSHARK_FIELDS;
  // -M: reset dissector state every 500k packets so a long run doesn't grow memory forever.
  return ['-l', '-n', '-M', '500000', '-T', 'fields', '-E', 'separator=\t', '-E', 'occurrence=a', ...fields.flatMap((f) => ['-e', f])];
}
const TSHARK_ERR = /error|permission|denied|couldn't|failed/i;
const TCPDUMP_ERR = /error|permission|denied/i;

// Turn a text stream (decoder stdout) into RawPackets, one per line.
function readLines(
  stream: Readable,
  parse: (line: string, localIps: Set<string>) => RawPacket | null,
  localIps: Set<string>,
  onPacket: (p: RawPacket) => void,
): void {
  stream.setEncoding('utf8'); // decode across chunk boundaries (multibyte SNI)
  let buffer = '';
  stream.on('data', (chunk: string) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      const pkt = parse(line, localIps);
      if (pkt) onPacket(pkt);
    }
  });
  stream.resume(); // the broker's socket arrives paused; a 'data' listener alone won't start it
}

function watchStderr(proc: ChildProcess, errRe: RegExp, onError: (msg: string) => void): void {
  proc.stderr!.on('data', (d: Buffer) => {
    const msg = d.toString();
    if (errRe.test(msg)) onError(msg.trim());
  });
  proc.on('error', (e) => onError(String(e)));
}

// Read a capture/decoder process whose stdout is one packet per line. When
// `input` is given it is piped to stdin (pcap stream from the root broker).
function readProcess(
  proc: ChildProcess,
  parse: (line: string, localIps: Set<string>) => RawPacket | null,
  errRe: RegExp,
  localIps: Set<string>,
  onPacket: (p: RawPacket) => void,
  onError: (msg: string) => void,
  input?: Readable,
): ChildProcess {
  if (input && proc.stdin) {
    proc.stdin.on('error', () => {}); // decoder exited first (EPIPE) — its exit is reported
    input.on('error', () => proc.kill());
    input.pipe(proc.stdin);
  }
  readLines(proc.stdout!, parse, localIps, onPacket);
  watchStderr(proc, errRe, onError);
  return proc;
}

// Inline capture: spawn the capturer and read its lines.
function spawnLineReader(
  cmd: string,
  args: string[],
  parse: (line: string, localIps: Set<string>) => RawPacket | null,
  errRe: RegExp,
  localIps: Set<string>,
  onPacket: (p: RawPacket) => void,
  onError: (msg: string) => void,
): ChildProcess {
  return readProcess(spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }), parse, errRe, localIps, onPacket, onError);
}

// Inline mode: tshark captures and dissects in one process.
export function startTshark(
  iface: string,
  localIps: Set<string>,
  onPacket: (p: RawPacket) => void,
  onError: (msg: string) => void,
): ChildProcess {
  const pi = processInfoSupported();
  const args = ['-i', iface, '--no-promiscuous-mode', '-f', CAPTURE_FILTER, ...(pi ? ['--process-info'] : []), ...tsharkOutputArgs(pi)];
  return spawnLineReader(tsharkPath(), args, parseTsharkLine, TSHARK_ERR, localIps, onPacket, onError);
}

// tshark 5 prints booleans as True/False in -T fields; older builds printed 1/0.
const isSet = (v: string) => v === '1' || v === 'True';

export function parseTsharkLine(line: string, localIps: Set<string>): RawPacket | null {
  if (!line) return null;
  const f = line.split('\t');
  // occurrence=a joins repeated values with ','; scalar columns take the first
  // (ICMP errors carry an inner IP header), DNS answers take them all.
  const all = (i: number) => (f[i] ?? '').split(',').filter(Boolean);
  const at = (i: number) => all(i)[0] ?? '';
  const srcIp = at(0) || at(2);
  const dstIp = at(1) || at(3);
  if (!srcIp || !dstIp) return null;

  const srcPort = Number(at(4) || at(6) || 0);
  const dstPort = Number(at(5) || at(7) || 0);
  const frameProtos = at(8).toLowerCase();
  const length = Number(at(9) || 0);
  const sni = at(10);
  const dnsQuery = at(11);
  const httpHost = at(12);

  const { detectedProtocol, protocol } = detectFromFrameProtos(frameProtos, dstPort);
  const pid = Number(at(18)) || undefined;
  const rtt = parseFloat(at(15));
  const answers = [...all(16), ...all(17)];

  return {
    srcIp,
    dstIp,
    srcPort,
    dstPort,
    protocol,
    detectedProtocol,
    length,
    direction: localIps.has(srcIp) ? 'outbound' : 'inbound',
    isIPv6: srcIp.includes(':'),
    host: (sni || httpHost || dnsQuery).slice(0, 253) || undefined, // DNS name max; hostile traffic can send more
    tcpFin: isSet(at(13)),
    tcpRst: isSet(at(14)),
    pid,
    procName: pid ? at(19) || undefined : undefined,
    rttMs: Number.isFinite(rtt) ? rtt * 1000 : undefined,
    dnsAnswers: answers.length ? answers : undefined,
  };
}

export function detectFromFrameProtos(
  frameProtos: string,
  dstPort: number,
): { detectedProtocol: DetectedProtocol; protocol: string } {
  // Exact protocol names: frame.protocols is a colon list, and substrings misfire
  // (srt would catch srtcp). RTMP's filter name is rtmpt; Wireshark 5 renamed isakmp to ike.
  const p = new Set(frameProtos.split(':'));
  const has = (...names: string[]) => names.some((n) => p.has(n));
  let detectedProtocol: DetectedProtocol = 'Unknown';

  if (has('wg', 'wireguard')) detectedProtocol = 'WireGuard';
  else if (has('openvpn')) detectedProtocol = 'OpenVPN';
  else if (has('ike', 'isakmp')) detectedProtocol = 'IKEv2';
  else if (has('esp')) detectedProtocol = 'IPSec-ESP';
  else if (has('l2tp')) detectedProtocol = 'L2TP';
  else if (has('pptp')) detectedProtocol = 'PPTP';
  else if (has('gre')) detectedProtocol = 'GRE';
  else if (has('vxlan')) detectedProtocol = 'VXLAN';
  else if (has('geneve')) detectedProtocol = 'Geneve';
  else if (has('quic')) detectedProtocol = has('dns') ? 'DoQ' : 'QUIC';
  // DoT before DoH: dns+tls on 853 would otherwise always match the DoH branch.
  else if (has('dns') && has('tls') && dstPort === 853) detectedProtocol = 'DoT';
  else if (has('dns') && has('tls', 'http2', 'http3')) detectedProtocol = 'DoH';
  else if (has('mdns')) detectedProtocol = 'mDNS';
  else if (has('llmnr')) detectedProtocol = 'LLMNR';
  else if (has('dns')) detectedProtocol = 'DNS';
  else if (has('ssh')) detectedProtocol = 'SSH';
  else if (has('rtmpt', 'rtmp')) detectedProtocol = 'RTMP';
  else if (has('rtsp')) detectedProtocol = 'RTSP';
  else if (has('srt')) detectedProtocol = 'SRT';
  else if (has('rtp', 'srtp')) detectedProtocol = 'RTP';
  else if (has('stun', 'dtls')) detectedProtocol = 'WebRTC';
  else if (has('xmpp')) detectedProtocol = 'XMPP';
  else if (has('mqtt')) detectedProtocol = 'MQTT';
  else if (has('http2', 'http3')) detectedProtocol = 'HTTPS';
  else if (has('http')) detectedProtocol = 'HTTP';
  else if (has('tls')) detectedProtocol = 'HTTPS';
  else if (has('icmpv6')) detectedProtocol = 'ICMPv6';
  else if (has('icmp')) detectedProtocol = 'ICMP';
  else if (has('tcp')) detectedProtocol = 'TCP';
  else if (has('udp')) detectedProtocol = 'UDP';

  // No transport (ESP, GRE, fragments) → 'IP', not a fake TCP flow.
  let protocol = 'IP';
  if (has('tcp')) protocol = 'TCP';
  if (has('udp')) protocol = 'UDP';
  if (has('icmp', 'icmpv6')) protocol = 'ICMP';
  return { detectedProtocol, protocol };
}

// ── tcpdump — port-based fallback (no DPI) ─────────────────────────────────
export function startTcpdump(
  iface: string,
  localIps: Set<string>,
  onPacket: (p: RawPacket) => void,
  onError: (msg: string) => void,
): ChildProcess {
  // No -q: we need the "Flags [F./R.]" field to detect connection close
  // (descent/landed); without it closes only fire via the 120s stale timer.
  const args = ['-i', iface, '-l', '-n', '-t', '-U', CAPTURE_FILTER];
  return spawnLineReader('tcpdump', args, parseTcpdumpLine, TCPDUMP_ERR, localIps, onPacket, onError);
}

// "1.2.3.4.443" → {ip:1.2.3.4, port:443}; "2001:db8::1.443" → {ip:2001:db8::1,
// port:443}. Portless lines (ICMP, ESP, GRE, fragments) carry a bare IP: a v4
// token needs 5 dot parts to have a port, or 1.2.3.4 would split to "1.2.3":4.
function splitEndpoint(tok: string): { ip: string; port: number } {
  const m = tok.match(/^(.*)\.(\d+)$/);
  if (!m || (!tok.includes(':') && tok.split('.').length !== 5)) return { ip: tok, port: 0 };
  return { ip: m[1], port: Number(m[2]) };
}

export function parseTcpdumpLine(line: string, localIps: Set<string>): RawPacket | null {
  // "IP[6] <src[.port]> > <dst[.port]>: <rest>" — the prefix is stable across
  // -q/non-q and protocol; the rest tells us protocol + flags + length.
  const m = line.match(/^IP(6)?\s+(\S+)\s+>\s+(\S+):\s+(.*)$/);
  if (!m) return null;
  const [, v6, srcTok, dstTok, rest] = m;

  const flags = rest.match(/^Flags \[([^\]]*)\]/);
  const protocol = flags ? 'TCP' : /^ICMP6?/i.test(rest) ? 'ICMP' : 'UDP';
  const hasPort = protocol !== 'ICMP';
  const src = hasPort ? splitEndpoint(srcTok) : { ip: srcTok, port: 0 };
  const dst = hasPort ? splitEndpoint(dstTok) : { ip: dstTok, port: 0 };

  // Prefer the well-known side: outbound uses dstPort, but an inbound packet's
  // service port is srcPort — try both before falling back to generic TCP/UDP.
  let detected = portBasedDetect(protocol, dst.port);
  if ((detected === 'TCP' || detected === 'UDP') && src.port) {
    const alt = portBasedDetect(protocol, src.port);
    if (alt !== 'TCP' && alt !== 'UDP') detected = alt;
  }

  // DNS lines end in "(28)" instead of "length 28".
  const lenMatch = rest.match(/length (\d+)/) ?? rest.match(/\((\d+)\)$/);
  return {
    srcIp: src.ip,
    dstIp: dst.ip,
    srcPort: src.port,
    dstPort: dst.port,
    protocol,
    detectedProtocol: detected,
    length: lenMatch ? Number(lenMatch[1]) : 0,
    direction: localIps.has(src.ip) ? 'outbound' : 'inbound',
    isIPv6: !!v6 || src.ip.includes(':'),
    tcpFin: flags ? flags[1].includes('F') : false,
    tcpRst: flags ? flags[1].includes('R') : false,
  };
}

export function portBasedDetect(protocol: string, port: number): DetectedProtocol {
  if (port === 53) return 'DNS';
  if (port === 5353) return 'mDNS';
  if (port === 853) return protocol === 'UDP' ? 'DoQ' : 'DoT';
  if (port === 51820 || port === 51821) return 'WireGuard';
  if (port === 1194) return 'OpenVPN';
  if (port === 500 || port === 4500) return 'IKEv2';
  if (port === 1701) return 'L2TP';
  if (port === 1723) return 'PPTP';
  if (port === 4789) return 'VXLAN';
  if (port === 22) return 'SSH';
  if (port === 1935) return 'RTMP';
  if (port === 443 && protocol === 'UDP') return 'QUIC';
  if (port === 443) return 'HTTPS';
  if (port === 80) return 'HTTP';
  if (protocol === 'ICMP') return 'ICMP';
  if (protocol === 'UDP') return 'UDP';
  return 'TCP';
}

export function startCapture(
  backend: CaptureBackend,
  iface: string,
  localIps: Set<string>,
  onPacket: (p: RawPacket) => void,
  onError: (msg: string) => void,
): ChildProcess | null {
  if (backend === 'tshark') return startTshark(iface, localIps, onPacket, onError);
  if (backend === 'tcpdump') return startTcpdump(iface, localIps, onPacket, onError);
  return null; // 'none': the supervisor reports no_backend
}

// ── GeoIP + reverse DNS ────────────────────────────────────────────────────
const dnsCache = new LRUCache<string, string>({ max: 2000, ttl: 1000 * 60 * 30 });

export async function resolveHostname(ip: string): Promise<string> {
  const cached = dnsCache.get(ip);
  if (cached) return cached;
  try {
    const names = await dns.reverse(ip);
    const result = names[0] ?? ip;
    dnsCache.set(ip, result);
    return result;
  } catch {
    dnsCache.set(ip, ip);
    return ip;
  }
}

export type GeoConfidence = 'city' | 'country';

export interface GeoInfo {
  lat: number;
  lng: number;
  country: string;
  city: string;
  org: string;
  asn?: string;
  confidence: GeoConfidence;
}

// Optional, off by default: point NETPORT_MMDB_CITY / NETPORT_MMDB_ASN at
// MaxMind GeoLite2 .mmdb files (free account, downloaded by the user — we bundle
// nothing) for city-accurate destinations + real org/ASN. Without them we use
// the bundled geoip-lite (country-accurate, no ASN). Lazy-loaded once.
let cityReader: Reader<CityResponse> | null = null;
let asnReader: Reader<AsnResponse> | null = null;
// Async-load the optional readers at module init — done long before the 2s DNS
// hold lets any flight need geo, so geoLookup stays synchronous.
void (async () => {
  const { NETPORT_MMDB_CITY, NETPORT_MMDB_ASN } = process.env;
  if (NETPORT_MMDB_CITY) {
    try {
      cityReader = await openMmdb<CityResponse>(NETPORT_MMDB_CITY);
      console.log(`[geo] using MaxMind city DB: ${NETPORT_MMDB_CITY}`);
    } catch (e) {
      console.warn('[geo] could not open NETPORT_MMDB_CITY — falling back to geoip-lite:', e);
    }
  }
  if (NETPORT_MMDB_ASN) {
    try {
      asnReader = await openMmdb<AsnResponse>(NETPORT_MMDB_ASN);
    } catch (e) {
      console.warn('[geo] could not open NETPORT_MMDB_ASN:', e);
    }
  }
})();

export function geoLookup(ip: string): GeoInfo | null {
  if (cityReader) {
    const c = cityReader.get(ip);
    if (c?.location) {
      const asn = asnReader?.get(ip);
      const city = c.city?.names?.en ?? '';
      return {
        lat: c.location.latitude ?? 0,
        lng: c.location.longitude ?? 0,
        country: c.country?.iso_code ?? c.registered_country?.iso_code ?? 'XX',
        city,
        org: asn?.autonomous_system_organization ?? 'Unknown',
        asn: asn?.autonomous_system_number ? `AS${asn.autonomous_system_number}` : undefined,
        confidence: city ? 'city' : 'country',
      };
    }
    // mmdb miss → fall through to geoip-lite below
  }
  const geo = geoip.lookup(ip);
  if (!geo) return null;
  const city = geo.city ?? '';
  return {
    lat: geo.ll?.[0] ?? 0,
    lng: geo.ll?.[1] ?? 0,
    country: geo.country ?? 'XX',
    city,
    org: 'Unknown',
    confidence: city ? 'city' : 'country',
  };
}

// ── Home airport detection (cluster source IPs) ────────────────────────────
export function detectHomeAirports(
  sourceIps: string[],
  lookup: (ip: string) => GeoInfo | null = geoLookup,
): HomeAirport[] {
  // IPv6 and country-only hits land on a country centroid, often far from home → fake VPN home.
  const valid = sourceIps
    .map((ip) => {
      const geo = ip.includes(':') ? null : lookup(ip);
      return geo?.confidence === 'city' ? { ip, ...geo } : null;
    })
    .filter((x): x is { ip: string } & GeoInfo => x !== null);
  if (valid.length === 0) return [];

  const clusters: (typeof valid)[] = [];
  for (const point of valid) {
    const hit = clusters.find(
      (c) => greatCircleKm(point.lat, point.lng, c[0].lat, c[0].lng) < 100,
    );
    if (hit) hit.push(point);
    else clusters.push([point]);
  }
  // Biggest cluster (most distinct source IPs) = primary; others = VPN exits.
  clusters.sort((a, b) => b.length - a.length);

  return clusters.slice(0, 3).map((cluster, i) => {
    const rep = cluster[0];
    const place = rep.city ? `${rep.city}, ${rep.country}` : rep.country;
    return {
      id: i === 0 ? 'primary' : `vpn-${i}`,
      label: i === 0 ? place : `${place} (VPN)`,
      lat: rep.lat,
      lng: rep.lng,
      ip: rep.ip,
      isVpn: i > 0,
      source: 'lookup',
    };
  });
}

// ── Privilege-split capture ────────────────────────────────────────────────
// Brokered mode keeps packet parsing out of root. The root broker only opens the
// capture device; whatever parses hostile traffic runs as the invoking user:
//   tshark backend:  root dumpcap writes raw pcap → the parent runs tshark on it
//   tcpdump backend: tcpdump -Z <user> opens BPF as root, then drops to the user
//                    before dissecting (macOS libpcap can't read pcap from a
//                    pipe, so the parent just parses its text output).

export function startRawCapture(
  backend: CaptureBackend,
  iface: string,
  dropUser: string,
  onError: (msg: string) => void,
): ChildProcess | null {
  let proc: ChildProcess;
  if (backend === 'tshark') {
    // Process info lives in pcapng blocks; plain pcap can't carry it.
    const pi = processInfoSupported();
    const fmt = pi ? ['--process-info', '-F', 'pcapng'] : ['-F', 'pcap'];
    proc = spawn(dumpcapPath(), ['-i', iface, '-p', '-f', CAPTURE_FILTER, ...fmt, '-q', '-w', '-'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    watchStderr(proc, TSHARK_ERR, onError);
  } else if (backend === 'tcpdump') {
    proc = spawn('tcpdump', ['-i', iface, '-Z', dropUser, '-l', '-n', '-t', '-U', CAPTURE_FILTER], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    watchStderr(proc, TCPDUMP_ERR, onError);
  } else {
    return null; // 'none': the supervisor reports no_backend
  }
  return proc;
}

export interface Decoder {
  stop(): void;
}

export function startDecoder(
  backend: CaptureBackend,
  input: Readable & { destroy(): void },
  localIps: Set<string>,
  onPacket: (p: RawPacket) => void,
  onError: (msg: string) => void,
): Decoder {
  if (backend === 'tcpdump') {
    readLines(input, parseTcpdumpLine, localIps, onPacket); // already text
    return { stop: () => input.destroy() };
  }
  // -r on a real pipe, not -i -: with -i -, tshark hands the stream to its own
  // dumpcap, which counts Wireshark 5's process-info blocks as packets, and tshark
  // then stops at the first pause in the stream. -r refuses Node's stdin (a
  // socketpair), so cat supplies a pipe. Paths go in as $0/$@, never into the script.
  // Its own spawn: only constants reach this shell. Own process group, so
  // stop() reaches cat and tshark, not just sh.
  const args = ['-c', 'cat | exec "$0" "$@"', tsharkPath(), '-r', '/dev/stdin', ...tsharkOutputArgs(processInfoSupported())];
  const sh = spawn('/bin/sh', args, { stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  const proc = readProcess(sh, parseTsharkLine, TSHARK_ERR, localIps, onPacket, onError, input);
  const killGroup = () => {
    try {
      if (proc.pid) process.kill(-proc.pid);
    } catch {
      /* already gone */
    }
  };
  let stopped = false;
  // A dissector crash is what the privilege split contains; make it visible and
  // recoverable. Closing the stream makes the broker kill its dumpcap, and the
  // broker's capture supervisor restarts capture (or reports it dead).
  proc.on('exit', (code, signal) => {
    killGroup(); // a lingering cat
    if (stopped) return;
    input.destroy();
    onError(`Packet decoder exited (${signal ?? `code ${code}`}); restarting capture`);
  });
  return {
    stop: () => {
      stopped = true;
      input.destroy();
      killGroup();
    },
  };
}
