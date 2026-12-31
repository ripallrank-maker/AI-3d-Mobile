import { randomBytes } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as THREE from 'three';
import { z } from 'zod';
import {
  buildGeometry,
  DEFAULT_MATERIAL,
  matrixToTransform,
  objectBounds,
  objectMatrix,
  sceneBounds,
  type SceneObject,
} from '@ai3d/shared';
import { booleanMesh } from './boolean.js';
import { renderScene, VIEW_NAMES } from './render.js';
import type { Workspace } from './store.js';

export const MAX_OBJECTS = 500;

export const INSTRUCTIONS = `You are the only editor of a 3D scene that a person is watching live on their phone. They cannot edit it by hand, so do the modelling for them.
Conventions: Y is up, the ground is y=0, units are metres, rotations are degrees (XYZ Euler). An object's position is the CENTRE of its shape, so a 1 m tall box standing on the ground has y=0.5. Lathe shapes are the exception: their origin is wherever the profile puts it.
Work in this order: get_scene, build with create_objects (send related parts in one call, with clear names), then call render_view and look at the picture, and fix what is wrong before you say you are done. Check more than one view; parts that float or intersect are easy to miss from one side.
Working from photos: photos sent together show one place or object from different sides. First fix the real size from things of known size (a door is about 2 m high, a table 0.75 m, a chair seat 0.45 m), then list what you see and where it stands. Build the large surfaces first, then every distinct item as its own named object made of several parts, with colours taken from the photos. For a room, leave out the ceiling and the walls nearest the viewer so that the inside can be seen. Then compare render_view with the photos and correct positions, proportions and colours at least once. Do not invent what no photo shows; keep it plain and say so.
A mesh object with "scanned": true was captured by the person with their phone. It is one rough surface at real size: use its bounds and render_view as the reference for size and layout. It cannot be split or used in booleans. When asked to clean it up, build proper objects in its place and then hide the scan.`;

const n = z.number().finite().min(-10_000).max(10_000);
const size = z.number().finite().min(0.0001).max(10_000);
const vec3 = z.tuple([n, n, n]);
const vec2 = z.tuple([n, n]);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex colour such as #a0522d');
const id = z.string().min(1).max(64);
const segments = z.number().int().min(3).max(128).optional();
const polygon = z.array(vec2).min(3).max(400);

const geometry = z.discriminatedUnion('type', [
  z.object({ type: z.literal('box'), width: size, height: size, depth: size, bevel: z.number().min(0).max(100).optional().describe('Rounded edge radius') }),
  z.object({ type: z.literal('sphere'), radius: size }),
  z.object({ type: z.literal('cylinder'), radiusTop: size, radiusBottom: size, height: size, segments: segments.describe('Sides; 6 gives a hexagonal prism') }).describe('Stands along Y'),
  z.object({ type: z.literal('cone'), radius: size, height: size, segments }).describe('Points up Y; segments 4 gives a pyramid'),
  z.object({ type: z.literal('torus'), radius: size, tube: size }).describe('Ring lying flat, hole along Y'),
  z.object({ type: z.literal('plane'), width: size, depth: size }).describe('Flat horizontal sheet, no thickness'),
  z.object({ type: z.literal('extrude'), points: polygon, holes: z.array(polygon).max(50).optional(), depth: size, bevel: z.number().min(0).max(100).optional() })
    .describe('2D outline in the XY plane given thickness along Z, centred on z=0'),
  z.object({ type: z.literal('lathe'), points: z.array(vec2).min(2).max(400), segments })
    .describe('Profile of [radius, y] points revolved around Y: vases, cups, legs. Start and end at radius 0 for a closed solid'),
]);
const material = z.object({
  color,
  metalness: z.number().min(0).max(1),
  roughness: z.number().min(0).max(1),
  opacity: z.number().min(0).max(1),
  emissive: color.describe('Glow colour; #000000 for none'),
}).partial();
const scale = z.tuple([size, size, size]);

const text = (value: unknown) => ({
  content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) }],
});
const newId = () => randomBytes(4).toString('hex');
const r3 = (v: THREE.Vector3) => v.toArray().map((x) => Math.round(x * 1000) / 1000);
const names = (objects: SceneObject[]) =>
  objects.slice(0, 3).map((o) => o.name).join(', ') + (objects.length > 3 ? ` (+${objects.length - 3})` : '');

/** Mesh arrays can be huge and mean nothing to a language model. */
function describe(o: SceneObject) {
  const box = objectBounds(o);
  return {
    ...o,
    geometry: o.geometry.type === 'mesh' ? { type: 'mesh', triangles: o.geometry.indices.length / 3, ...(o.geometry.colors && { scanned: true }) } : o.geometry,
    worldBounds: { min: r3(box.min), max: r3(box.max) },
  };
}

