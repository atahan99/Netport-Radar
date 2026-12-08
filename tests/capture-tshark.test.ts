import { describe, it, expect, vi } from 'vitest';
import { parseTsharkLine, parseTsharkVersion, detectFromFrameProtos, portBasedDetect, versionProbeIds } from '../server/capture';

const LOCAL = new Set(['192.168.1.5', '2001:db8::1']);

// Build a tshark "-T fields" tab line in the exact TSHARK_FIELDS order:
// 0 ip.src · 1 ip.dst · 2 ipv6.src · 3 ipv6.dst · 4 tcp.srcport · 5 tcp.dstport
// 6 udp.srcport · 7 udp.dstport · 8 frame.protocols · 9 frame.len
// 10 tls SNI · 11 dns.qry.name · 12 http.host · 13 tcp.flags.fin · 14 tcp.flags.reset
// 15 tcp.analysis.initial_rtt (s) · 16 dns.a · 17 dns.aaaa
// 18 frame.process.pid · 19 frame.process.name (Wireshark 5 only)
function line(f: Record<number, string>, n = 18): string {
  return Array.from({ length: n }, (_, i) => f[i] ?? '').join('\t');
}

describe('parseTsharkLine', () => {
  it('parses IPv4 TLS with SNI → HTTPS, outbound, host=SNI', () => {
    const p = parseTsharkLine(
      line({ 0: '192.168.1.5', 1: '142.250.0.1', 4: '54000', 5: '443', 8: 'eth:ip:tcp:tls', 9: '200', 10: 'www.google.com' }),
      LOCAL,
    );
    expect(p).not.toBeNull();
    expect(p!.detectedProtocol).toBe('HTTPS');
    expect(p!.host).toBe('www.google.com');
    expect(p!.direction).toBe('outbound');
    expect(p!.isIPv6).toBe(false);
    expect(p!.srcPort).toBe(54000);
    expect(p!.dstPort).toBe(443);
  });

  it('uses DNS query name when there is no SNI', () => {
    const p = parseTsharkLine(
      line({ 0: '192.168.1.5', 1: '8.8.8.8', 6: '5000', 7: '53', 8: 'eth:ip:udp:dns', 11: 'example.com' }),
      LOCAL,
    );
    expect(p!.detectedProtocol).toBe('DNS');
    expect(p!.protocol).toBe('UDP');
    expect(p!.host).toBe('example.com');
  });

  it('falls back SNI → http.host → dns name', () => {
    const httpHost = parseTsharkLine(
      line({ 0: '192.168.1.5', 1: '1.2.3.4', 4: '5', 5: '80', 8: 'eth:ip:tcp:http', 12: 'plain.example' }),
      LOCAL,
    );
    expect(httpHost!.detectedProtocol).toBe('HTTP');
    expect(httpHost!.host).toBe('plain.example');
  });

  it('caps an oversized hostname at 253 chars', () => {
    const p = parseTsharkLine(line({ 0: '192.168.1.5', 1: '1.2.3.4', 4: '5', 5: '443', 8: 'eth:ip:tcp:tls', 10: 'a'.repeat(5000) }), LOCAL);
    expect(p!.host).toHaveLength(253);
  });

  it('uses IPv6 columns when IPv4 empty; sets isIPv6 + inbound', () => {
    const p = parseTsharkLine(
      line({ 2: '2606:2800::1', 3: '2001:db8::1', 4: '443', 5: '40000', 8: 'eth:ipv6:tcp:tls', 9: '60' }),
      LOCAL,
    );
    expect(p!.srcIp).toBe('2606:2800::1');
    expect(p!.dstIp).toBe('2001:db8::1');
    expect(p!.isIPv6).toBe(true);
    expect(p!.direction).toBe('inbound'); // src not in LOCAL
  });

  it('maps FIN / RST flags', () => {
    const fin = parseTsharkLine(line({ 0: '192.168.1.5', 1: '1.2.3.4', 4: '5', 5: '443', 8: 'eth:ip:tcp', 13: '1' }), LOCAL);
    const rst = parseTsharkLine(line({ 0: '192.168.1.5', 1: '1.2.3.4', 4: '5', 5: '443', 8: 'eth:ip:tcp', 14: '1' }), LOCAL);
    expect(fin!.tcpFin).toBe(true);
    expect(fin!.tcpRst).toBe(false);
    expect(rst!.tcpRst).toBe(true);
  });

  it('maps Wireshark 5 True/False booleans', () => {
    const base = { 0: '192.168.1.5', 1: '1.2.3.4', 4: '5', 5: '443', 8: 'eth:ip:tcp' };
    const fin = parseTsharkLine(line({ ...base, 13: 'True', 14: 'False' }), LOCAL);
    const none = parseTsharkLine(line({ ...base, 13: 'False', 14: 'False' }), LOCAL);
    expect(fin!.tcpFin).toBe(true);
    expect(fin!.tcpRst).toBe(false);
    expect(none!.tcpFin).toBe(false);
  });

  it('reads per-packet process fields when present', () => {
    const base = { 0: '192.168.1.5', 1: '1.2.3.4', 4: '5', 5: '443', 8: 'eth:ip:tcp' };
    const p = parseTsharkLine(line({ ...base, 18: '1425', 19: 'Google Chrome Helper' }, 20), LOCAL);
    expect(p!.pid).toBe(1425);
    expect(p!.procName).toBe('Google Chrome Helper');
    const old = parseTsharkLine(line(base), LOCAL); // 4.x field set
    expect(old!.pid).toBeUndefined();
    expect(old!.procName).toBeUndefined();
  });

  it('parses handshake RTT seconds to ms; non-numeric is undefined', () => {
    const base = { 0: '192.168.1.5', 1: '1.2.3.4', 4: '5', 5: '443', 8: 'eth:ip:tcp' };
    expect(parseTsharkLine(line({ ...base, 15: '0.038' }), LOCAL)!.rttMs).toBe(38);
    expect(parseTsharkLine(line(base), LOCAL)!.rttMs).toBeUndefined();
    expect(parseTsharkLine(line({ ...base, 15: 'x' }), LOCAL)!.rttMs).toBeUndefined();
  });

  it('collects dns.a and dns.aaaa answers', () => {
    const base = { 0: '8.8.8.8', 1: '192.168.1.5', 6: '53', 7: '5000', 8: 'eth:ip:udp:dns' };
    const p = parseTsharkLine(line({ ...base, 16: '1.2.3.4,5.6.7.8', 17: '2001:db8::1' }), LOCAL);
    expect(p!.dnsAnswers).toEqual(['1.2.3.4', '5.6.7.8', '2001:db8::1']);
    expect(parseTsharkLine(line(base), LOCAL)!.dnsAnswers).toBeUndefined();
  });

  it('takes the first value of aggregated columns (ICMP inner header)', () => {
    const p = parseTsharkLine(line({ 0: '10.0.0.1,8.8.8.8', 1: '8.8.4.4,10.0.0.1', 8: 'eth:ip:icmp:ip:udp' }), LOCAL);
    expect(p!.srcIp).toBe('10.0.0.1');
    expect(p!.dstIp).toBe('8.8.4.4');
  });

  it('returns null for empty / header-less lines and never throws on garbage', () => {
    expect(parseTsharkLine('', LOCAL)).toBeNull();
    expect(parseTsharkLine('\t\t\t\t', LOCAL)).toBeNull(); // no src/dst
    expect(() => parseTsharkLine('total\tgarbage\twith\tno\tstructure', LOCAL)).not.toThrow();
  });

  it('handles a short line (missing trailing fields)', () => {
    const p = parseTsharkLine('192.168.1.5\t1.2.3.4', LOCAL); // only 2 fields
    expect(p).not.toBeNull();
    expect(p!.tcpFin).toBe(false);
    expect(p!.host).toBeUndefined();
  });
});

