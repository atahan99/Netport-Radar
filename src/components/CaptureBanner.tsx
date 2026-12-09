import { X } from 'lucide-react';
import { useBackendStore } from '@/store/backend';

// Non-blocking banner for capture-layer problems while the WS is up (online):
// capture_permission (needs sudo) and capture_dead (cleared when a new flight shows capture works again).
// Fatal problems (no_backend) use the blocking StartupOverlay;
// connection loss uses ReconnectingOverlay.
const BANNER_CODES = new Set(['capture_permission', 'capture_dead']);

// Standing server warning (root runs a capture binary a user could replace). The server
// repeats it on every connect; it stays until dismissed, then stays away for the session.
function StandingNotice() {
  const notice = useBackendStore((s) => s.notice);
  const dismissed = useBackendStore((s) => s.noticeDismissed);
  const dismiss = useBackendStore((s) => s.dismissNotice);
  if (!notice || dismissed) return null;
  return (
    <div className="pointer-events-auto flex max-w-[min(32rem,calc(100vw-2rem))] items-start gap-2 rounded-md border border-amber-700/60 bg-amber-950/90 px-3 py-1.5 text-xs text-amber-200 backdrop-blur-sm">
      <span aria-hidden="true">⚠</span>
      <span className="leading-snug">{notice}</span>
      <button
        onClick={dismiss}
        className="-my-1 -mr-1.5 shrink-0 rounded p-1.5 opacity-70 outline-none hover:opacity-100 focus-visible:ring-2 focus-visible:ring-amber-300"
        aria-label="Dismiss warning"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  );
}

export default function CaptureBanner() {
  return (
    <>
      <StandingNotice />
      <CaptureError />
    </>
  );
}

function CaptureError() {
  const error = useBackendStore((s) => s.error);
  const online = useBackendStore((s) => s.online);
  if (!error || !online || !BANNER_CODES.has(error.code)) return null;
  const dead = error.code === 'capture_dead';
  const tone = dead
    ? 'border-red-700/60 bg-red-950/90 text-red-200'
    : 'border-amber-700/60 bg-amber-950/90 text-amber-200';
  return (
    <div
      className={`pointer-events-auto max-w-[calc(100vw-2rem)] rounded-md border px-3 py-1.5 text-xs backdrop-blur-sm ${tone}`}
    >
      <span aria-hidden="true">⚠</span> {error.message}
    </div>
  );
}
