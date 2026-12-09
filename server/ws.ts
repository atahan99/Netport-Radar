// server/ws.ts
// WebSocket hub. Streams FlightEvents (batched every 100ms) + a tiny control
// channel back. Security gate lives here: loopback binds allow only local
// browser origins (blocks cross-site WebSocket hijack from arbitrary websites —
// browsers don't apply CORS to WS); non-local binds require the boot token.

import { WebSocketServer, WebSocket } from 'ws';
import type { IncomingMessage } from 'http';
import { timingSafeEqual } from 'crypto';
import { WS_FLUSH_MS, WS_MAX_PAYLOAD, WS_SKIP_BUFFERED, WS_DROP_BUFFERED } from './config.ts';
import { PROTOCOL_VERSION } from '../src/types.ts';
import type {
  BackendInfo,
  CaptureStats,
  ClientMessage,
  Flight,
  FlightEvent,
  HomeAirport,
  ServerMessage,
} from '../src/types.ts';

export interface WsHubOpts {
  host: string;
  token: string | null; // null = loopback mode (origin check only)
  ready?: boolean; // false = refuse connections until markReady() (default true)
}

const MAX_IFACE_LEN = 64;
const MAX_FLIGHT_ID_LEN = 32;

// Inbound frames are untrusted (any local process can connect in loopback mode).
// Anything that isn't exactly a known ClientMessage is dropped.
export function parseClientMessage(raw: string): ClientMessage | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const m = v as Record<string, unknown>;
  if (m.type === 'export') return { type: 'export' };
  if (
    m.type === 'switch_iface' &&
    typeof m.iface === 'string' &&
    m.iface.length > 0 &&
    m.iface.length <= MAX_IFACE_LEN
  ) {
    return { type: 'switch_iface', iface: m.iface };
  }
  if (m.type === 'traceroute' && typeof m.id === 'string' && m.id.length > 0 && m.id.length <= MAX_FLIGHT_ID_LEN) {
    return { type: 'traceroute', id: m.id };
  }
  return null;
}

