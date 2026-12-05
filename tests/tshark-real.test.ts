// Runs the real tshark (when installed) with the production field list, so a
// Wireshark upgrade that changes field output fails here, not silently in the UI.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import { parseTsharkLine, processInfoSupported, tsharkOutputArgs, tsharkPath, tsharkVersionText } from '../server/capture';

const hasTools = tsharkVersionText() !== null && spawnSync('text2pcap', ['-v']).error === undefined;

// Ethernet + IPv4 10.0.0.1 → 1.1.1.1 + TCP 50000 → 443 with FIN|ACK.
const FIN_PACKET =
  '0000 00 11 22 33 44 55 66 77 88 99 aa bb 08 00 ' +
  '45 00 00 28 00 01 00 00 40 06 00 00 0a 00 00 01 01 01 01 01 ' +
  'c3 50 01 bb 00 00 00 01 00 00 00 01 50 11 ff ff 00 00 00 00\n';

describe.skipIf(!hasTools)('real tshark output', () => {
  it('parses a FIN packet with the production args', () => {
    const pcap = spawnSync('text2pcap', ['-q', '-', '-'], { input: FIN_PACKET });
    expect(pcap.status).toBe(0);
    const out = spawnSync(tsharkPath(), ['-i', '-', ...tsharkOutputArgs(processInfoSupported())], {
      input: pcap.stdout,
      encoding: 'utf8',
    });
    expect(out.status, out.stderr).toBe(0);
    const p = parseTsharkLine(out.stdout.split('\n')[0], new Set(['10.0.0.1']));
    expect(p).toMatchObject({
      srcIp: '10.0.0.1',
      dstIp: '1.1.1.1',
      srcPort: 50000,
      dstPort: 443,
      direction: 'outbound',
      tcpFin: true,
      tcpRst: false,
    });
  });
});
