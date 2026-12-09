import { describe, it, expect } from 'vitest';
import { validateBrokerInit, IFACE_RE, keepSocketOwner } from '../server/broker-protocol';

const ok = {
  backend: 'tshark',
  iface: 'en0',
  sockPath: '/tmp/netport-Ab12cZ/pcap.sock',
  nonce: 'abc',
  bin: '/opt/homebrew/bin/dumpcap',
  processInfo: false,
};
const tcpdump = { ...ok, backend: 'tcpdump', bin: '/usr/sbin/tcpdump' };

describe('validateBrokerInit (root broker input)', () => {
  it('accepts a well-formed init', () => {
    expect(validateBrokerInit(ok, true)).toBeNull();
  });
  it('rejects unknown backends, odd interface names and missing fields', () => {
    expect(validateBrokerInit({ ...ok, backend: 'nmap' }, true)).toBe('invalid init');
    expect(validateBrokerInit({ ...ok, backend: 'pcap' }, true)).toBe('invalid init'); // renamed to none
    expect(validateBrokerInit({ ...ok, backend: 'none' }, true)).toBeNull();
    for (const iface of ['-w/etc/passwd', '', 'a'.repeat(65), 'en0; rm -rf /', 'en 0']) {
      expect(validateBrokerInit({ ...ok, iface }, true), iface).toBe('invalid init');
    }
    expect(validateBrokerInit({ ...ok, sockPath: 7 }, true)).toBe('invalid init');
    expect(validateBrokerInit({ backend: 'tshark' }, true)).toBe('invalid init');
  });
  it('refuses tcpdump when there is no non-root user to drop to', () => {
    expect(validateBrokerInit(tcpdump, false)).toMatch(/refusing to dissect as root/);
    expect(validateBrokerInit(tcpdump, true)).toBeNull();
  });
  it('only accepts an absolute path to the backend\'s own capturer (root spawns it)', () => {
    for (const bin of ['dumpcap', './dumpcap', '/usr/bin/../../tmp/dumpcap', '/bin/sh', '/usr/sbin/tcpdump', '/tmp/dumpcap/', '', 7, undefined]) {
      expect(validateBrokerInit({ ...ok, bin }, true), String(bin)).toMatch(/absolute path to dumpcap/);
    }
    expect(validateBrokerInit({ ...tcpdump, bin: '/opt/homebrew/bin/dumpcap' }, true)).toMatch(/absolute path to tcpdump/);
    expect(validateBrokerInit({ ...ok, backend: 'none', bin: 'dumpcap' }, true)).toBeNull(); // nothing is spawned
    expect(validateBrokerInit({ ...ok, processInfo: 'yes' }, true)).toBe('invalid init');
  });
  it('accepts real interface names', () => {
    for (const n of ['en0', 'utun4', 'eth0.100', 'br-abc123', 'wg0', 'wlp2s0']) expect(IFACE_RE.test(n), n).toBe(true);
  });
  it('only accepts a socket path the parent could have made with makeSockPath (root removes its dir)', () => {
    for (const sockPath of ['/', '/etc/pcap.sock', '/tmp/netport-Ab12cZ/../../etc/x', '/tmp/netport-Ab12cZ/pcap.sock/x', 'tmp/netport-Ab12cZ/pcap.sock']) {
      expect(validateBrokerInit({ ...ok, sockPath }, true), sockPath).toBe('invalid init');
    }
  });
});

describe('keepSocketOwner (which lsof rows the root broker forwards)', () => {
  it('keeps the invoking user and system accounts, drops other login users', () => {
    expect(keepSocketOwner(501, 501, 'darwin')).toBe(true);
    expect(keepSocketOwner(0, 501, 'darwin')).toBe(true); // root daemons
    expect(keepSocketOwner(65, 501, 'darwin')).toBe(true); // _mdnsresponder
    expect(keepSocketOwner(502, 501, 'darwin')).toBe(false);
    expect(keepSocketOwner(4294967294, 501, 'darwin')).toBe(false); // nobody
    expect(keepSocketOwner(998, 1000, 'linux')).toBe(true);
    expect(keepSocketOwner(1001, 1000, 'linux')).toBe(false);
    expect(keepSocketOwner(1001, NaN, 'linux')).toBe(false); // no SUDO_UID: system accounts only
  });
});
