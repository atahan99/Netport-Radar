// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { onShortcutKey } from '../src/lib/shortcuts';
import { useFiltersStore } from '../src/store/filters';
import { useFlightsStore } from '../src/store/flights';

// Dispatched on a real element so e.target is set, as it is for window listeners.
function press(key: string, target: Element = document.body, init: KeyboardEventInit = {}) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }));
}

describe('keyboard shortcuts', () => {
  beforeEach(() => {
    window.addEventListener('keydown', onShortcutKey);
    useFiltersStore.setState({ viewMode: '2d', aggregate: false, legendOpen: false, filterDrawerOpen: false, aboutOpen: false });
  });
  afterEach(() => {
    window.removeEventListener('keydown', onShortcutKey);
    document.body.innerHTML = '';
    useFlightsStore.setState({ selectedFlightId: null });
  });

  it('a held key switches the view once', () => {
    press('g');
    for (let i = 0; i < 5; i++) press('g', document.body, { repeat: true });
    expect(useFiltersStore.getState().viewMode).toBe('3d');
  });

  it('keys typed inside an open select or a modal dialog are not shortcuts', () => {
    for (const attr of ['data-radix-select-viewport', 'aria-modal="true"']) {
      document.body.innerHTML = `<div ${attr}><button>x</button></div>`;
      const inside = document.querySelector('button')!;
      press('a', inside);
      press('g', inside);
    }
    expect(useFiltersStore.getState()).toMatchObject({ aggregate: false, viewMode: '2d' });
  });

  it('shortcuts still work from the board list and non-modal panels', () => {
    document.body.innerHTML = '<div role="listbox"><button id="row">x</button></div><div role="dialog"><button id="p">x</button></div>';
    press('g', document.querySelector('#row')!);
    expect(useFiltersStore.getState().viewMode).toBe('3d');
    useFiltersStore.setState({ legendOpen: true });
    press('l', document.querySelector('#p')!);
    expect(useFiltersStore.getState().legendOpen).toBe(false);
  });

  it('? toggles the legend with Shift held, but not while typing or with another modifier', () => {
    press('?', document.body, { shiftKey: true });
    expect(useFiltersStore.getState().legendOpen).toBe(true);
    press('?', document.body, { shiftKey: true, repeat: true });
    expect(useFiltersStore.getState().legendOpen).toBe(true);
    press('?', document.body, { shiftKey: true });
    expect(useFiltersStore.getState().legendOpen).toBe(false);
    press('?', document.body, { shiftKey: true, ctrlKey: true });
    document.body.innerHTML = '<input />';
    const input = document.querySelector('input')!;
    input.focus();
    press('?', input, { shiftKey: true });
    expect(useFiltersStore.getState().legendOpen).toBe(false);
    // Shift is only ignored for ?: Shift+L stays free.
    press('L', document.body, { shiftKey: true });
    expect(useFiltersStore.getState().legendOpen).toBe(false);
  });

  it('Escape still works from inside a dialog, and modifiers are left alone', () => {
    document.body.innerHTML = '<div role="dialog"><button>x</button></div>';
    useFiltersStore.setState({ legendOpen: true });
    useFlightsStore.setState({ selectedFlightId: 'A' });
    press('Escape', document.querySelector('button')!);
    expect(useFiltersStore.getState().legendOpen).toBe(false);
    expect(useFlightsStore.getState().selectedFlightId).toBe('A'); // one layer per press
    press('f', document.body, { shiftKey: true });
    expect(useFiltersStore.getState().filterDrawerOpen).toBe(false);
  });
});
