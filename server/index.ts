// server/index.ts
// netport-radar live capture entry. Wires capture → flow tracker → WS hub, and
// decides between inline capture and the privilege-separated broker.

import { execSync, fork } from 'child_process';
import * as os from 'os';
import net from 'net';
import { lookup } from 'dns/promises';
import { writeFileSync, mkdirSync, existsSync, statSync } from 'fs';
import { randomBytes } from 'crypto';
import { join } from 'path';
import type { BackendInfo, ClientMessage, HomeAirport } from '../src/types';
import { greatCircleKm } from '../src/lib/interpolate';
import {
  detectBackend,
  detectHomeAirports,
  startCapture,
  startDecoder,
  parseCounters,
  resolvedPath,
  tsharkPath,
  tsharkVersionText,
  parseTsharkVersion,
  processInfoSupported,
  dumpcapPath,
  type CaptureBackend,
  type RawPacket,
  type Decoder,
} from './capture';
import { FlowTracker } from './flow-tracker';
import { routeMovedAway } from './net-utils';
import { makeReplay, readPcap, type Replay } from './replay';
import { runTraceroute, tracerouteActive } from './traceroute';
import { WsHub } from './ws';
import { serveDist } from './static';
import { resolvePrimaryHome, HOME_PROBE_HOSTS } from './home';
import { resolveDropTarget, dropPrivileges, assertPrivilegesDropped, type DropTarget } from './privdrop';
import { superviseCapture } from './capture-supervisor';
import { startPcapReceiver, makeSockPath, removeSockDir } from './pcap-socket';
import { logEvent, exportNdjson, resetLog } from './logger';
import {
  startProcessPolling,
  stopProcessPolling,
  setProcessTable,
  noteLookupMiss,
} from './process-names';
import type { BrokerIn, BrokerOut } from './priv-broker';
import { WS_PORT, HTTP_PORT, BIND_HOST, IS_LOCAL_BIND, TOKEN, MAX_FLOWS } from './config';

function getDefaultInterface(): string {
  try {
    if (process.platform === 'darwin') {
      const m = execSync('route -n get default 2>/dev/null').toString().match(/interface:\s*(\S+)/);
      if (m) return m[1];
    } else if (process.platform === 'linux') {
      const m = execSync('ip route show default 2>/dev/null').toString().match(/dev\s+(\S+)/);
      if (m) return m[1];
    }
  } catch {
    /* fall through */
  }
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (addrs?.some((a) => a.family === 'IPv4' && !a.internal)) return name;
  }
  return 'en0';
}

function getLocalIps(): Set<string> {
  const set = new Set<string>();
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs ?? []) set.add(a.address);
  }
  return set;
}

function openBrowser(url: string): void {
  // Never launch a browser as root (inline root mode); print the URL instead.
  if (process.getuid?.() === 0) {
    console.log(`[serve] open ${url}`);
    return;
  }
  // Windows: the first quoted argument to \`start\` is the window title.
  const cmd =
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start ""' : 'xdg-open';
  try {
    execSync(`${cmd} "${url}"`, { stdio: 'ignore' }); // headless hosts and containers have no opener
  } catch {
    /* best effort */
  }
}

function getInterfaces(): string[] {
  const names = new Set<string>();
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (addrs?.some((a) => !a.internal)) names.add(name);
  }
  return [...names];
}

// Preflight: is `port` free on our bind host? Run before standing up the WS
// server so a busy port produces a clear instruction instead of an uncaught
// EADDRINUSE.
function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const tester = net
      .createServer()
      .once('error', () => resolve(false))
      .once('listening', () => tester.close(() => resolve(true)))
      .listen(port, BIND_HOST);
  });
}

// First non-internal IPv4 — only for printing the "open from another device" URL.
function lanIp(): string | null {
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  return null;
}

