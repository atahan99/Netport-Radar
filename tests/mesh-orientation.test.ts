import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { correctedLngOffset, markerHeadingDeg, orientPlaneMesh } from '../src/lib/mesh-orientation';
import { createPlaneMesh } from '../src/lib/globe-meshes';
import { releaseShared } from '../src/lib/globe-plane-geometry';
import { makeFlight } from './helpers';

describe('correctedLngOffset', () => {
  it('widens offset away from equator', () => {
    expect(correctedLngOffset(2, 0)).toBeCloseTo(2, 5);
    expect(correctedLngOffset(2, 60)).toBeGreaterThan(2);
  });

  it('clamps cos denominator at 0.3 for high latitudes', () => {
    expect(correctedLngOffset(1, 89)).toBeCloseTo(1 / 0.3, 5);
  });
});

describe('markerHeadingDeg', () => {
  it('subtracts 90° for SVG plane icons', () => {
    expect(markerHeadingDeg(90)).toBe(0);
    expect(markerHeadingDeg(0)).toBe(-90);
  });
});

describe('orientPlaneMesh', () => {
  it('aligns up with the radial and forward with the tangent hint', () => {
    const pos = new THREE.Vector3(1, 0, 0);
    const fwdHint = new THREE.Vector3(1, 0.1, 0);
    const q = orientPlaneMesh(pos, fwdHint);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    expect(up.dot(pos.clone().normalize())).toBeCloseTo(1, 4);
  });

  it('falls back when forward hint is parallel to up', () => {
    const pos = new THREE.Vector3(0, 1, 0);
    const fwdHint = new THREE.Vector3(0, 1.01, 0);
    const q = orientPlaneMesh(pos, fwdHint);
    expect(Number.isFinite(q.x)).toBe(true);
  });
});

describe('shared plane resources', () => {
  it('survive the dispose() three-globe runs on a removed plane', () => {
    const plane = createPlaneMesh(makeFlight({ aircraftType: 'widebody' }));
    const resources = new Set<THREE.BufferGeometry | THREE.Material>();
    plane.traverse((o) => {
      if (o instanceof THREE.Mesh) resources.add(o.geometry).add(o.material as THREE.Material);
    });
    let disposed = 0;
    for (const r of resources) r.addEventListener('dispose', () => disposed++);
    for (const r of resources) r.dispose(); // what three-globe's deallocate does
    expect(disposed).toBe(0);
  });

  it('releaseShared really disposes them, so a dead renderer lets go', () => {
    const plane = createPlaneMesh(makeFlight({ aircraftType: 'narrowbody' }));
    let disposed = 0;
    plane.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.addEventListener('dispose', () => disposed++);
    });
    releaseShared();
    expect(disposed).toBeGreaterThan(0);
  });
});
