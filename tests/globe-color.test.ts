import { describe, it, expect } from 'vitest';
import {
  rgba,
  globeBorderColor,
  useVectorPolygons,
  polygonCapColor,
  polygonSideColor,
  polygonStrokeColor,
  homeRingColor,
} from '../src/lib/globe-color';
import { THEME_BY_ID } from '../src/lib/themes';

describe('rgba', () => {
  it('converts hex + alpha to rgba()', () => {
    expect(rgba('#ff0000', 0.5)).toBe('rgba(255,0,0,0.500)');
    expect(rgba('#4285F4', 1)).toBe('rgba(66,133,244,1.000)');
  });
});

describe('globeBorderColor', () => {
  it('prefers globeBorder, then mapRecolor.line, then accent', () => {
    expect(globeBorderColor(THEME_BY_ID.midnight)).toBe('#666666');
    expect(globeBorderColor(THEME_BY_ID.matrix)).toBe('#00c853');
    expect(globeBorderColor(THEME_BY_ID.satellite)).toBe(THEME_BY_ID.satellite.accent);
  });
});

describe('useVectorPolygons', () => {
  it('true for themed vector globes, false for satellite photo', () => {
    expect(useVectorPolygons(THEME_BY_ID.midnight)).toBe(true);
    expect(useVectorPolygons(THEME_BY_ID.satellite)).toBe(false);
  });
});

describe('polygon colors', () => {
  it('caps are transparent (borders only over the shader-recolored terrain)', () => {
    expect(polygonCapColor()).toBe('rgba(0,0,0,0)');
    expect(polygonSideColor()).toBe('rgba(0,0,0,0)');
    expect(polygonStrokeColor('#474c57')).toBe('#474c57');
  });
});

describe('homeRingColor', () => {
  it('VPN is purple, primary is white', () => {
    expect(homeRingColor(true)).toBe('#a78bfa');
    expect(homeRingColor(false)).toBe('#ffffff');
    // a light globe needs dark ink
    expect(homeRingColor(true, true)).toBe('#6d28d9');
    expect(homeRingColor(false, true)).toBe('#18181b');
  });
});

describe('border fade', () => {
  it('applies alpha to hex borders and leaves full opacity untouched', async () => {
    const { polygonStrokeColor } = await import('../src/lib/globe-color');
    expect(polygonStrokeColor('#474c57', 1)).toBe('#474c57');
    expect(polygonStrokeColor('#474c57', 0.5)).toBe('rgba(71,76,87,0.500)');
  });
  it('fades with camera altitude in quarter steps', async () => {
    const { borderAlphaForAltitude } = await import('../src/lib/globe-color');
    expect(borderAlphaForAltitude(1)).toBe(1);
    expect(borderAlphaForAltitude(1.7)).toBe(0.75);
    expect(borderAlphaForAltitude(3.5)).toBe(0.25);
    expect(borderAlphaForAltitude(10)).toBe(0.25);
  });
});
