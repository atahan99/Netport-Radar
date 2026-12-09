// src/lib/shortcuts.ts
// Global keyboard shortcuts (window keydown), kept out of App so they can be tested.

import { useFiltersStore } from '@/store/filters';
import { useFlightsStore } from '@/store/flights';
import { getRenderQueueMemo } from '@/lib/render-queue';
import { locateFlight } from '@/lib/locate';

// Step selection through the on-screen flights: a keyboard alternative to
// clicking individual planes on the canvas. The new selection is announced by
// SceneAnnouncer's live region and centered in the active view.
function cycleFlight(dir: 1 | -1): void {
  const fs = useFlightsStore.getState();
  const { mainQueue, dnsQueue } = getRenderQueueMemo(fs.flights, useFiltersStore.getState());
  const list = [...mainQueue, ...dnsQueue];
  if (list.length === 0) return;
  const idx = list.findIndex((f) => f.id === fs.selectedFlightId);
  const nextIdx =
    idx < 0 ? (dir > 0 ? 0 : list.length - 1) : (idx + dir + list.length) % list.length;
  const next = list[nextIdx];
  fs.selectFlight(next.id);
  locateFlight(
    next,
    fs.homeAirports.find((a) => a.id === next.homeAirportId),
  );
}

// Keyboard shortcuts stay out of the way while the user types (app search).
function isTyping(): boolean {
  const el = document.activeElement as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
}

// Esc priority: close about, else the legend, else the filter drawer, else deselect.
export function onShortcutKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    const f = useFiltersStore.getState();
    if (f.aboutOpen) f.setAbout(false);
    else if (f.legendOpen) f.setLegend(false);
    else if (f.filterDrawerOpen) f.toggleFilterDrawer();
    else if (useFlightsStore.getState().selectedFlightId) {
      useFlightsStore.getState().selectFlight(null);
    }
    return;
  }
  // Keys typed into an open select (typeahead) or a modal dialog belong to it. The board
  // list and the non-modal panels keep the shortcuts: L must still close the legend.
  if (e.target instanceof Element && e.target.closest('[data-radix-select-viewport],[aria-modal=true]')) return;
  const typing = isTyping();
  // ? toggles the legend. It is Shift+/ on most layouts, so it is matched by the key
  // produced and Shift is not treated as a modifier here.
  if (e.key === '?' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
    if (!e.repeat) useFiltersStore.getState().toggleLegend();
    return;
  }
  // Single-key shortcuts: F filters, L legend, G 2D/3D, A grouping. Never while
  // typing or with a modifier held (Shift+F is the dev FPS overlay).
  if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
    if (e.repeat) return; // a held key must not flip a toggle at the repeat rate
    const f = useFiltersStore.getState();
    const k = e.key.toLowerCase();
    if (k === 'f') return f.toggleFilterDrawer();
    if (k === 'l') return f.toggleLegend();
    if (k === 'g') return f.setViewMode(f.viewMode === '2d' ? '3d' : '2d');
    if (k === 'a') return f.toggleAggregate();
  }
  // [ / ] step backward / forward through the on-screen flights: keyboard
  // access to planes (the canvas markers aren't individually focusable).
  if (e.key === '[' || e.key === ']') {
    if (typing) return; // don't hijack typing in the app-search field
    e.preventDefault();
    cycleFlight(e.key === ']' ? 1 : -1);
  }
}
