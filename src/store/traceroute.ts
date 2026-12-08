import { create } from 'zustand';

export interface Hop {
  n: number;
  ip?: string;
  ms?: number;
}
export interface TracerouteResult {
  id: string;
  hops: Hop[];
  error?: string;
}
interface Entry {
  running: boolean;
  hops?: Hop[];
  error?: string;
}

// Longer than the server's 40 s hard timeout; covers a silently dropped (rate-limited) request.
export const TRACEROUTE_CLIENT_TIMEOUT_MS = 45_000;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

interface TracerouteStore {
  byId: Record<string, Entry>;
  start: (id: string) => void;
  finish: (msg: TracerouteResult) => void;
  reset: () => void;
}

export const useTracerouteStore = create<TracerouteStore>((set) => ({
  byId: {},
  start: (id) => {
    clearTimeout(timers.get(id));
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id);
        set((s) =>
          s.byId[id]?.running ? { byId: { ...s.byId, [id]: { running: false, error: 'timeout' } } } : s,
        );
      }, TRACEROUTE_CLIENT_TIMEOUT_MS),
    );
    set((s) => ({ byId: { ...s.byId, [id]: { running: true } } }));
  },
  finish: (msg) => {
    clearTimeout(timers.get(msg.id));
    timers.delete(msg.id);
    set((s) => ({
      byId: { ...s.byId, [msg.id]: { running: false, hops: msg.hops, error: msg.error } },
    }));
  },
  reset: () => {
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
    set({ byId: {} });
  },
}));