async function main(): Promise<void> {
  if (!(await isPortFree(WS_PORT))) {
    console.error(
      `\n[fatal] Port ${WS_PORT} is already in use — another Netport-Radar may be running.`,
    );
    console.error(`        Free it and retry:  lsof -ti tcp:${WS_PORT} | xargs kill\n`);
    process.exit(1);
  }

  if (process.env.SERVE_DIST && !(await isPortFree(HTTP_PORT))) {
    console.error(
      `\n[fatal] Port ${HTTP_PORT} is already in use — another Netport-Radar may be running.`,
    );
    console.error(`        Free it and retry:  lsof -ti tcp:${HTTP_PORT} | xargs kill\n`);
    process.exit(1);
  }

  if (!IS_LOCAL_BIND) {
    console.warn(`\n[security] binding ${BIND_HOST} — devices on your network can reach this server.`);
    console.warn(`[security] connections require the token below (new one every start).`);
    const ip = lanIp();
    if (ip) console.warn(`[security] from another device: http://${ip}:${HTTP_PORT}/?token=${TOKEN}\n`);
  }

  const backend: CaptureBackend = detectBackend();
  // Replay a capture file through the same pipeline; nothing is captured.
  const pcapFile = process.env.NETPORT_PCAP;
  let replay: Replay | undefined;
  let onFirstClient: (() => void) | undefined; // a replay starts when someone is watching
  // Root runs these binaries (brokered mode), so say exactly which ones.
  if (backend === 'tshark') {
    const v = parseTsharkVersion(tsharkVersionText() ?? '');
    console.log(
      `[capture] tshark=${resolvedPath(tsharkPath())} dumpcap=${resolvedPath(dumpcapPath())}` +
        ` version=${v ? `${v.major}.${v.minor}` : 'unknown'} process-info=${processInfoSupported() ? 'on' : 'off'}`,
    );
  } else if (backend === 'tcpdump') {
    console.log(`[capture] tcpdump=${resolvedPath('tcpdump')}`);
  }
  let iface = pcapFile ? 'replay' : (process.env.NETPORT_IFACE ?? getDefaultInterface());
  const autoIface = !pcapFile && !process.env.NETPORT_IFACE;
  let lastDefault = iface; // the default route as last seen by the 10s timer
  const backendInfo: BackendInfo = {
    capture: backend,
    dpiMode: backend === 'tshark' ? 'full' : 'port-based',
    iface,
    interfaces: pcapFile ? [iface] : getInterfaces(),
  };
  let homeAirports: HomeAirport[] = [];

  // The geo-lookup providers we contact must not become flights — but only
  // around the lookup: ipapi.co sits on shared Cloudflare anycast, so a
  // permanent filter would hide unrelated sites all session.
  const selfProbeIps = new Set<string>();
  let probeSeq = 0;
  const withProbeFilter = async <T,>(run: () => Promise<T>): Promise<T> => {
    const seq = ++probeSeq;
    for (const host of HOME_PROBE_HOSTS) {
      try {
        for (const a of await lookup(host, { all: true })) selfProbeIps.add(a.address);
      } catch {
        /* offline / no DNS — fine */
      }
    }
    try {
      return await run();
    } finally {
      // 10s lets the connection's FIN/late packets drain; a newer lookup owns the set.
      setTimeout(() => seq === probeSeq && selfProbeIps.clear(), 10_000).unref();
    }
  };

  // `tracker` is created below; init only runs once clients connect.
  const ws = new WsHub(WS_PORT, () => {
    onFirstClient?.();
    onFirstClient = undefined;
    return { homeAirports, backend: backendInfo, flights: tracker.snapshot() };
  }, {
    host: BIND_HOST,
    token: TOKEN,
    ready: false, // opened after the privilege drop, below
  });
  // Capturing on a VPN tunnel interface → the home airport is a VPN exit.
  const VPN_IFACE = /^(utun|tun|tap|wg|ppp)/i;
  let primaryHome: HomeAirport | null = null;
  let lastHomeSig = '';
  const sourceIpHits = new Map<string, number>();

  // Single source of truth for homeAirports: the geolocated primary, VPN-flagged if
  // we're on a tunnel interface, plus any extra clusters of observed *public*
  // source IPs (multi-homed hosts). Behind home NAT the source IP is private →
  // geoLookup returns null → no extras. Only broadcasts when
  // the set actually changes (the 10s timer is otherwise a no-op).
  function publishHomes(): void {
    if (!primaryHome) return;
    const homes: HomeAirport[] = [{ ...primaryHome }];
    if (VPN_IFACE.test(iface)) {
      homes[0].isVpn = true;
      if (!/\(VPN\)$/.test(homes[0].label)) homes[0].label += ' (VPN)';
    }
    for (const d of detectHomeAirports([...sourceIpHits.keys()])) {
      if (homes.length >= 3) break;
      if (greatCircleKm(d.lat, d.lng, homes[0].lat, homes[0].lng) > 100) {
        const label = /\(VPN\)$/.test(d.label) ? d.label : `${d.label} (VPN)`;
        homes.push({ ...d, id: `vpn-${homes.length}`, isVpn: true, label });
      }
    }
    homeAirports = homes;
    const sig = homes.map((h) => `${h.id}:${h.lat.toFixed(3)},${h.lng.toFixed(3)},${h.isVpn}`).join('|');
    if (sig === lastHomeSig) return;
    lastHomeSig = sig;
    ws.homeUpdate(homeAirports);
  }

  // Adaptive lsof boost: inline mode polls directly; brokered mode forwards a
  // (debounced) IPC nudge to the root broker, which owns the poller.
  let sendProcessBoost: () => void = () => noteLookupMiss();
  let lastBoostSent = 0;
  const onProcessMiss = () => {
    const now = Date.now();
    if (now - lastBoostSent < 300) return;
    lastBoostSent = now;
    sendProcessBoost();
  };

  let lastFlowLimitWarn = 0;
  // Capture health counters for the periodic stats message.
  let packets = 0;
  let lastPacketAt: number | null = null;
  let tableFull = 0;
  let restarts = 0;
  const tracker = new FlowTracker({
    getHomeAirports: () => homeAirports,
    onEvent: (e) => {
      ws.enqueue(e);
      logEvent(e);
    },
    onSourceIp: (ip) => sourceIpHits.set(ip, (sourceIpHits.get(ip) ?? 0) + 1),
    selfProbeIps,
    tracerouteActive,
    onProcessMiss: pcapFile ? undefined : onProcessMiss, // no live sockets to look up
    now: pcapFile ? () => replay?.now() ?? Date.now() : undefined,
    onFlowLimit: () => {
      tableFull++;
      const now = Date.now();
      if (now - lastFlowLimitWarn < 30_000) return; // one notice per 30s, not per packet
      lastFlowLimitWarn = now;
      console.warn(`[flows] table full (${MAX_FLOWS}); evicting idle flows`);
      ws.notice('capture_error', `Flow table full (${MAX_FLOWS}) — the most idle flights are being dropped to make room.`);
    },
  });

  // Packets flowing again means capture recovered from any earlier capture error.
  const ingest = (p: RawPacket) => {
    packets++;
    lastPacketAt = Date.now();
    ws.clearError();
    tracker.ingest(p);
  };

  // Interface switches can overlap lookups; only the latest result applies.
  let homeSeq = 0;
  const refreshHome = () => {
    const seq = ++homeSeq;
    void withProbeFilter(resolvePrimaryHome).then((home) => {
      if (seq !== homeSeq) return;
      primaryHome = home;
      publishHomes();
      console.log(`[home] ${home.label} (${home.lat.toFixed(2)}, ${home.lng.toFixed(2)})`);
    });
  };
  refreshHome();
  // Re-cluster periodically so a newly-seen public source IP can add a VPN exit.
  // One shared set of this machine's addresses, refreshed in place on the same
  // 10s timer, so a DHCP renewal or VPN connect doesn't flip flow directions.
  const localIps = getLocalIps();
  const clusterTimer = setInterval(() => {
    const now = getLocalIps();
    localIps.clear();
    for (const ip of now) localIps.add(ip);
    publishHomes();
    // Auto-selected interface only: tell the user once per route change, never switch for them.
    if (autoIface) {
      const def = getDefaultInterface();
      if (routeMovedAway(lastDefault, def, iface)) {
        backendInfo.interfaces = getInterfaces(); // a VPN's interface may be newer than the startup list
        console.warn(`[iface] default route moved to ${def}; still capturing on ${iface}`);
        ws.notice(
          'route_changed',
          `The default route moved to ${def}, but capture is still on ${iface}. Switch the interface in the toolbar (reload the page if ${def} is not listed).`,
        );
      }
      lastDefault = def;
    }
  }, 10_000);

  const STATS_MS = 2000;
  let packetsAtLastStats = 0;
  const statsTimer = setInterval(() => {
    ws.stats({
      packetsPerSec: Math.round((packets - packetsAtLastStats) / (STATS_MS / 1000)),
      lastPacketAgoMs: lastPacketAt === null ? null : Date.now() - lastPacketAt,
      rejectedLines: parseCounters.rejected,
      flows: tracker.size,
      maxFlows: MAX_FLOWS,
      tableFull,
      restarts,
    });
    packetsAtLastStats = packets;
  }, STATS_MS);

  let shuttingDown = false;

  // Capture + lsof are the only root-only operations. When we can drop privileges
  // (sudo on POSIX), they run in a root broker child and this process drops to the
  // invoking user; otherwise they run inline.
  interface CaptureControl {
    switchTo(iface: string): void;
    stop(): void;
  }

  // Inline path (no privilege drop): spawn capture here and poll lsof here.
  function startInlineCapture(): CaptureControl {
    const sup = superviseCapture(
      (onError) => startCapture(backend, iface, localIps, ingest, onError),
      {
        permission: () =>
          ws.error('capture_permission', 'No capture permission — run with sudo (see README).'),
        error: (msg) => {
          console.error('[capture]', msg);
          ws.error('capture_error', msg);
        },
        restarting: () => {
          restarts++;
          ws.error('capture_error', 'Capture process exited — restarting…');
        },
        dead: () => {
          restarts++;
          ws.error('capture_dead', 'Capture keeps dying — check permissions or the interface (see README).');
        },
        noBackend: () =>
          ws.error('no_backend', 'No capture backend available — install Wireshark (tshark).'),
      },
    );
    startProcessPolling();
    return {
      switchTo: () => sup.restart(), // spawn reads the already-updated `iface`
      stop: () => {
        sup.stop();
        stopProcessPolling();
      },
    };
  }

  // Brokered path: fork the root broker, wire its IPC into the tracker/WS, then
  // drop this process to the invoking user. The broker owns dumpcap/tcpdump + lsof.
  async function startBrokeredCapture(target: DropTarget): Promise<CaptureControl> {
    // Still root here. The pcap socket lives in a fresh root-owned 0700 dir and
    // we listen before the drop: the listening fd keeps accepting afterwards,
    // and no user process can touch the path root's broker connects to.
    const sockPath = makeSockPath();
    process.once('exit', () => removeSockDir(sockPath)); // pre-drop failures; the broker removes it otherwise
    const nonce = randomBytes(16).toString('hex');
    let decoder: Decoder | null = null;
    const pcapServer = await startPcapReceiver(sockPath, nonce, (sock) => {
      decoder?.stop(); // a new capture instance (restart / iface switch) replaces the old stream
      decoder = startDecoder(backend, sock, localIps, ingest, (msg) =>
        ws.error('capture_error', msg.slice(0, 200)),
      );
    });

    const broker = fork(join(import.meta.dirname, 'priv-broker.ts'), [], {
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    });
    broker.on('message', (m: BrokerOut) => {
      switch (m.t) {
        case 'proc':
          setProcessTable(m.entries);
          break;
        case 'permission':
          ws.error('capture_permission', 'No capture permission — run with sudo (see README).');
          break;
        case 'err':
          ws.error('capture_error', m.msg);
          break;
        case 'notice':
          ws.notice('untrusted_binary', m.msg, true);
          break;
        case 'dead':
          restarts++;
          ws.error('capture_dead', 'Capture keeps dying — check permissions or the interface (see README).');
          break;
        case 'restarting':
          restarts++; // a decoder exit ends up here too: the broker's capturer dies with the stream
          ws.error('capture_error', 'Capture process exited — restarting…');
          break;
        case 'no_backend':
          ws.error('no_backend', 'No capture backend available — install Wireshark (tshark).');
          break;
      }
    });
    broker.on('exit', () => {
      if (!shuttingDown) ws.error('capture_dead', 'Capture broker exited unexpectedly. Restart Netport-Radar to resume capture.');
    });
    const sendBroker = (m: BrokerIn) => {
      try {
        broker.send(m);
      } catch {
        /* broker gone */
      }
    };
    // Resolved once, while still root; the broker spawns this exact path on every restart.
    const bin = resolvedPath(backend === 'tcpdump' ? 'tcpdump' : dumpcapPath());
    sendBroker({ t: 'init', backend, iface, sockPath, nonce, bin, processInfo: backend === 'tshark' && processInfoSupported() });
    sendProcessBoost = () => sendBroker({ t: 'boost' }); // the broker owns lsof
    dropPrivileges(target); // everything below this line runs as the invoking user
    assertPrivilegesDropped(true);
    return {
      switchTo: (next) => sendBroker({ t: 'switch', iface: next }),
      stop: () => {
        sendBroker({ t: 'stop' });
        broker.kill();
        decoder?.stop();
        pcapServer.close();
      },
    };
  }

  // Replay needs no root: drop first, so tshark reads the file as the invoking user.
  function startReplay(file: string, target: DropTarget | null): CaptureControl {
    if (target) dropPrivileges(target);
    assertPrivilegesDropped(!!target);
    const packets = readPcap(file);
    if (!packets.length) throw new Error(`no packets in ${file}`);
    console.log(`[replay] ${file}: ${packets.length} packets over ${((packets.at(-1)!.t - packets[0].t) / 1000).toFixed(1)}s; starts when the page connects`);
    let timer: ReturnType<typeof setInterval> | undefined;
    onFirstClient = () => {
      // Shift the capture to start now: the page animates on the wall clock.
      const shift = Date.now() - packets[0].t;
      for (const p of packets) p.t += shift;
      const r = (replay = makeReplay(packets, ingest, () => tracker.tick()));
      timer = setInterval(() => {
        r.advance(Date.now());
        if (r.done()) {
          console.log('[replay] end of capture; flights land as they time out');
          clearInterval(timer);
          // The capture is over, but the clock and the ticks carry on.
          timer = setInterval(() => r.advance(Date.now()), 50);
        }
      }, 50);
    };
    return { switchTo: () => {}, stop: () => clearInterval(timer) };
  }

  const dropTarget = resolveDropTarget();
  const capture: CaptureControl = pcapFile
    ? startReplay(pcapFile, dropTarget)
    : dropTarget
      ? await startBrokeredCapture(dropTarget)
      : startInlineCapture();
  if (!dropTarget && !pcapFile) {
    assertPrivilegesDropped(false);
    if (process.getuid?.() === 0) {
      console.warn('[security] running as root without the broker: packets are dissected as root (see README).');
    }
  }
  ws.markReady();

  // Control messages are cheap to send and expensive to serve (capture
  // restart + a geolocation request; a 200k-line export). One of each per 2s,
  // per connection, so one spamming client can't starve the others. Traceroute
  // is one-at-a-time hub-wide anyway; an export build blocks the event loop and
  // a switch changes global state, so those two share one hub-wide throttle.
  const lastControlBy = new WeakMap<object, Record<ClientMessage['type'], number>>();
  const sharedControl: Record<ClientMessage['type'], number> = { export: 0, switch_iface: 0, traceroute: 0 };
  ws.onClient = (msg, reply, client) => {
    const now = Date.now();
    let lastControl = lastControlBy.get(client);
    if (!lastControl) lastControlBy.set(client, (lastControl = { export: 0, switch_iface: 0, traceroute: 0 }));
    if (msg.type === 'switch_iface') {
      if (pcapFile) return; // a replay has no interface
      // Validate first: a no-op or bad switch must not use up everyone's slot.
      if (msg.iface === iface) return;
      if (!getInterfaces().includes(msg.iface)) {
        reply({ type: 'error', code: 'bad_iface', message: `Unknown interface "${msg.iface.slice(0, 32)}"` });
        return;
      }
    }
    if (msg.type === 'switch_iface' || msg.type === 'export') lastControl = sharedControl;
    if (now - lastControl[msg.type] < 2000) {
      if (msg.type === 'traceroute') reply({ type: 'traceroute_result', id: msg.id, hops: [], error: 'busy' });
      if (msg.type === 'export') {
        reply({ type: 'error', code: 'export_busy', message: 'Export not sent: the connection is busy. Try again in a moment.' });
      }
      return;
    }
    lastControl[msg.type] = now;
    if (msg.type === 'export') {
      reply({ type: 'log', ndjson: exportNdjson() });
    } else if (msg.type === 'switch_iface') {
      console.log(`[iface] switching to ${msg.iface}`);
      tracker.clear();
      resetLog();
      ws.reset();
      iface = msg.iface;
      backendInfo.iface = iface;
      sourceIpHits.clear();
      refreshHome();
      capture.switchTo(iface);
      publishHomes(); // re-derive the VPN flag for the new iface before init goes out
      ws.broadcastInit();
    } else if (msg.type === 'traceroute') {
      // The target comes from our own flow table, never from the wire.
      const flight = tracker.getFlight(msg.id);
      const { id } = msg;
      if (!flight) return reply({ type: 'traceroute_result', id, hops: [], error: 'not found' });
      if (flight.isLan) return reply({ type: 'traceroute_result', id, hops: [], error: 'unsupported' });
      void runTraceroute(flight.dstIp).then((r) => reply({ type: 'traceroute_result', id, ...r }));
    }
  };

  if (process.env.SERVE_DIST) {
    const distDir = join(import.meta.dirname, '..', 'dist');
    serveDist(distDir, HTTP_PORT, BIND_HOST);
    if (existsSync(distDir) && statSync(distDir).uid === 0 && process.getuid?.() !== 0) {
      console.warn('[serve] dist/ is owned by root (built under sudo). Fix: sudo chown -R "$USER" dist');
    }
    // Local open works on any bind; the token rides the URL so the page can
    // hand it to the WS (only set for non-local binds).
    openBrowser(`http://localhost:${HTTP_PORT}${TOKEN ? `/?token=${TOKEN}` : ''}`);
  }

  console.log(
    `Netport-Radar live · backend=${backend} dpi=${backendInfo.dpiMode} iface=${iface} ws=${WS_PORT}`,
  );

  const shutdown = () => {
    shuttingDown = true;
    clearInterval(clusterTimer);
    clearInterval(statsTimer);
    capture.stop();
    tracker.stop();
    ws.stop();
    // Opt-in: the log is a full record of who you talked to, so it only hits
    // disk when NETPORT_SESSION_LOG names a directory.
    const logDir = process.env.NETPORT_SESSION_LOG;
    const ndjson = logDir ? exportNdjson() : '';
    if (logDir && ndjson) {
      const file = join(logDir, `netport-radar-${new Date().toISOString().replace(/[:.]/g, '-')}.ndjson`);
      try {
        mkdirSync(logDir, { recursive: true, mode: 0o700 });
        writeFileSync(file, ndjson + '\n', { mode: 0o600 });
        console.log(`\n[log] session written to ${file}`);
      } catch (e) {
        console.error('[log] failed to write session log:', e);
      }
    }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[fatal]', err);
  process.exit(1);
});