export function createMcpServer(ws: Workspace): McpServer {
  const server = new McpServer({ name: 'ai-3d-mobile', version: '0.1.0' }, { instructions: INSTRUCTIONS });
  const readOnly = { readOnlyHint: true, openWorldHint: false };
  const edits = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

  const pick = (ids: string[]) => {
    const byId = new Map(ws.doc.objects.map((o) => [o.id, o]));
    const missing = ids.filter((i) => !byId.has(i));
    if (missing.length) throw new Error(`No object with id ${missing.join(', ')}. Call get_scene for the current ids.`);
    return [...new Set(ids)].map((i) => byId.get(i)!);
  };
  const replaceAll = (changed: SceneObject[]) => {
    const byId = new Map(changed.map((o) => [o.id, o]));
    return ws.doc.objects.map((o) => byId.get(o.id) ?? o);
  };
  const checkRoom = (extra: number) => {
    if (ws.doc.objects.length + extra > MAX_OBJECTS) throw new Error(`A scene holds at most ${MAX_OBJECTS} objects.`);
  };
  const checkShape = (o: SceneObject) => {
    const pos = buildGeometry(o.geometry).getAttribute('position');
    if (!pos?.count || Array.prototype.some.call(pos.array, (v: number) => !Number.isFinite(v))) {
      throw new Error(`"${o.name}" has no valid surface. Check that its outline does not cross itself or collapse.`);
    }
  };

  server.registerTool('get_scene', {
    description: 'List every object with its id, shape, transform, material and world bounds, plus the environment.',
    annotations: readOnly,
  }, async () => text({
    objects: ws.doc.objects.map(describe),
    environment: ws.doc.environment,
    viewerConnected: ws.watched,
  }));

  server.registerTool('create_objects', {
    description: 'Add one or more objects. Build a thing from several named parts in a single call.',
    inputSchema: {
      objects: z.array(z.object({
        name: z.string().min(1).max(80),
        geometry,
        position: vec3.optional().describe('Centre of the object. Default [0,0,0]'),
        rotation: vec3.optional().describe('Degrees'),
        scale: scale.optional(),
        material: material.optional(),
      })).min(1).max(100),
    },
    annotations: edits,
  }, async ({ objects }) => {
    checkRoom(objects.length);
    const made = objects.map((o): SceneObject => ({
      id: newId(),
      name: o.name,
      geometry: o.geometry,
      position: o.position ?? [0, 0, 0],
      rotation: o.rotation ?? [0, 0, 0],
      scale: o.scale ?? [1, 1, 1],
      material: { ...DEFAULT_MATERIAL, ...o.material },
      visible: true,
    }));
    made.forEach(checkShape);
    ws.commit('create_objects', `Tạo ${names(made)}`, { objects: [...ws.doc.objects, ...made] });
    return text({ created: made.map(({ id, name }) => ({ id, name })) });
  });

  server.registerTool('update_objects', {
    description: 'Change properties of existing objects. Only the fields you send change; transforms are absolute.',
    inputSchema: {
      updates: z.array(z.object({
        id,
        name: z.string().min(1).max(80).optional(),
        geometry: geometry.optional(),
        position: vec3.optional(),
        rotation: vec3.optional(),
        scale: scale.optional(),
        material: material.optional(),
        visible: z.boolean().optional(),
      })).min(1).max(100),
    },
    annotations: edits,
  }, async ({ updates }) => {
    if (new Set(updates.map((u) => u.id)).size < updates.length) throw new Error('Send at most one update per object.');
    const old = pick(updates.map((u) => u.id));
    const changed = updates.map((u, i): SceneObject => {
      const sent = Object.fromEntries(Object.entries(u).filter(([, v]) => v !== undefined));
      return { ...old[i], ...sent, material: { ...old[i].material, ...u.material } };
    });
    changed.forEach((o, i) => updates[i].geometry && checkShape(o));
    ws.commit('update_objects', `Sửa ${names(changed)}`, { objects: replaceAll(changed) });
    return text({ updated: changed.map((o) => o.id) });
  });

  server.registerTool('transform_objects', {
    description: 'Move, rotate or scale several objects together as one group, relative to where they are now.',
    inputSchema: {
      ids: z.array(id).min(1).max(MAX_OBJECTS),
      translate: vec3.optional(),
      rotate: vec3.optional().describe('Degrees, around the pivot'),
      scale: size.optional().describe('Uniform factor, from the pivot'),
      pivot: vec3.optional().describe("Default: the middle of the group's bounds"),
    },
    annotations: edits,
  }, async ({ ids, translate, rotate, scale: factor = 1, pivot }) => {
    const group = pick(ids);
    const centre = pivot
      ? new THREE.Vector3(...pivot)
      : group.reduce((b, o) => b.union(objectBounds(o)), new THREE.Box3()).getCenter(new THREE.Vector3());
    const move = objectMatrix({
      position: centre.clone().add(new THREE.Vector3(...(translate ?? [0, 0, 0]))).toArray(),
      rotation: rotate ?? [0, 0, 0],
      scale: [factor, factor, factor],
    }).multiply(new THREE.Matrix4().makeTranslation(centre.negate()));
    const changed = group.map((o) => ({ ...o, ...matrixToTransform(move.clone().multiply(objectMatrix(o))) }));
    ws.commit('transform_objects', `Di chuyển ${names(changed)}`, { objects: replaceAll(changed) });
    return text({ transformed: changed.map(({ id, position, rotation, scale }) => ({ id, position, rotation, scale })) });
  });

  server.registerTool('duplicate_objects', {
    description: 'Copy objects one or more times, each copy shifted further by the offset. Good for rows and stairs.',
    inputSchema: {
      ids: z.array(id).min(1).max(100),
      offset: vec3,
      count: z.number().int().min(1).max(100).optional().describe('Number of copies. Default 1'),
    },
    annotations: edits,
  }, async ({ ids, offset, count = 1 }) => {
    const source = pick(ids);
    checkRoom(source.length * count);
    const copies: SceneObject[] = [];
    for (let k = 1; k <= count; k++) {
      for (const o of source) {
        const [x, y, zz] = o.position;
        copies.push({
          ...o,
          id: newId(),
          name: `${o.name} ${k + 1}`.slice(0, 80),
          position: [x + offset[0] * k, y + offset[1] * k, zz + offset[2] * k],
        });
      }
    }
    ws.commit('duplicate_objects', `Nhân bản ${names(source)} ×${count}`, { objects: [...ws.doc.objects, ...copies] });
    return text({ created: copies.map(({ id, name, position }) => ({ id, name, position })) });
  });

  server.registerTool('delete_objects', {
    description: 'Remove objects. Can be undone.',
    inputSchema: { ids: z.array(id).min(1).max(MAX_OBJECTS) },
    annotations: { ...edits, destructiveHint: true },
  }, async ({ ids }) => {
    const gone = pick(ids);
    ws.commit('delete_objects', `Xoá ${names(gone)}`, { objects: ws.doc.objects.filter((o) => !gone.includes(o)) });
    return text({ deleted: gone.map((o) => o.id) });
  });

  server.registerTool('boolean_operation', {
    description:
      'Cut, join or intersect solids. subtract removes the tools from the target (holes, windows, hollowing). ' +
      'The result replaces the target under the same id, and the tools are consumed. Let cutting tools poke slightly past the surface.',
    inputSchema: {
      operation: z.enum(['subtract', 'union', 'intersect']),
      targetId: id,
      toolIds: z.array(id).min(1).max(50),
      keepTools: z.boolean().optional(),
    },
    annotations: edits,
  }, async ({ operation, targetId, toolIds, keepTools = false }) => {
    if (toolIds.includes(targetId)) throw new Error('The target cannot also be a tool.');
    const [target, ...tools] = pick([targetId, ...toolIds]);
    const made = await booleanMesh(operation, target, tools);
    // The work above is asynchronous; do not overwrite an edit that landed meanwhile.
    if ([target, ...tools].some((o) => !ws.doc.objects.includes(o))) {
      throw new Error('These objects changed during the operation. Call get_scene and try again.');
    }
    const result: SceneObject = { ...target, ...made, rotation: [0, 0, 0], scale: [1, 1, 1] };
    const objects = replaceAll([result]).filter((o) => keepTools || !tools.includes(o));
    const label = { subtract: 'Khoét', union: 'Gộp', intersect: 'Lấy phần giao' }[operation];
    ws.commit('boolean_operation', `${label} ${target.name}`, { objects });
    return text(describe(result));
  });

  server.registerTool('set_environment', {
    description: 'Change the background and lighting. Only the fields you send change.',
    inputSchema: {
      background: color.optional(),
      ambientIntensity: z.number().min(0).max(10).optional(),
      sunIntensity: z.number().min(0).max(20).optional(),
      sunColor: color.optional(),
      sunPosition: vec3.refine((v) => v.some((x) => x !== 0), 'Must not be the origin').optional(),
    },
    annotations: edits,
  }, async (change) => {
    const sent = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined));
    const environment = { ...ws.doc.environment, ...sent };
    ws.commit('set_environment', 'Đổi ánh sáng / nền', { environment });
    return text(environment);
  });

  server.registerTool('render_view', {
    description: 'Get a picture of the scene to check your work. Simple shading: no shadows, reflections or metal.',
    inputSchema: {
      view: z.enum(VIEW_NAMES).optional().describe('front looks along -Z, right looks along -X. Default iso'),
      focusIds: z.array(id).max(MAX_OBJECTS).optional().describe('Frame only these objects'),
    },
    annotations: readOnly,
  }, async ({ view, focusIds }) => {
    if (focusIds) pick(focusIds);
    const png = renderScene(ws.doc, { view, focus: focusIds });
    const box = sceneBounds(ws.doc);
    return {
      content: [
        { type: 'image' as const, data: png.toString('base64'), mimeType: 'image/png' },
        { type: 'text' as const, text: box.isEmpty() ? 'The scene is empty.' : `Scene bounds: ${JSON.stringify([r3(box.min), r3(box.max)])}` },
      ],
    };
  });

  server.registerTool('undo', { description: 'Undo the last change.', annotations: edits }, async () =>
    text(ws.undo() ? 'Undone.' : 'Nothing to undo.'));
  server.registerTool('redo', { description: 'Redo the last undone change.', annotations: edits }, async () =>
    text(ws.redo() ? 'Redone.' : 'Nothing to redo.'));

  return server;
}
