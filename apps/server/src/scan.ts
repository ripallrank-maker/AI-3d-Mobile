import { randomBytes } from 'node:crypto';
import { MeshoptSimplifier } from 'meshoptimizer';
import { DEFAULT_MATERIAL, sceneBounds, type SceneDoc, type SceneObject } from '@ai3d/shared';
import { MAX_OBJECTS } from './tools.js';

/** What a phone may send, and what is kept: the whole scene travels to every viewer again and again. */
const MAX_SENT = 200_000;
const MAX_KEPT = 40_000;
/** How much shape may change, in metres. Well below what a phone can measure. */
const TOLERANCE = 0.01;

const listOf = (v: unknown, ok: (n: number) => boolean): v is number[] =>
  Array.isArray(v) && v.length > 0 && v.length % 3 === 0 && v.every((n) => typeof n === 'number' && ok(n));

/** Turns what the phone measured into an object standing on the ground. Returns a reason when it cannot. */
export async function scanObject(doc: SceneDoc, body: any): Promise<SceneObject | string> {
  const sent = body ?? {};
  if (!listOf(sent.positions, (n) => Math.abs(n) <= 1000)) return 'Bad positions';
  const total = sent.positions.length / 3;
  if (!listOf(sent.indices, (n) => Number.isInteger(n) && n >= 0 && n < total)) return 'Bad indices';
  if (!listOf(sent.colors, (n) => Number.isInteger(n) && n >= 0 && n <= 255) || sent.colors.length !== sent.positions.length) return 'Bad colors';
  if (sent.indices.length / 3 > MAX_SENT || total > MAX_SENT) return `A scan holds at most ${MAX_SENT} triangles`;
  if (doc.objects.length >= MAX_OBJECTS) return `A scene holds at most ${MAX_OBJECTS} objects`;

  const { positions, indices, colors } = await simplify(sent);
  const count = positions.length / 3;
  const axis = (k: number) => {
    const sorted = Float64Array.from({ length: count }, (_, i) => positions[i * 3 + k]).sort();
    return { min: sorted[0], max: sorted[count - 1], low: sorted[Math.floor(count * 0.02)] };
  };
  const [x, y, z] = [axis(0), axis(1), axis(2)];
  const mid = [(x.min + x.max) / 2, (y.min + y.max) / 2, (z.min + z.max) / 2];
  const round = (n: number) => Math.round(n * 1000) / 1000;
  // Beside whatever is there already, not through it.
  const scene = sceneBounds(doc);
  const besides = scene.isEmpty() ? 0 : scene.max.x + (x.max - x.min) / 2 + 0.5;
  const before = doc.objects.filter((o) => o.geometry.type === 'mesh' && o.geometry.colors).length;
  return {
    id: randomBytes(4).toString('hex'),
    name: before ? `Bản scan ${before + 1}` : 'Bản scan',
    geometry: { type: 'mesh', positions: positions.map((n, i) => round(n - mid[i % 3])), indices, colors },
    // A few stray points always end up below the floor, so the floor is not the lowest one.
    position: [round(besides), round(mid[1] - y.low), 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    material: { ...DEFAULT_MATERIAL, color: '#ffffff', roughness: 1 },
    visible: true,
  };
}

/** Large flat areas need few triangles; edges and changes of colour need many. */
async function simplify(mesh: { positions: number[]; indices: number[]; colors: number[] }) {
  await MeshoptSimplifier.ready;
  const at = Float32Array.from(mesh.positions);
  const paint = Float32Array.from(mesh.colors, (c) => c / 255);
  const target = Math.min(MAX_KEPT * 3, mesh.indices.length);
  const run = (error: number) =>
    MeshoptSimplifier.simplifyWithAttributes(Uint32Array.from(mesh.indices), at, 3, paint, 3, [0.3, 0.3, 0.3], null, target, error, ['ErrorAbsolute'])[0];
  let kept = run(TOLERANCE);
  // Too much detail for that tolerance: the limit matters more.
  if (kept.length > target) kept = run(1e6);
  if (kept.length > target) kept = MeshoptSimplifier.simplifySloppy(kept, at, 3, null, target, 1)[0];

  const moved = new Map<number, number>();
  const positions: number[] = [];
  const colors: number[] = [];
  const indices = Array.from(kept, (old) => {
    let id = moved.get(old);
    if (id === undefined) {
      moved.set(old, (id = moved.size));
      positions.push(...mesh.positions.slice(old * 3, old * 3 + 3));
      colors.push(...mesh.colors.slice(old * 3, old * 3 + 3));
    }
    return id;
  });
  return { positions, indices, colors };
}