describe('detectFromFrameProtos precedence', () => {
  const d = (protos: string, port = 0) => detectFromFrameProtos(protos, port).detectedProtocol;

  it('VPN beats TLS beats TCP', () => {
    expect(d('eth:ip:udp:wireguard')).toBe('WireGuard');
    expect(d('eth:ip:tcp:openvpn')).toBe('OpenVPN');
    expect(d('eth:ip:tcp:tls')).toBe('HTTPS');
    expect(d('eth:ip:tcp')).toBe('TCP');
  });

  it('QUIC vs DoQ; DoH; mdns; ssh; http2/3 → HTTPS; icmpv6 before icmp', () => {
    expect(d('eth:ip:udp:quic')).toBe('QUIC');
    expect(d('eth:ip:udp:quic:dns')).toBe('DoQ');
    expect(d('eth:ip:tcp:tls:http2:dns')).toBe('DoH');
    expect(d('eth:ip:udp:mdns')).toBe('mDNS');
    expect(d('eth:ip:tcp:ssh')).toBe('SSH');
    expect(d('eth:ip:tcp:http3')).toBe('HTTPS');
    expect(d('eth:ipv6:icmpv6')).toBe('ICMPv6');
    expect(d('eth:ip:icmp')).toBe('ICMP');
    // Whole names only; tshark's real filter names.
    expect(d('eth:ip:udp:srtcp')).toBe('UDP');
    expect(d('eth:ip:udp:srtp')).toBe('RTP');
    expect(d('eth:ip:udp:ike')).toBe('IKEv2'); // Wireshark 5 name
    expect(d('eth:ip:udp:isakmp')).toBe('IKEv2'); // 4.x name
    expect(d('eth:ip:tcp:rtmpt')).toBe('RTMP');
    expect(d('eth:ip:udp:wg')).toBe('WireGuard');
  });

  it('sets transport protocol correctly', () => {
    expect(detectFromFrameProtos('eth:ip:udp:quic').protocol).toBe('UDP');
    expect(detectFromFrameProtos('eth:ip:icmp').protocol).toBe('ICMP');
    expect(detectFromFrameProtos('eth:ip:tcp:tls').protocol).toBe('TCP');
    expect(detectFromFrameProtos('eth:ethertype:ip:esp', 0).protocol).toBe('IP');
  });
});

