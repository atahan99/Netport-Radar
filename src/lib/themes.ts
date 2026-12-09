// src/lib/themes.ts
// Color themes. Each theme is one object that sets the 2D map, the 3D globe,
// the HUD panels, the departures board and the flight direction colors
// together. applyTheme publishes the HUD tokens as CSS custom properties;
// index.css derives the secondary shades (rules, dim text, hover fills) from them.
//
// 2D map: the vector themes repaint the Carto style's layers (background,
// water, land, boundaries, labels) via MapLibre paint overrides. Daylight does
// that on the light Positron style, the others on dark-matter. Earth is Esri
// World Imagery raster. 3D globe: the same land/water/border colors through a
// shader remap, or the night-lights photo for Earth. Planes keep livery.

import type { StyleSpecification } from 'maplibre-gl';

export type ThemeName = 'midnight' | 'slate' | 'daylight' | 'terminal' | 'earth' | 'neon';

// Per-layer recolor applied by layer type to the vector basemap.
export interface MapRecolor {
  water: string;
  land: string;
  border: string;
  label: string;
}

export interface Theme {
  id: ThemeName;
  label: string;
  // Light theme: HUD panels use the light zinc remap in index.css, the globe gets a pale sky.
  light?: boolean;
  // Map and globe surface. Absent on a photo theme (Earth): imagery in 2D, the
  // untouched texture in 3D, no country polygons.
  water?: string;
  land?: string;
  border?: string; // country lines
  mapLabel: string; // basemap text
  panel: string; // HUD panel background (--panel)
  panelBorder: string; // (--panel-border)
  accent: string; // outbound flights, grouped arcs, focus (--theme-accent)
  inbound: string; // inbound flights (--in-color)
  boardBg: string; // (--board-bg)
  boardInk: string; // (--board-ink)
  flag: string; // SECURITY CHECK chip (--board-flag)
  atmosphere: string; // globe atmosphere glow
  atmosphereAlt?: number; // atmosphere thickness (default 0.16)
  globeImageUrl: string; // earth texture
  mapStyle: string | StyleSpecification; // 2D base style
}

const DARK = 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json';
const POSITRON = 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json';

// Real-Earth raster (Esri World Imagery — public, no key).
const EARTH_STYLE: StyleSpecification = {
  version: 8,
  glyphs: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/fonts/{fontstack}/{range}.pbf',
  sources: {
    esri: {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      attribution: 'Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics',
    },
  },
  // Dimmed so arcs, chips and labels stay readable over bright imagery.
  layers: [
    {
      id: 'esri',
      type: 'raster',
      source: 'esri',
      paint: { 'raster-brightness-max': 0.5, 'raster-saturation': -0.3 },
    },
  ],
};

const EARTH_DARK = '/textures/earth-dark.jpg';
const EARTH_NIGHT = '/textures/earth-night.jpg'; // NASA Black Marble (public domain)

