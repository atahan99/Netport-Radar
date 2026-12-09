// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
import { applyTheme, THEME_BY_ID, type ThemeName } from '../src/lib/themes';
import { useFiltersStore } from '../src/store/filters';

describe('applyTheme', () => {
  beforeEach(() => {
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.style.cssText = '';
  });

  it('sets the data-theme attribute and publishes the theme tokens as CSS variables', () => {
    applyTheme('terminal');
    const r = document.documentElement;
    const t = THEME_BY_ID.terminal;
    expect(r.dataset.theme).toBe('terminal');
    const published = {
      '--theme-accent': t.accent,
      '--theme-bg': t.water,
      '--in-color': t.inbound,
      '--panel': t.panel,
      '--panel-border': t.panelBorder,
      '--board-bg': t.boardBg,
      '--board-ink': t.boardInk,
      '--board-flag': t.flag,
    };
    for (const [k, v] of Object.entries(published)) expect(r.style.getPropertyValue(k), k).toBe(v);
  });

  it('applies the successor of a removed theme', () => {
    applyTheme('matrix' as ThemeName);
    expect(document.documentElement.dataset.theme).toBe('terminal');
  });

  it('falls back to Midnight for an unknown theme id', () => {
    applyTheme('bogus' as ThemeName);
    expect(document.documentElement.dataset.theme).toBe('midnight');
  });

  it('marks light themes so HUD panels switch to light surfaces', () => {
    applyTheme('daylight');
    expect(document.documentElement.dataset.themeMode).toBe('light');
    applyTheme('neon');
    expect(document.documentElement.dataset.themeMode).toBe('dark');
  });

  it('only Daylight is a light theme', () => {
    expect(Object.values(THEME_BY_ID).filter((t) => t.light).map((t) => t.id)).toEqual(['daylight']);
  });

  it('the filters store rehydrates a stored old theme name as its successor', async () => {
    sessionStorage.setItem('netport-filters', JSON.stringify({ state: { theme: 'arctic', showDNS: false }, version: 0 }));
    await useFiltersStore.persist.rehydrate();
    expect(useFiltersStore.getState().theme).toBe('daylight');
    expect(useFiltersStore.getState().showDNS).toBe(false);
    useFiltersStore.getState().reset();
  });
});
