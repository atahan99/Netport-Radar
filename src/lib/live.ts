// src/lib/live.ts
// useLiveFlights() — WebSocket client for the capture backend.
// Server owns phase + metrics; the client animates arcProgress (visual) from
// the phase + elapsed time, mirroring the demo's rAF loop.

import { useEffect } from 'react';
import { PROTOCOL_VERSION, WS_PORT, type ClientMessage } from '@/types';
import { useFlightsStore } from '@/store/flights';
import { useConnectionStore } from '@/store/connection';
import { useBackendStore, FATAL_CODES } from '@/store/backend';
import { useToastStore } from '@/store/toasts';
import { useDiagnosticsStore } from '@/store/diagnostics';
import { arcProgressLive, STORE_PUSH_MS } from '@/lib/anim';
import { CRUISE_MS, CRUISE_TARGET, DESCENT_MS, LANDED_TTL_MS, MAX_LANDED } from '@/config';
import { downloadFile } from '@/lib/utils';
import { useTracerouteStore } from '@/store/traceroute';
import { LiveState, isFlight, parseServerMessage, type LiveFlight } from '@/lib/live-state';

// Control handle — live while the socket is open so the UI (MetricsStrip) can
// request an interface switch / log export.
export const liveControl: { send: (m: ClientMessage) => void } = { send: () => {} };

// Reconnect-now handle for the ReconnectingOverlay's "Try now" button.
export const liveReconnect: { now: () => void } = { now: () => {} };

// Token only present when the server is bound beyond loopback (it rides the
// page URL from the server's printed link). Move it into sessionStorage and out
// of the address bar so it doesn't linger in history, screenshots or exports.
const TOKEN_KEY = 'netport-radar:token';
function stashUrlToken(): void {
  const url = new URL(location.href);
  const token = url.searchParams.get('token');
  if (token === null) return;
  sessionStorage.setItem(TOKEN_KEY, token);
  url.searchParams.delete('token');
  history.replaceState(history.state, '', url);
}

