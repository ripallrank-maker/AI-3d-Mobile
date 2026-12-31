import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Geometry, SceneDoc, SceneObject, Vec2 } from './types';

const DEG = Math.PI / 180;
const toVec2 = (points: Vec2[]) => points.map(([x, y]) => new THREE.Vector2(x, y));

/** The one place a description becomes triangles: used by the app, previews, booleans and export. */
export function buildGeometry(g: Geometry): THREE.BufferGeometry {
  switch (g.type) {
    case 'box': {
      const bevel = Math.min(g.bevel ?? 0, Math.min(g.width, g.height, g.depth) / 2 - 1e-4);
      return bevel > 0
        ? new RoundedBoxGeometry(g.width, g.height, g.depth, 3, bevel)
        : new THREE.BoxGeometry(g.width, g.height, g.depth);
    }
    case 'sphere':
      return new THREE.SphereGeometry(g.radius, 32, 20);
    case 'cylinder':
      return new THREE.CylinderGeometry(g.radiusTop, g.radiusBottom, g.height, g.segments ?? 32);
    case 'cone':
      return new THREE.ConeGeometry(g.radius, g.height, g.segments ?? 32);
    case 'torus':
      return new THREE.TorusGeometry(g.radius, g.tube, 16, 48).rotateX(Math.PI / 2);
    case 'plane':
      return new THREE.PlaneGeometry(g.width, g.depth).rotateX(-Math.PI / 2);
    case 'extrude': {
      const shape = new THREE.Shape(toVec2(g.points));
      shape.holes.push(...(g.holes ?? []).map((h) => new THREE.Path(toVec2(h))));
      const bevel = Math.min(g.bevel ?? 0, g.depth / 2 - 1e-4);
      const geo = new THREE.ExtrudeGeometry(shape, {
        depth: bevel > 0 ? g.depth - 2 * bevel : g.depth,
        bevelEnabled: bevel > 0,
        bevelThickness: bevel,
        bevelSize: bevel,
        // Grow inwards so the outline stays the size that was asked for.
        bevelOffset: -bevel,
        bevelSegments: 3,
        curveSegments: 1,
      });
      return geo.translate(0, 0, bevel > 0 ? bevel - g.depth / 2 : -g.depth / 2);
    }
    case 'lathe':
      return new THREE.LatheGeometry(toVec2(g.points), g.segments ?? 32);
    case 'mesh': {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(g.positions, 3));
      geo.setIndex(g.indices);
      if (g.colors) {
        const color = new THREE.Color();
        const linear = new Float32Array(g.colors.length);
        for (let i = 0; i < linear.length; i += 3) {
          color.setRGB(g.colors[i] / 255, g.colors[i + 1] / 255, g.colors[i + 2] / 255, THREE.SRGBColorSpace).toArray(linear, i);
        }
        geo.setAttribute('color', new THREE.BufferAttribute(linear, 3));
        // A scan is one noisy surface: smooth it. Looking for creases is also slow at this size.
        geo.computeVertexNormals();
        return geo;
      }
      return toCreasedNormals(geo, 30 * DEG);
    }
  }
}

export function objectMatrix(o: Pick<SceneObject, 'position' | 'rotation' | 'scale'>): THREE.Matrix4 {
  const [x, y, z] = o.rotation;
  return new THREE.Matrix4().compose(
    new THREE.Vector3(...o.position),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(x * DEG, y * DEG, z * DEG)),
    new THREE.Vector3(...o.scale),
  );
}

/** Inverse of objectMatrix, for matrices without shear. */
export function matrixToTransform(m: THREE.Matrix4): Pick<SceneObject, 'position' | 'rotation' | 'scale'> {
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  m.decompose(p, q, s);
  const e = new THREE.Euler().setFromQuaternion(q);
  const round = (n: number) => Math.round(n * 1e5) / 1e5 || 0;
  return {
    position: [round(p.x), round(p.y), round(p.z)],
    rotation: [round(e.x / DEG), round(e.y / DEG), round(e.z / DEG)],
    scale: [round(s.x), round(s.y), round(s.z)],
  };
}

/** Objects are immutable, and measuring a scan is slow. */
const boundsOf = new WeakMap<SceneObject, THREE.Box3>();

export function objectBounds(o: SceneObject): THREE.Box3 {
  let box = boundsOf.get(o);
  if (!box) {
    const geo = buildGeometry(o.geometry).applyMatrix4(objectMatrix(o));
    geo.computeBoundingBox();
    boundsOf.set(o, (box = geo.boundingBox!));
  }
  return box.clone();
}

export function sceneBounds(doc: SceneDoc): THREE.Box3 {
  const box = new THREE.Box3();
  for (const o of doc.objects) if (o.visible) box.union(objectBounds(o));
  return box;
}

/** Camera distance at which a box fits the view from any angle. */
export function fitDistance(box: THREE.Box3, fovDeg: number, aspect: number): number {
  const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.05);
  const vertical = (fovDeg * DEG) / 2;
  const horizontal = Math.atan(Math.tan(vertical) * aspect);
  return radius / Math.sin(Math.min(vertical, horizontal));
}
