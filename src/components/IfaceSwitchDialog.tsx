import type { RefObject } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Button } from '@/components/ui/button';
import { liveControl } from '@/lib/live';

// Confirms a capture-interface switch (it clears the session), with an export-first option.
export default function IfaceSwitchDialog({
  pending,
  onClose,
  returnFocus,
}: {
  pending: string | null;
  onClose: () => void;
  returnFocus: RefObject<HTMLButtonElement | null>;
}) {
  const doSwitch = (withExport: boolean) => {
    if (pending) {
      if (withExport) liveControl.send({ type: 'export' });
      liveControl.send({ type: 'switch_iface', iface: pending });
    }
    onClose();
  };
  return (
    <Dialog.Root open={pending !== null} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-black/60" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-[60] w-[320px] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-zinc-700 bg-zinc-950 p-4 shadow-2xl outline-none"
          aria-modal="true"
          // Keep the app's global Esc handler from also deselecting/closing panels.
          onEscapeKeyDown={(e) => e.stopPropagation()}
          // No Dialog.Trigger: hand focus back to the interface picker.
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            returnFocus.current?.focus();
          }}
        >
          <Dialog.Title className="text-sm font-medium text-zinc-100">Switch to {pending}?</Dialog.Title>
          <Dialog.Description className="mt-1 text-xs text-zinc-400">This clears the current session.</Dialog.Description>
          <div className="mt-4 flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button size="sm" variant="ghost">
                Cancel
              </Button>
            </Dialog.Close>
            <Button size="sm" variant="outline" onClick={() => doSwitch(true)}>
              Export &amp; switch
            </Button>
            <Button size="sm" onClick={() => doSwitch(false)}>
              Switch
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
