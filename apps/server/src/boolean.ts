import ManifoldModule, { type Manifold } from 'manifold-3d';
import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { buildGeometry, objectMatrix, type SceneObject, type Vec3 } from '@ai3d/shared';

const ready = ManifoldModule().then((m) => {
  m.setup();
  return m;
});

export type BooleanOp = 'subtract' | 'union' | 'intersect';
export const MAX_TRIANGLES = 60_000;

async function toManifold(o: SceneObject): Promise<Manifold> {
  const { Manifold, Mesh } = await ready;
  const raw = buildGeometry(o.geometry).applyMatrix4(objectMatrix(o));
  const bare = new THREE.BufferGeometry();
  bare.setAttribute('position', raw.getAttribute('position'));
  bare.setIndex(raw.getIndex());
  raw.computeBoundingBox();
  const size = raw.boundingBox!.getSize(new THREE.Vector3()).length();
  const geo = mergeVertices(bare, size * 1e-6);
  const pos = geo.getAttribute('position').array as Float32Array;
  const idx = geo.getIndex()!.array;

  // Welding collapses pole and seam triangles; drop those, and make the surface face outwards.
  const tris: number[] = [];
  let volume = 0;
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  for (let i = 0; i < idx.length; i += 3) {
    const [p, q, r] = [idx[i], idx[i + 1], idx[i + 2]];
    if (p === q || q === r || p === r) continue;
    tris.push(p, q, r);
    volume += a.fromArray(pos, p * 3).dot(b.fromArray(pos, q * 3).cross(c.fromArray(pos, r * 3)));
  }
  if (volume < 0) {
    for (let i = 0; i < tris.length; i += 3) [tris[i], tris[i + 1]] = [tris[i + 1], tris[i]];
  }

  const notSolid = () =>
    new Error(
      `"${o.name}" (${o.id}) is not a closed solid, so it cannot be used in a boolean. ` +
        'Planes and open lathe profiles do not work; close the profile or use a solid shape.',
    );
  let solid: Manifold;
  try {
    solid = new Manifold(new Mesh({ numProp: 3, vertProperties: new Float32Array(pos), triVerts: new Uint32Array(tris) }));
  } catch {
    throw notSolid();
  }
  if (solid.status() !== 'NoError' || solid.isEmpty()) {
    solid.delete();
    throw notSolid();
  }
  return solid;
}

/** Works in world space. The result is re-centred, so its position is its own middle. */
export async function booleanMesh(op: BooleanOp, target: SceneObject, tools: SceneObject[]) {
  const { Manifold } = await ready;
  const solids: Manifold[] = [];
  try {
    for (const o of [target, ...tools]) solids.push(await toManifold(o));
    const run = { subtract: Manifold.difference, union: Manifold.union, intersect: Manifold.intersection }[op];
    const result = run(solids);
    solids.push(result);
    if (result.isEmpty()) throw new Error(`The ${op} leaves nothing behind. Check that the objects overlap as intended.`);
    if (result.numTri() > MAX_TRIANGLES) throw new Error(`The result has ${result.numTri()} triangles; the limit is ${MAX_TRIANGLES}.`);
    const mesh = result.getMesh();
    const stride = mesh.numProp;
    const box = new THREE.Box3();
    const v = new THREE.Vector3();
    for (let i = 0; i < mesh.vertProperties.length; i += stride) box.expandByPoint(v.fromArray(mesh.vertProperties, i));
    const mid = box.getCenter(new THREE.Vector3());
    const round = (n: number) => Math.round(n * 1e5) / 1e5;
    const positions: number[] = [];
    for (let i = 0; i < mesh.vertProperties.length; i += stride) {
      positions.push(
        round(mesh.vertProperties[i] - mid.x),
        round(mesh.vertProperties[i + 1] - mid.y),
        round(mesh.vertProperties[i + 2] - mid.z),
      );
    }
    return {
      geometry: { type: 'mesh' as const, positions, indices: Array.from(mesh.triVerts) },
      position: mid.toArray() as Vec3,
    };
  } finally {
    for (const s of solids) s.delete();
  }
}
