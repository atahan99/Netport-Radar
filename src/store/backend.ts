import { create } from 'zustand';
import type { BackendInfo, CaptureStats } from '@/types';

// Error codes that block all capture — the frontend shows a full-screen
// StartupOverlay for these. Other codes are non-blocking (banner / toast).
// A busy WS port can't be reported over that port; the server prints the fix and exits.
export const FATAL_CODES = new Set(['no_backend']);

// Live backend info (capture method / DPI mode / interface) for the metrics strip.
interface BackendStore {
  backend: BackendInfo | null;
  online: boolean;
  error: { code: string; message: string } | null;
  setBackend: (b: BackendInfo) => void;
  setOnline: (v: boolean) => void;
  setError: (e: { code: string; message: string } | null) => void;
  // Standing warnings, one per code (untrusted_binary, protocol_mismatch); the toolbar shows them.
  notices: { code: string; message: string }[];
  setNotice: (code: string, message: string | null) => void; // null removes it
  // Capture health from the server's periodic stats message; null in demo mode and while offline.
  stats: CaptureStats | null;
  setStats: (s: CaptureStats | null) => void;
  // Which tab the info card shows: the warning (true) or the credits.
  showNotice: boolean;
  setShowNotice: (v: boolean) => void;
}

export const useBackendStore = create<BackendStore>((set) => ({
  backend: null,
  online: false,
  error: null,
  setBackend: (backend) => set({ backend }),
  setOnline: (online) => set({ online }),
  setError: (error) => set({ error }),
  notices: [],
  setNotice: (code, message) =>
    set((s) => ({
      notices: [...s.notices.filter((n) => n.code !== code), ...(message === null ? [] : [{ code, message }])],
    })),
  stats: null,
  setStats: (stats) => set({ stats }),
  showNotice: false,
  setShowNotice: (showNotice) => set({ showNotice }),
}));
