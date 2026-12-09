import { describe, it, expect } from 'vitest';
import { THEMES, THEME_BY_ID, resolveTheme, mapRecolorOf } from '../src/lib/themes';

// WCAG 2 contrast ratio of two #rrggbb colors.
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('themes', () => {
  it('exposes the six themes, indexable by id, Midnight first', () => {
    expect(THEMES.map((t) => t.id)).toEqual(['midnight', 'slate', 'daylight', 'terminal', 'earth', 'neon']);
    for (const t of THEMES) expect(THEME_BY_ID[t.id]).toBe(t);
  });

  it('gives every theme the map label, panel, board, direction and globe tokens', () => {
    const keys = ['mapLabel', 'panel', 'panelBorder', 'accent', 'inbound', 'boardBg', 'boardInk', 'flag', 'atmosphere'] as const;
    for (const t of THEMES) {
      expect(t.label.length).toBeGreaterThan(0);
      for (const k of keys) expect(t[k], `${t.id}.${k}`).toMatch(/^#[0-9a-f]{6}$/);
      expect(t.mapStyle).toBeTruthy();
    }
  });

  it('vector themes carry one land/water/border set for the 2D recolor and the globe', () => {
    for (const t of THEMES.filter((x) => x.id !== 'earth')) {
      expect(mapRecolorOf(t)).toEqual({ water: t.water, land: t.land, border: t.border, label: t.mapLabel });
    }
  });

  it('Earth keeps the photo earth (no recolor, night-lights globe)', () => {
    const e = THEME_BY_ID.earth;
    expect(mapRecolorOf(e)).toBeUndefined();
    expect(e.land).toBeUndefined();
    expect(e.globeImageUrl).toBe('/textures/earth-night.jpg');
  });

  it('text and marks reach their contrast floor on the surface they sit on', () => {
    for (const t of THEMES) {
      const at = (fg: string, bg: string, min: number, what: string) =>
        expect(contrast(fg, bg), `${t.id} ${what}`).toBeGreaterThanOrEqual(min);
      at(t.boardInk, t.boardBg, 4.5, 'board ink');
      at(t.accent, t.panel, 4.5, 'accent on panel');
      at(t.accent, t.boardBg, 4.5, 'accent on board');
      at(t.inbound, t.boardBg, 4.5, 'inbound on board');
      at(t.light ? '#ffffff' : '#000000', t.flag, 4.5, 'flag chip ink');
      at(t.flag, t.boardBg, 3, 'flag chip on board');
      if (t.land && t.water) {
        at(t.mapLabel, t.land, 4.5, 'map label on land');
        at(t.mapLabel, t.water, 4.5, 'map label on water');
        at(t.accent, t.land, 3, 'arc on land');
        at(t.accent, t.water, 3, 'arc on water');
      }
    }
  });
});

describe('resolveTheme', () => {
  it('maps removed themes to their successors', () => {
    const renamed = {
      matrix: 'terminal',
      amber: 'terminal',
      cyberpunk: 'neon',
      blueprint: 'slate',
      arctic: 'daylight',
      satellite: 'earth',
      night: 'earth',
    };
    for (const [old, now] of Object.entries(renamed)) expect(resolveTheme(old)).toBe(now);
  });

  it('keeps current names and sends anything else to Midnight', () => {
    for (const t of THEMES) expect(resolveTheme(t.id)).toBe(t.id);
    for (const bad of ['bogus', 'constructor', '', undefined, 7]) expect(resolveTheme(bad)).toBe('midnight');
  });
});
