// server/replay.ts
// Replay a capture file through the live pipeline (NETPORT_PCAP=file): the real
// tshark with the production field list, the real parser, the real tracker. The
// tracker runs on the capture's own clock, so a replay gives the same flights
// at any speed.

import { spawnSync } from 'child_process';
import { closeSync, openSync } from 'fs';
import { TICK_MS } from './config.ts';
import { parseCounters, parseTsharkLine, processInfoSupported, tsharkOutputArgs, tsharkPath, type RawPacket } from './capture.ts';

export interface TimedPacket {
  t: number; // frame.time_epoch, ms
  p: RawPacket;
}

// The capture host's addresses: the IPv4 and the IPv6 address on the most packets.
// shortcut: wrong for a capture taken on a router or mirror port, add an override then.
export function inferLocalIps(lines: string[]): Set<string> {
  const count = new Map<string, number>();
  for (const line of lines) {
    const f = line.split('\t');
    for (const i of [0, 1, 2, 3]) {
      const ip = (f[i] ?? '').split(',')[0];
      if (ip) count.set(ip, (count.get(ip) ?? 0) + 1);
    }
  }
  const top = (v6: boolean) =>
    [...count].filter(([ip]) => ip.includes(':') === v6).sort((a, b) => b[1] - a[1])[0]?.[0];
  return new Set([top(false), top(true)].filter((ip): ip is string => !!ip));
}

// shortcut: the whole capture is dissected and held in memory, stream it if large files matter.
export function readPcap(file: string): TimedPacket[] {
  // frame.time_epoch goes last, so the production columns keep their positions.
  // Same command as the live decoder: cat feeds tshark a real pipe (it refuses Node's stdin),
  // and tshark needs no access to the path (Ubuntu's tshark could not open the file itself).
  const script = 'cat | exec "$0" "$@"';
  const args = ['-c', script, tsharkPath(), '-r', '/dev/stdin', ...tsharkOutputArgs(processInfoSupported()), '-e', 'frame.time_epoch'];
  const fd = openSync(file, 'r');
  const out = spawnSync('/bin/sh', args, { stdio: [fd, 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 1 << 30 });
  closeSync(fd);
  if (out.error || out.status !== 0) {
    throw new Error(`tshark could not read ${file}: ${out.error?.message ?? out.stderr.trim()}`);
  }
  const lines = out.stdout.split('\n').filter(Boolean);
  const localIps = inferLocalIps(lines);
  const packets: TimedPacket[] = [];
  for (const line of lines) {
    const p = parseTsharkLine(line, localIps);
    const t = Number(line.slice(line.lastIndexOf('\t') + 1)) * 1000;
    if (p && Number.isFinite(t)) packets.push({ t, p });
    else parseCounters.rejected++;
  }
  return packets;
}

export interface Replay {
  now(): number;
  // Move the clock to `to`, delivering every packet and tracker tick due by then, in order.
  advance(to: number): void;
  done(): boolean;
}

export function makeReplay(packets: TimedPacket[], ingest: (p: RawPacket) => void, tick: () => void): Replay {
  let i = 0;
  let now = packets[0]?.t ?? 0;
  let nextTick = now + TICK_MS;
  return {
    now: () => now,
    advance(to) {
      for (;;) {
        const pt = i < packets.length ? packets[i].t : Infinity;
        if (Math.min(pt, nextTick) > to) break;
        if (pt <= nextTick) {
          now = Math.max(now, pt); // a capture's timestamps can step back; the clock does not
          ingest(packets[i++].p);
        } else {
          now = nextTick;
          nextTick += TICK_MS;
          tick();
        }
      }
      now = Math.max(now, to);
    },
    done: () => i >= packets.length,
  };
}
