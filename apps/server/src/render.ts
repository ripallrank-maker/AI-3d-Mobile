import { crc32, deflateSync } from 'node:zlib';
import * as THREE from 'three';
import { buildGeometry, fitDistance, objectBounds, objectMatrix, sceneBounds, type SceneDoc, type Vec3 } from '@ai3d/shared';

const VIEWS: Record<string, Vec3> = {
  iso: [1, 0.8, 1.2],
  front: [0, 0, 1],
  back: [0, 0, -1],
  left: [-1, 0, 0],
  right: [1, 0, 0],
  // Not exactly vertical, so that "up" stays defined.
  top: [0, 1, 0.001],
  bottom: [0, -1, 0.001],
};
export const VIEW_NAMES = ['iso', 'front', 'back', 'left', 'right', 'top', 'bottom'] as const;
const FOV = 40;

export interface RenderOptions {
  view?: (typeof VIEW_NAMES)[number];
  focus?: string[];
  width?: number;
  height?: number;
}

/**
 * A small software rasteriser, so the server needs neither a GPU nor a browser.
 * It exists to let the AI check shapes and placement; the app does the pretty picture.
 */
export function renderScene(doc: SceneDoc, { view = 'iso', focus, width = 640, height = 480 }: RenderOptions = {}): Buffer {
  const SS = 2;
  const [w, h] = [width * SS, height * SS];
  const box = focus?.length
    ? doc.objects.filter((o) => focus.includes(o.id)).reduce((b, o) => b.union(objectBounds(o)), new THREE.Box3())
    : sceneBounds(doc);
  if (box.isEmpty()) box.set(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));

  const mid = box.getCenter(new THREE.Vector3());
  const dist = fitDistance(box, FOV, w / h) * 1.05;
  const camera = new THREE.PerspectiveCamera(FOV, w / h, dist / 100, dist * 100);
  camera.position.copy(mid).addScaledVector(new THREE.Vector3(...VIEWS[view]).normalize(), dist);
  camera.lookAt(mid);
  camera.updateMatrixWorld();
  const viewProj = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);

  const env = doc.environment;
  const bg = new THREE.Color(env.background);
  const color = new Float32Array(w * h * 3);
  for (let i = 0; i < color.length; i += 3) bg.toArray(color, i);
  const depth = new Float32Array(w * h).fill(Infinity);
  const sunDir = new THREE.Vector3(...env.sunPosition).normalize();
  const sun = new THREE.Color(env.sunColor).multiplyScalar(env.sunIntensity / Math.PI);
  const ambient = env.ambientIntensity / Math.PI;

  // Opaque first, then blend the transparent ones over them.
  const objects = doc.objects.filter((o) => o.visible).sort((a, b) => b.material.opacity - a.material.opacity);
  const p = [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()];
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const n = new THREE.Vector3();
  const toEye = new THREE.Vector3();
  const vertex = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];

  for (const o of objects) {
    const geo = buildGeometry(o.geometry).applyMatrix4(objectMatrix(o));
    const pos = geo.getAttribute('position');
    const index = geo.getIndex();
    const count = index ? index.count : pos.count;
    const tint = new THREE.Color(o.material.color);
    const base = tint.clone();
    const painted = geo.getAttribute('color');
    const glow = new THREE.Color(o.material.emissive);
    const alpha = o.material.opacity;
    for (let t = 0; t < count; t += 3) {
      for (let k = 0; k < 3; k++) {
        vertex[k].fromBufferAttribute(pos, index ? index.getX(t + k) : t + k);
        p[k].set(vertex[k].x, vertex[k].y, vertex[k].z, 1).applyMatrix4(viewProj);
      }
      // The camera always frames the whole scene; only `focus` can bring triangles this close.
      if (p.some((v) => v.w < camera.near)) continue;
      n.crossVectors(e1.subVectors(vertex[1], vertex[0]), e2.subVectors(vertex[2], vertex[0]));
      if (n.lengthSq() === 0) continue;
      n.normalize();
      if (painted) {
        base.setRGB(0, 0, 0);
        for (let k = 0; k < 3; k++) {
          const at = index ? index.getX(t + k) : t + k;
          base.r += (painted.getX(at) * tint.r) / 3;
          base.g += (painted.getY(at) * tint.g) / 3;
          base.b += (painted.getZ(at) * tint.b) / 3;
        }
      }
      if (n.dot(toEye.subVectors(camera.position, vertex[0])) < 0) n.negate();
      const diffuse = Math.max(0, n.dot(sunDir));
      const r = base.r * (ambient + diffuse * sun.r) + glow.r;
      const g = base.g * (ambient + diffuse * sun.g) + glow.g;
      const b = base.b * (ambient + diffuse * sun.b) + glow.b;

      const [ax, ay, az] = [(p[0].x / p[0].w + 1) * w * 0.5, (1 - p[0].y / p[0].w) * h * 0.5, p[0].z / p[0].w];
      const [bx, by, bz] = [(p[1].x / p[1].w + 1) * w * 0.5, (1 - p[1].y / p[1].w) * h * 0.5, p[1].z / p[1].w];
      const [cx, cy, cz] = [(p[2].x / p[2].w + 1) * w * 0.5, (1 - p[2].y / p[2].w) * h * 0.5, p[2].z / p[2].w];
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(area) < 1e-9) continue;
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
      const x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx, cx)));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy)));
      const y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by, cy)));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const [px, py] = [x + 0.5, y + 0.5];
          const u = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
          const v = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
          if (u < 0 || v < 0 || u + v > 1) continue;
          const z = u * az + v * bz + (1 - u - v) * cz;
          const i = y * w + x;
          if (z >= depth[i]) continue;
          if (alpha >= 1) depth[i] = z;
          color[i * 3] += (r - color[i * 3]) * alpha;
          color[i * 3 + 1] += (g - color[i * 3 + 1]) * alpha;
          color[i * 3 + 2] += (b - color[i * 3 + 2]) * alpha;
        }
      }
    }
  }

  const srgb = (v: number) => {
    const c = Math.min(1, Math.max(0, v));
    return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
  };
  const rows = Buffer.alloc(height * (width * 3 + 1));
  let at = 0;
  for (let y = 0; y < height; y++) {
    rows[at++] = 0; // PNG filter: none
    for (let x = 0; x < width; x++) {
      for (let ch = 0; ch < 3; ch++) {
        let sum = 0;
        for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) sum += color[((y * SS + sy) * w + x * SS + sx) * 3 + ch];
        rows[at++] = srgb(sum / (SS * SS));
      }
    }
  }
  return encodePng(width, height, rows);
}

function encodePng(width: number, height: number, rows: Buffer): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
