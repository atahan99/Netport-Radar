// server/control.ts
// Decides what a client control message does: validation, rate limits and the
// reply. The side effects themselves are passed in by index.ts.

import type { ClientMessage, ServerMessage } from '../src/types.ts';
import type { TracerouteResult } from './traceroute.ts';

export interface ControlDeps {
  replay: boolean; // NETPORT_PCAP: there is no interface to switch
  currentIface(): string;
  interfaces(): string[];
  exportNdjson(): string;
  switchIface(iface: string): void;
  getFlight(id: string): { dstIp: string; isLan: boolean } | undefined;
  runTraceroute(ip: string): Promise<TracerouteResult>;
}

// Control messages are cheap to send and expensive to serve (capture
// restart + a geolocation request; a 200k-line export). One of each per 2s,
// per connection, so one spamming client can't starve the others. Traceroute
// is one-at-a-time hub-wide anyway; an export build blocks the event loop and
// a switch changes global state, so those two share one hub-wide throttle.
export function makeClientHandler(
  deps: ControlDeps,
): (msg: ClientMessage, reply: (m: ServerMessage) => void, client: object) => void {
  const lastControlBy = new WeakMap<object, Record<ClientMessage['type'], number>>();
  const sharedControl: Record<ClientMessage['type'], number> = { export: 0, switch_iface: 0, traceroute: 0 };
  return (msg, reply, client) => {
    const now = Date.now();
    let lastControl = lastControlBy.get(client);
    if (!lastControl) lastControlBy.set(client, (lastControl = { export: 0, switch_iface: 0, traceroute: 0 }));
    if (msg.type === 'switch_iface') {
      if (deps.replay) return; // a replay has no interface
      // Validate first: a no-op or bad switch must not use up everyone's slot.
      if (msg.iface === deps.currentIface()) return;
      if (!deps.interfaces().includes(msg.iface)) {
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
      reply({ type: 'log', ndjson: deps.exportNdjson() });
    } else if (msg.type === 'switch_iface') {
      deps.switchIface(msg.iface);
    } else if (msg.type === 'traceroute') {
      // The target comes from our own flow table, never from the wire.
      const flight = deps.getFlight(msg.id);
      const { id } = msg;
      if (!flight) return reply({ type: 'traceroute_result', id, hops: [], error: 'not found' });
      if (flight.isLan) return reply({ type: 'traceroute_result', id, hops: [], error: 'unsupported' });
      void deps.runTraceroute(flight.dstIp).then((r) => reply({ type: 'traceroute_result', id, ...r }));
    }
  };
}