export const THEMES: Theme[] = [
  {
    id: 'midnight',
    label: 'Midnight',
    water: '#1b232b',
    land: '#0d0f12',
    border: '#4b5563',
    mapLabel: '#8b93a1',
    panel: '#0b0d10',
    panelBorder: '#262b33',
    accent: '#5b9dff',
    inbound: '#34d399',
    boardBg: '#0b0d10',
    boardInk: '#ffb000',
    flag: '#ff5f3d',
    atmosphere: '#3a82ff',
    globeImageUrl: EARTH_DARK,
    mapStyle: DARK,
  },
  {
    id: 'slate',
    label: 'Slate',
    water: '#131a26',
    land: '#1e2836',
    border: '#44536a',
    mapLabel: '#93a1b5',
    panel: '#161d29',
    panelBorder: '#2c394b',
    accent: '#7aa2f7',
    inbound: '#73daca',
    boardBg: '#161d29',
    boardInk: '#e0af68',
    flag: '#f7768e',
    atmosphere: '#7aa2f7',
    globeImageUrl: EARTH_DARK,
    mapStyle: DARK,
  },
  {
    id: 'daylight',
    label: 'Daylight',
    light: true,
    // mapLabel, accent and inbound are a step darker than the first palette
    // (#56606b, #1f6feb, #1a7f37) to hold 4.5:1 on water, on the accent's own
    // tint chip and on the board's selected row.
    water: '#c9d6e2',
    land: '#f3efe6',
    border: '#aab2bb',
    mapLabel: '#525c67',
    panel: '#ffffff',
    panelBorder: '#d5d9de',
    accent: '#1b61ce',
    inbound: '#197934',
    boardBg: '#fffdf8',
    boardInk: '#24292f',
    flag: '#cf222e',
    atmosphere: '#aee3ff',
    atmosphereAlt: 0.12,
    globeImageUrl: EARTH_DARK,
    mapStyle: POSITRON,
  },
  {
    id: 'terminal',
    label: 'Terminal',
    water: '#050d09',
    land: '#0c1f15',
    border: '#1f6e42',
    mapLabel: '#58b47e',
    panel: '#07120c',
    panelBorder: '#17402a',
    accent: '#4ade80',
    inbound: '#a3e635',
    boardBg: '#07120c',
    boardInk: '#86efac',
    flag: '#fbbf24',
    atmosphere: '#4ade80',
    globeImageUrl: EARTH_DARK,
    mapStyle: DARK,
  },
  {
    id: 'earth',
    label: 'Earth',
    mapLabel: '#e5edf5',
    panel: '#0b1016',
    panelBorder: '#2a3440',
    accent: '#7dd3fc',
    inbound: '#86efac',
    boardBg: '#0b1016',
    boardInk: '#ffd08a',
    flag: '#ff7a59',
    atmosphere: '#6fa8ff',
    globeImageUrl: EARTH_NIGHT, // city lights; photo path (no land/water remap)
    mapStyle: EARTH_STYLE,
  },
  {
    id: 'neon',
    label: 'Neon',
    water: '#0d0a1c',
    land: '#1a1433',
    border: '#6d4fc4',
    mapLabel: '#a99ad8',
    panel: '#110d22',
    panelBorder: '#2e2552',
    accent: '#f472b6',
    inbound: '#22d3ee',
    boardBg: '#110d22',
    boardInk: '#f0abfc',
    flag: '#fde047',
    atmosphere: '#f472b6',
    atmosphereAlt: 0.2,
    globeImageUrl: EARTH_DARK,
    mapStyle: DARK,
  },
];

export const THEME_BY_ID: Record<ThemeName, Theme> = Object.fromEntries(
  THEMES.map((t) => [t.id, t]),
) as Record<ThemeName, Theme>;

// Themes removed in the six-theme lineup, mapped to their successors so a
// stored name keeps working.
const RENAMED: Record<string, ThemeName> = {
  matrix: 'terminal',
  amber: 'terminal',
  cyberpunk: 'neon',
  blueprint: 'slate',
  arctic: 'daylight',
  satellite: 'earth',
  night: 'earth',
};

/** A stored theme name as a current one: renamed themes go to their successor, unknown ones to Midnight. */
export function resolveTheme(name: unknown): ThemeName {
  if (typeof name !== 'string') return 'midnight';
  if (Object.hasOwn(THEME_BY_ID, name)) return name as ThemeName;
  return Object.hasOwn(RENAMED, name) ? RENAMED[name] : 'midnight';
}

/** The basemap recolor for a theme, or undefined for a photo theme. */
export function mapRecolorOf(t: Theme): MapRecolor | undefined {
  return t.water && t.land && t.border
    ? { water: t.water, land: t.land, border: t.border, label: t.mapLabel }
    : undefined;
}

export function applyTheme(name: ThemeName): void {
  const t = THEME_BY_ID[resolveTheme(name)];
  const r = document.documentElement;
  r.dataset.theme = t.id;
  r.dataset.themeMode = t.light ? 'light' : 'dark';
  r.style.colorScheme = t.light ? 'light' : 'dark';
  const vars: Record<string, string> = {
    '--theme-accent': t.accent,
    '--theme-bg': t.water ?? '#000000',
    '--in-color': t.inbound,
    '--panel': t.panel,
    '--panel-border': t.panelBorder,
    '--board-bg': t.boardBg,
    '--board-ink': t.boardInk,
    '--board-flag': t.flag,
  };
  for (const [k, v] of Object.entries(vars)) r.style.setProperty(k, v);
}
