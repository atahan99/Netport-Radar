// src/lib/map-recolor.ts
// Pure decision for how a theme recolors a vector basemap paint property,
// by layer type. Extracted from MapView so it can be unit-tested without MapLibre.

import type { MapRecolor } from './themes';

// The theme color to apply for a given paint property + layer id, or undefined to
// keep the layer's original value (photo themes, and layers we leave alone:
// roads, rail and runways keep the base style's own quiet colors).
export function recolorValue(
  prop: string,
  layerId: string,
  rc: MapRecolor | undefined,
): string | undefined {
  if (!rc) return undefined;
  const water = layerId.includes('water');
  switch (prop) {
    case 'background-color':
      return rc.land;
    case 'fill-color':
      return water ? rc.water : rc.land;
    case 'line-color':
      return water ? rc.water : layerId.includes('boundary') ? rc.border : undefined;
    case 'text-color':
      return rc.label;
    default:
      return undefined;
  }
}
