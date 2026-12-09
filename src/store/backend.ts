import { create } from 'zustand';
import type { BackendInfo } from '@/types';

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
  // Standing warning the server repeats on every connect (untrusted_binary); the toolbar shows it.
  notice: string | null;
  setNotice: (message: string) => void;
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
  notice: null,
  setNotice: (notice) => set({ notice }),
  showNotice: false,
  setShowNotice: (showNotice) => set({ showNotice }),
}));
