import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { applyPatch, type SceneDoc, type ServerMessage } from '@ai3d/shared';
import { createApp } from '../src/app.js';
import { Store } from '../src/store.js';

let dir: string;
let server: Server;
let base: string;
let editToken: string;
let viewToken: string;
let ai: Client;

const connect = async (url: string, init?: RequestInit) => {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: init }));
  return client;
};
const raw = async (name: string, args = {}) => (await ai.callTool({ name, arguments: args })) as any;
const call = async (name: string, args = {}) => {
  const r = await raw(name, args);
  if (r.isError) throw new Error(r.content[0].text);
  try { return JSON.parse(r.content[0].text); } catch { return r.content[0].text; }
};
const create = async (...objects: object[]): Promise<string[]> =>
  (await call('create_objects', { objects })).created.map((o: { id: string }) => o.id);
const box = (name: string, extra = {}) => ({ name, geometry: { type: 'box', width: 1, height: 1, depth: 1 }, ...extra });

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ai3d-'));
  server = createApp(new Store(dir)).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true });
});
beforeEach(async () => {
  ({ editToken, viewToken } = await (await fetch(`${base}/api/workspaces`, { method: 'POST' })).json());
  ai = await connect(`${base}/mcp/${editToken}`);
});

describe('access', () => {
  it('keeps the view token out of MCP and the edit token out of viewing', async () => {
    await expect(connect(`${base}/mcp/${viewToken}`)).rejects.toThrow();
    await expect(connect(`${base}/mcp/nonsense`)).rejects.toThrow();
    expect((await fetch(`${base}/api/scene.glb?token=${editToken}`)).status).toBe(404);
  });
  it('accepts the token as a bearer header', async () => {
    const c = await connect(`${base}/mcp`, { headers: { Authorization: `Bearer ${editToken}` } });
    expect((await c.listTools()).tools).toHaveLength(11);
  });
  it('does not leak one workspace into another', async () => {
    await create(box('secret'));
    const other = await (await fetch(`${base}/api/workspaces`, { method: 'POST' })).json();
    ai = await connect(`${base}/mcp/${other.editToken}`);
    expect((await call('get_scene')).objects).toEqual([]);
  });
});

describe('tools', () => {
  it('creates, updates, duplicates, deletes, undoes and redoes', async () => {
    const [a] = await create(box('A', { material: { color: '#ff0000' } }));
    await call('update_objects', { updates: [{ id: a, material: { roughness: 0.1 } }] });
    let [o] = (await call('get_scene')).objects;
    expect(o).toMatchObject({ name: 'A', position: [0, 0, 0], material: { color: '#ff0000', roughness: 0.1 } });
    const { created } = await call('duplicate_objects', { ids: [a], offset: [2, 0, 0], count: 2 });
    expect(created[1].position).toEqual([4, 0, 0]);
    await call('delete_objects', { ids: [a] });
    expect((await call('get_scene')).objects).toHaveLength(2);
    await call('undo');
    expect((await call('get_scene')).objects).toHaveLength(3);
    await call('redo');
    expect((await call('get_scene')).objects).toHaveLength(2);
    expect(await call('redo')).toBe('Nothing to redo.');
  });

  it('rotates a group around its middle', async () => {
    const ids = await create(box('L', { position: [-1, 0, 0] }), box('R', { position: [1, 0, 0] }));
    const { transformed } = await call('transform_objects', { ids, rotate: [0, 90, 0], translate: [0, 5, 0] });
    transformed[1].position.forEach((v: number, i: number) => expect(v).toBeCloseTo([0, 5, -1][i], 4));
  });

  it('subtracts, keeping the id and consuming the tool', async () => {
    const [wall, hole] = await create(
      box('wall', { position: [0, 2, 0] }),
      { name: 'hole', geometry: { type: 'cylinder', radiusTop: 0.3, radiusBottom: 0.3, height: 3 }, position: [0, 2, 0] },
    );
    const r = await call('boolean_operation', { operation: 'subtract', targetId: wall, toolIds: [hole] });
    expect(r.id).toBe(wall);
    expect(r.geometry.triangles).toBeGreaterThan(60);
    expect(r.worldBounds).toEqual({ min: [-0.5, 1.5, -0.5], max: [0.5, 2.5, 0.5] });
    expect((await call('get_scene')).objects).toHaveLength(1);
  });

  it.each([
    { type: 'sphere', radius: 0.7 },
    { type: 'cone', radius: 0.7, height: 1.5 },
    { type: 'torus', radius: 0.5, tube: 0.2 },
    { type: 'box', width: 0.5, height: 2, depth: 0.5, bevel: 0.1 },
    { type: 'extrude', points: [[0, 0], [2, 0], [0, 2]], depth: 0.4, bevel: 0.05 },
    { type: 'lathe', points: [[0, 0], [0.5, 0], [0.3, 1], [0, 1]] },
    { type: 'lathe', points: [[0, 1], [0.3, 1], [0.5, 0], [0, 0]] },
  ])('can cut with $type', async (geometry) => {
    const [a, b] = await create(box('block'), { name: 'tool', geometry });
    const r = await call('boolean_operation', { operation: 'subtract', targetId: a, toolIds: [b] });
    const again = await call('boolean_operation', { operation: 'union', targetId: a, toolIds: await create(box('x', { position: [0.5, 0, 0] })) });
    expect(r.geometry.triangles).toBeGreaterThan(12);
    expect(again.geometry.triangles).toBeGreaterThan(0);
  });

  it('explains failures and leaves the scene alone', async () => {
    const [a, p] = await create(box('A'), { name: 'sheet', geometry: { type: 'plane', width: 1, depth: 1 } });
    await expect(call('boolean_operation', { operation: 'subtract', targetId: a, toolIds: [p] })).rejects.toThrow(/not a closed solid/);
    await expect(call('delete_objects', { ids: ['nope'] })).rejects.toThrow(/No object with id nope/);
    await expect(create(box('bad', { material: { color: 'red' } }))).rejects.toThrow(/hex/);
    expect((await call('get_scene')).objects).toHaveLength(2);
  });

  it('returns a PNG', async () => {
    await create(box('A'));
    const { content } = await raw('render_view', { view: 'front' });
    expect(Buffer.from(content[0].data, 'base64').subarray(1, 4).toString()).toBe('PNG');
  });
});

