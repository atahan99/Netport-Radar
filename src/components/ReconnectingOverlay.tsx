import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useConnectionStore } from '@/store/connection';
import { Button } from '@/components/ui/button';
import { liveReconnect } from '@/lib/live';

export default function ReconnectingOverlay() {
  const reconnecting = useConnectionStore((s) => s.reconnecting);
  const attempt = useConnectionStore((s) => s.attempt);
  // Local, not setReconnecting(false): the next failed retry sets that true again 3 s later.
  const [dismissed, setDismissed] = useState(false);
  if (!reconnecting && dismissed) setDismissed(false); // connected: the next outage shows again

  if (!reconnecting || dismissed) return null;

  return (
    <div
      className="absolute inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-black/95 animate-fade-in"
      role="alertdialog"
      aria-modal="true"
      aria-label="Reconnecting to the capture server"
    >
      <Loader2 className="h-8 w-8 animate-spin text-zinc-500" />
      <div className="text-center">
        <div className="text-sm text-zinc-200">Reconnecting…</div>
        <div className="font-mono text-xs text-zinc-500">Attempt {attempt} · retry 3s</div>
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" autoFocus onClick={() => liveReconnect.now()}>
          Try now
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setDismissed(true)}>
          Dismiss
        </Button>
      </div>
      {import.meta.env.VITE_DEMO === '1' && (
        <div className="absolute bottom-4 text-[10px] text-zinc-500">demo: press R to toggle</div>
      )}
    </div>
  );
}
