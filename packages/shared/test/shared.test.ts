import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { applyPatch, buildGeometry, DEFAULT_MATERIAL, diffScene, emptyScene, matrixToTransform, objectMatrix, type Geometry, type SceneObject } from '../src';

const obj = (id: string): SceneObject => ({
  id, name: id, geometry: { type: 'sphere', radius: 1 }, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], material: DEFAULT_MATERIAL, visible: true,
});

describe('patches', () => {
  const [a, b, c] = ['a', 'b', 'c'].map(obj);
  const before = { ...emptyScene(), rev: 4, objects: [a, b] };
  const after = { ...before, rev: 5, objects: [c, { ...b, name: 'B' }] };

  it('carries only what changed and rebuilds the same document', () => {
    const patch = diffScene(before, after);
    expect(patch.upsert.map((o) => o.id)).toEqual(['c', 'b']);
    expect(patch.remove).toEqual(['a']);
    expect(patch.environment).toBeUndefined();
    expect(applyPatch(before, patch)).toEqual(after);
  });

  it('refuses a patch after a missed revision', () => {
    expect(applyPatch({ ...before, rev: 3 }, diffScene(before, after))).toBeNull();
  });
});

describe('geometry', () => {
  const cases: [Geometry, number[]][] = [
    [{ type: 'box', width: 1, height: 2, depth: 3 }, [1, 2, 3]],
    [{ type: 'box', width: 1, height: 2, depth: 3, bevel: 0.1 }, [1, 2, 3]],
    [{ type: 'box', width: 1, height: 2, depth: 3, bevel: 9 }, [1, 2, 3]],
    [{ type: 'torus', radius: 1, tube: 0.25 }, [2.5, 0.5, 2.5]],
    [{ type: 'plane', width: 2, depth: 4 }, [2, 0, 4]],
    [{ type: 'extrude', points: [[0, 0], [2, 0], [2, 1], [0, 1]], depth: 0.5 }, [2, 1, 0.5]],
    [{ type: 'extrude', points: [[0, 0], [2, 0], [2, 1], [0, 1]], depth: 0.5, bevel: 0.05 }, [2, 1, 0.5]],
  ];
  it.each(cases)('%j has the size it was given', (g, size) => {
    const geo = buildGeometry(g);
    geo.computeBoundingBox();
    geo.boundingBox!.getSize(new THREE.Vector3()).toArray().forEach((v, i) => expect(v).toBeCloseTo(size[i], 3));
    expect((geo.boundingBox!.min.z + geo.boundingBox!.max.z) / 2).toBeCloseTo(0, 4);
  });

  it('turns transforms into matrices and back', () => {
    const t = { position: [1, 2, 3], rotation: [10, 20, 30], scale: [1, 2, 3] } as const;
    const back = matrixToTransform(objectMatrix(t as never));
    back.rotation.forEach((v, i) => expect(v).toBeCloseTo(t.rotation[i], 3));
    back.scale.forEach((v, i) => expect(v).toBeCloseTo(t.scale[i], 3));
    expect(back.position).toEqual([1, 2, 3]);
  });
});