describe('portBasedDetect', () => {
  it('maps well-known ports', () => {
    expect(portBasedDetect('UDP', 53)).toBe('DNS');
    expect(portBasedDetect('TCP', 853)).toBe('DoT');
    expect(detectFromFrameProtos('eth:ip:tcp:tls:dns', 853).detectedProtocol).toBe('DoT');
    expect(detectFromFrameProtos('eth:ip:tcp:tls:dns', 443).detectedProtocol).toBe('DoH');
    expect(portBasedDetect('UDP', 853)).toBe('DoQ');
    expect(portBasedDetect('UDP', 51820)).toBe('WireGuard');
    expect(portBasedDetect('TCP', 22)).toBe('SSH');
    expect(portBasedDetect('TCP', 1935)).toBe('RTMP');
    expect(portBasedDetect('UDP', 443)).toBe('QUIC');
    expect(portBasedDetect('TCP', 443)).toBe('HTTPS');
    expect(portBasedDetect('TCP', 80)).toBe('HTTP');
    expect(portBasedDetect('TCP', 12345)).toBe('TCP');
  });
});

describe('parseTsharkVersion', () => {
  it('reads major/minor from --version output', () => {
    expect(parseTsharkVersion('TShark (Wireshark) 5.0.0 (v5.0.0-0-gf4f95f36ce2f).\n')).toEqual({ major: 5, minor: 0 });
    expect(parseTsharkVersion('TShark (Wireshark) 4.2.2 (Git v4.2.2 packaged as 4.2.2-1)')).toEqual({ major: 4, minor: 2 });
    expect(parseTsharkVersion('')).toBeNull();
  });
});

describe('versionProbeIds', () => {
  it('runs the tshark probe as the sudo user when root, as-is otherwise', () => {
    vi.stubEnv('SUDO_UID', '501');
    vi.stubEnv('SUDO_GID', '20');
    const uid = vi.spyOn(process, 'getuid').mockReturnValue(0);
    expect(versionProbeIds()).toEqual({ uid: 501, gid: 20 });
    uid.mockReturnValue(501);
    expect(versionProbeIds()).toEqual({});
    uid.mockRestore();
    vi.unstubAllEnvs();
  });
});