describe('viewers', () => {
  it('get a snapshot, then patches that add up to the server state', async () => {
    const socket = new WebSocket(`${base.replace('http', 'ws')}/ws?token=${viewToken}`);
    let doc: SceneDoc | null = null;
    let patches = 0;
    const done = new Promise<void>((resolve) => socket.on('message', (d) => {
      const m = JSON.parse(String(d)) as ServerMessage;
      if (m.type === 'snapshot') doc = m.doc;
      if (m.type === 'patch') {
        doc = applyPatch(doc!, m.patch);
        if (++patches === 3) resolve();
      }
    }));
    await new Promise((r) => socket.once('open', r));
    socket.send(JSON.stringify({ type: 'patch', patch: {} })); // must be ignored
    await create(box('A'), box('B'));
    await call('set_environment', { background: '#ffffff' });
    await call('undo');
    await done;
    expect(doc!.objects.map((o) => o.name)).toEqual(['A', 'B']);
    expect(doc!.environment.background).not.toBe('#ffffff');
    socket.terminate();
  });

  it('are turned away with an edit token', async () => {
    const socket = new WebSocket(`${base.replace('http', 'ws')}/ws?token=${editToken}`);
    await expect(new Promise((ok, no) => socket.once('open', ok).once('error', no))).rejects.toThrow(/404/);
  });

  it('can download a GLB', async () => {
    await create(box('A'));
    const r = await fetch(`${base}/api/scene.glb?token=${viewToken}`);
    expect(Buffer.from(await r.arrayBuffer()).subarray(0, 4).toString()).toBe('glTF');
  });
});

it('serves the web viewer next to the API', async () => {
  await writeFile(path.join(dir, 'index.html'), '<p>viewer</p>');
  const web = createApp(new Store(dir), dir).listen(0);
  await new Promise((r) => web.once('listening', r));
  const at = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
  expect(await (await fetch(at)).text()).toContain('viewer');
  expect(await (await fetch(`${at}/health`)).json()).toEqual({ ok: true });
  web.closeAllConnections();
  web.close();
});

describe('storage', () => {
  it('survives a restart', async () => {
    const store = new Store(dir);
    const { workspace, editToken: t } = await store.create();
    workspace.commit('x', 'x', { environment: { ...workspace.doc.environment, background: '#123456' } });
    await workspace.save();
    expect((await new Store(dir).find('edit', t))!.doc.environment.background).toBe('#123456');
  });
  it('reports a damaged file instead of treating it as missing', async () => {
    const id = '0123456789abcdef';
    await writeFile(path.join(dir, `${id}.json`), '{');
    await expect(new Store(dir).find('edit', `${id}.${'0'.repeat(48)}`)).rejects.toThrow();
  });
});