export function useLiveFlights(enabled: boolean): void {
  const setFlights = useFlightsStore((s) => s.setFlights);
  const setHomeAirports = useFlightsStore((s) => s.setHomeAirports);

  useEffect(() => {
    if (!enabled) return;
    stashUrlToken();

    const state = new LiveState();
    const flights = state.flights;
    const conn = useConnectionStore.getState();
    const backend = useBackendStore.getState();
    let ws: WebSocket | null = null;
    let raf = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let lastPush = 0;
    let pushPending = false; // force an immediate store push (membership/phase change)
    let dirty = false; // server data changed since the last push; an idle session pushes nothing
    let closed = false;

    // keep: snapshot id → startedAt (ids repeat after a server restart, start times don't)
    const resetFlights = (keep: Map<string, number>) => {
      // Flights the server no longer tracks (landed, or finished while we were disconnected)
      // won't come back in the snapshot; retire them so session stats keep them.
      useFlightsStore.getState().retire(flights.filter((f) => f.phase === 'landed' || keep.get(f.id) !== f.startedAt));
      state.clear();
      useTracerouteStore.getState().reset(); // callsign ids repeat after a server restart
      arcProgressLive.clear();
      useFlightsStore.getState().selectFlight(null); // ids may collide after a server restart
      pushPending = true;
    };

    const animate = (lf: LiveFlight, now: number) => {
      const dt = now - lf.phaseStartedAt;
      if (lf.phase === 'taxi') lf.arcProgress = 0;
      else if (lf.phase === 'cruise')
        lf.arcProgress = Math.min(CRUISE_TARGET, lf.cruiseBase + (dt / CRUISE_MS) * CRUISE_TARGET);
      else if (lf.phase === 'descent')
        lf.arcProgress = Math.min(1, lf.cruiseBase + (dt / DESCENT_MS) * (1 - lf.cruiseBase));
      else if (lf.phase === 'landed') lf.arcProgress = 1;
      // hold: keep current arcProgress
    };

    const loop = (now: number) => {
      // Reschedule first-class: one bad frame must not stop the animation for good.
      try {
        // Per-frame: animate arcProgress into the animation channel (the views
        // read this every frame for smooth motion). The store is pushed at most at 10Hz.
        for (const lf of flights) {
          animate(lf, now);
          arcProgressLive.set(lf.id, lf.arcProgress);
        }
        if (pushPending || (dirty && now - lastPush >= STORE_PUSH_MS)) {
          pushPending = false;
          dirty = false;
          lastPush = now;
          setFlights(flights.slice());
        }
      } finally {
        raf = requestAnimationFrame(loop);
      }
    };
    raf = requestAnimationFrame(loop);

    // On a timer, not in the rAF loop: rAF stops in a hidden tab while the socket keeps appending.
    const pruneTimer = setInterval(() => {
      const gone = state.pruneLanded(performance.now(), LANDED_TTL_MS, MAX_LANDED);
      if (gone.length === 0) return;
      for (const f of gone) arcProgressLive.delete(f.id);
      useFlightsStore.getState().retire(gone);
      setFlights(flights.slice()); // pushed here so a hidden tab's store shrinks too
    }, 2000);

    const connect = () => {
      conn.bumpAttempt(); // count each real attempt (drives the overlay's counter)
      useDiagnosticsStore.getState().setWsState('connecting');
      const token = sessionStorage.getItem(TOKEN_KEY);
      const sock = new WebSocket(
        `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.hostname}:${WS_PORT}${token ? `/?token=${encodeURIComponent(token)}` : ''}`,
      );
      ws = sock;
      // Every handler checks it still belongs to the current socket: a socket
      // replaced by "Try now" must not flip state, clobber liveControl, or
      // schedule another reconnect.
      const current = () => ws === sock;
      sock.onopen = () => {
        if (!current()) return;
        conn.connected();
        backend.setOnline(true);
        useDiagnosticsStore.getState().setWsState('connected');
        liveControl.send = (m) => sock.send(JSON.stringify(m));
      };
      sock.onmessage = (ev) => {
        if (!current()) return;
        const msg = parseServerMessage(ev.data);
        if (!msg) return;
        const now = performance.now();
        if (msg.type === 'init') {
          // Authoritative snapshot: drop whatever we had (stale after an outage,
          // or colliding ids after a server restart) and start from the server's.
          resetFlights(new Map(msg.flights.filter(isFlight).map((f) => [f.id, f.startedAt])));
          state.seed(msg.flights, now);
          setHomeAirports(msg.homeAirports);
          backend.setBackend(msg.backend);
          backend.setError(null);
          // A server older than the field sends none: that is a mismatch too.
          const theirs: unknown = msg.protocol;
          backend.setNotice(
            'protocol_mismatch',
            theirs === PROTOCOL_VERSION
              ? null
              : `This page and the server are different builds (page protocol ${PROTOCOL_VERSION}, server ${typeof theirs === 'number' ? theirs : 'unknown'}). Rebuild, restart the server and reload the page.`,
          );
        } else if (msg.type === 'stats') {
          backend.setStats(msg.stats);
        } else if (msg.type === 'home_update') {
          setHomeAirports(msg.homeAirports);
        } else if (msg.type === 'batch') {
          for (const e of msg.events) if (state.apply(e, now)) pushPending = true;
          if (msg.events.length) dirty = true;
          // A new flight means capture works again (the supervisor retries a dead capture).
          if (useBackendStore.getState().error?.code === 'capture_dead' && msg.events.some((e) => e?.event === 'opened')) {
            backend.setError(null);
          }
        } else if (msg.type === 'reset') {
          resetFlights(new Map());
        } else if (msg.type === 'traceroute_result') {
          useTracerouteStore.getState().finish(msg);
        } else if (msg.type === 'log') {
          downloadFile(msg.ndjson, 'application/x-ndjson', 'ndjson');
        } else if (msg.type === 'error') {
          // Fatal (blocking overlay) + sticky banner codes hold the error field;
          // the standing root-binary warning is a notice the user dismisses once;
          // transient capture hiccups surface as a self-dismissing toast.
          if (msg.code === 'untrusted_binary') {
            backend.setNotice(msg.code, msg.message);
          } else if (
            FATAL_CODES.has(msg.code) ||
            msg.code === 'capture_permission' ||
            msg.code === 'capture_dead'
          ) {
            backend.setError({ code: msg.code, message: msg.message });
          } else {
            useToastStore.getState().push(msg.message, 'warn');
          }
        }
      };
      sock.onerror = () => {
        if (!current()) return;
        useDiagnosticsStore.getState().recordWsError('WebSocket connection error');
        useToastStore.getState().push('WebSocket connection error — retrying…', 'warn');
        sock.close();
      };
      sock.onclose = (ev) => {
        if (!current()) return;
        backend.setOnline(false);
        backend.setStats(null); // stale numbers must not look live
        liveControl.send = () => {};
        useDiagnosticsStore.getState().recordWsClose(ev.code, ev.reason);
        if (!closed && ev.code !== 1000) {
          useToastStore.getState().push(
            `WebSocket disconnected (code ${ev.code}) — retrying…`,
            'warn',
          );
        }
        if (closed) return;
        conn.setReconnecting(true);
        clearTimeout(retry);
        retry = setTimeout(connect, 3000);
      };
    };
    connect();

    // "Try now" in the reconnecting overlay: skip the 3s backoff and retry now.
    liveReconnect.now = () => {
      if (closed) return;
      clearTimeout(retry);
      const old = ws;
      ws = null; // detach first so the old socket's late onclose is ignored
      old?.close();
      connect();
    };

    return () => {
      closed = true;
      liveControl.send = () => {};
      liveReconnect.now = () => {};
      cancelAnimationFrame(raf);
      clearInterval(pruneTimer);
      clearTimeout(retry);
      const old = ws;
      ws = null;
      old?.close();
      arcProgressLive.clear();
    };
  }, [enabled, setFlights, setHomeAirports]);
}
