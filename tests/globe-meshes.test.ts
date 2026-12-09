import { describe, it, expect } from 'vitest';
import { createPlaneMesh, retypePlane } from '../src/lib/globe-meshes';
import { makeFlight } from './helpers';

describe('retypePlane', () => {
  it('rebuilds the silhouette when the aircraft type changes and keeps a running flare', () => {
    const f = makeFlight({ aircraftType: 'widebody' });
    const mesh = createPlaneMesh(f);
    const before = [...mesh.children];
    retypePlane(mesh, f);
    expect(mesh.children).toEqual(before); // same type: untouched

    const flare = createPlaneMesh(f); // stand-in child for a landing flare
    mesh.add(flare);
    mesh.userData.flare = flare;
    const drone = { ...f, aircraftType: 'drone' as const };
    retypePlane(mesh, drone);
    const fresh = createPlaneMesh(drone);
    expect(mesh.children).toHaveLength(fresh.children.length + 1);
    expect(mesh.children).toContain(flare);
    expect(mesh.children.some((c) => before.includes(c))).toBe(false);
    expect(mesh.userData).toMatchObject({ aircraftType: 'drone', strobes: [], baseScale: fresh.userData.baseScale });
  });
});