function tokenMatches(given: string | null, expected: string): boolean {
  if (given === null) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const rejectedOrigins = new Set<string>(); // log each offender once

export function verifyClient(
  opts: WsHubOpts,
  info: { origin?: string; req: IncomingMessage },
): boolean {
  if (opts.token !== null) {
    // Exposed beyond loopback: the token is the only gate. Origin headers are
    // browser-controlled and can be forged by non-browser LAN clients.
    try {
      const url = new URL(info.req.url ?? '/', 'ws://x');
      return tokenMatches(url.searchParams.get('token'), opts.token);
    } catch {
      return false; // a target like "//:1" does not parse; it must not throw pre-auth
    }
  }
  // Loopback: reachable only from this machine. Remaining threat is a hostile
  // website in the user's own browser — so require a local Origin. No Origin
  // header (node scripts, CLI tools) is fine: same-user local processes.
  const origin = info.origin;
  if (!origin) return true;
  try {
    if (LOCAL_HOSTNAMES.has(new URL(origin).hostname)) return true;
  } catch {
    /* malformed origin → reject */
  }
  if (rejectedOrigins.size < 100 && !rejectedOrigins.has(origin)) {
    rejectedOrigins.add(origin);
    console.warn(`[security] rejected WS connection from origin ${origin}`);
  }
  return false;
}

const EXPORT_DEADLINE_MS = 60_000;
const MAX_CLIENTS = 16;

export class WsHub {
  private wss: WebSocketServer;
  private queue: FlightEvent[] = [];
  private flushTimer: ReturnType<typeof setInterval>;
  private ready: boolean;
  private lastError: { code: string; message: string } | null = null;
  private standing: { code: string; message: string }[] = []; // notices every later client also gets
  private needsResync = new WeakSet<WebSocket>(); // missed a message → owes a fresh init
  // Export frame still draining. A Set, not per-socket: one export at a time in the
  // whole hub, so clients that never read can't each pin ~80 MB.
  private exporting = new Set<WebSocket>();
  private skipped = 0; // messages withheld from slow clients, for the stats message
  onClient: ((msg: ClientMessage, reply: (m: ServerMessage) => void, client: WebSocket) => void) | null = null;

  private getInit: () => { homeAirports: HomeAirport[]; backend: BackendInfo; flights: Flight[] };

  constructor(port: number, getInit: () => { homeAirports: HomeAirport[]; backend: BackendInfo; flights: Flight[] }, opts: WsHubOpts) {
    this.getInit = getInit;
    this.ready = opts.ready ?? true;
    this.wss = new WebSocketServer({
      port,
      host: opts.host,
      maxPayload: WS_MAX_PAYLOAD, // ClientMessage is tiny; bound hostile frames
      // Refuse everyone until markReady(): under sudo the hub starts while the
      // process is still root, and nothing should be served before the drop.
      verifyClient: (info: { origin?: string; req: IncomingMessage }) =>
        this.ready && this.wss.clients.size < MAX_CLIENTS && verifyClient(opts, info),
    });
    // Belt-and-suspenders: the preflight in index.ts catches a busy port, but
    // guard the 'error' event too so a late EADDRINUSE can't crash uncaught.
    this.wss.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`[fatal] WS port ${port} is already in use.`);
        process.exit(1);
      }
      console.error('[ws]', err.message);
    });
    this.wss.on('connection', (ws) => {
      // Per-connection socket errors (oversized frame → maxPayload, abrupt
      // disconnect) must be handled or they bubble up as an uncaught exception
      // and can crash the process. The socket is torn down by ws either way.
      ws.on('error', () => {});
      this.sendInit(ws);
      ws.on('message', (data) => {
        const msg = parseClientMessage(data.toString());
        if (!msg) return;
        // Refuse before onClient builds the (up to ~80 MB) export string.
        if (msg.type === 'export' && this.rejectBusyExport(ws)) return;
        try {
          this.onClient?.(msg, (reply) => this.sendTo(ws, reply), ws);
        } catch (e) {
          // A handler bug must not take the whole capture server down.
          console.error('[ws] client message handler failed:', e);
        }
      });
    });
    this.flushTimer = setInterval(() => this.flush(), WS_FLUSH_MS);
  }

  enqueue(e: FlightEvent): void {
    this.queue.push(e);
  }

  homeUpdate(homeAirports: HomeAirport[]): void {
    this.broadcast({ type: 'home_update', homeAirports });
  }

  broadcastInit(): void {
    this.broadcast({ type: 'init', protocol: PROTOCOL_VERSION, ...this.getInit() });
  }

  stats(stats: Omit<CaptureStats, 'wsSkipped'>): void {
    this.broadcast({ type: 'stats', stats: { ...stats, wsSkipped: this.skipped } });
  }

  reset(): void {
    this.lastError = null;
    this.queue = []; // events from the old capture must not follow the reset
    this.broadcast({ type: 'reset' });
  }

  // Capture is healthy again: stop replaying the stale error to new clients.
  clearError(): void {
    this.lastError = null;
  }

  error(code: string, message: string): void {
    this.lastError = { code, message };
    this.broadcast({ type: 'error', code, message });
  }

  // A one-off warning (the client shows a toast): not replayed to late joiners,
  // and not cleared by the next packet the way a capture error is. `standing`
  // replays it to every later client instead (boot-time security warnings).
  notice(code: string, message: string, standing = false): void {
    if (standing) this.standing.push({ code, message });
    this.broadcast({ type: 'error', code, message });
  }

  private flush(): void {
    if (this.queue.length === 0) return;
    const events = this.queue;
    this.queue = [];
    this.broadcast({ type: 'batch', events });
  }

  markReady(): void {
    this.ready = true;
  }

  // init is authoritative on the client (full reset + reseed); the error
  // follows because applying init clears the client's sticky error.
  private sendInit(ws: WebSocket): void {
    this.sendTo(ws, { type: 'init', protocol: PROTOCOL_VERSION, ...this.getInit() });
    for (const n of this.standing) this.sendTo(ws, { type: 'error', ...n });
    if (this.lastError) this.sendTo(ws, { type: 'error', ...this.lastError });
  }

  // Accepted costs: every export ends in a full init (client re-seeds), and a
  // client slower than one init per drain only ever gets inits; both bounded.
  // Backpressure: a client that stops reading must not grow our buffer without
  // limit. Skip its messages past 1 MB buffered; disconnect it past 8 MB. A
  // skipped message (e.g. a `closed` event) is never replayed, so a client that
  // missed one gets a fresh init as soon as it has drained.
  private push(ws: WebSocket, data: string): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    // A large export legitimately fills the buffer: hold traffic, don't drop the client.
    if (this.exporting.has(ws)) {
      this.needsResync.add(ws);
      return;
    }
    if (ws.bufferedAmount > WS_DROP_BUFFERED) {
      ws.terminate();
      return;
    }
    if (ws.bufferedAmount > WS_SKIP_BUFFERED) {
      this.needsResync.add(ws);
      this.skipped++;
      return;
    }
    if (this.needsResync.delete(ws)) this.sendInit(ws);
    ws.send(data);
  }

  private sendTo(ws: WebSocket, msg: ServerMessage): void {
    if (msg.type === 'log') this.sendExport(ws, JSON.stringify(msg));
    else this.push(ws, JSON.stringify(msg));
  }

  // The export (up to ~80 MB) bypasses the slow-client skip so it is never
  // silently dropped; a client already behind or mid-export gets an explicit error.
  private sendExport(ws: WebSocket, data: string): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (this.rejectBusyExport(ws)) return;
    this.exporting.add(ws);
    // A client that stops reading must not pin the frame forever.
    const deadline = setTimeout(() => this.exporting.has(ws) && ws.terminate(), EXPORT_DEADLINE_MS);
    // Fires once the frame is written out, or with an error if the socket closes.
    ws.send(data, () => {
      clearTimeout(deadline);
      this.exporting.delete(ws);
    });
  }

  // Sent directly, not via push(): push would hold or skip it for exactly the
  // clients this is for (behind, or mid-export).
  private rejectBusyExport(ws: WebSocket): boolean {
    if (this.exporting.size === 0 && ws.bufferedAmount <= WS_SKIP_BUFFERED) return false;
    // This send skips push()'s limit: a client that never reads must not grow the buffer by asking again.
    if (ws.bufferedAmount > WS_DROP_BUFFERED) {
      ws.terminate();
      return true;
    }
    const busy: ServerMessage = {
      type: 'error',
      code: 'export_busy',
      message: 'Export not sent: the connection is busy. Try again in a moment.',
    };
    ws.send(JSON.stringify(busy));
    return true;
  }

  private broadcast(msg: ServerMessage): void {
    const data = JSON.stringify(msg);
    for (const client of this.wss.clients) this.push(client, data);
  }

  stop(): void {
    clearInterval(this.flushTimer);
    this.wss.close();
  }
}
