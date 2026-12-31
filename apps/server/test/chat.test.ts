import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { ChatMessage } from '@ai3d/shared';
import { createApp } from '../src/app.js';
import { Store, type Workspace } from '../src/store.js';
import { createFakeClaude, says, uses } from './fake-claude.js';

const fake = createFakeClaude();

const { replies, asked } = fake;

let dir: string;
let server: Server;
let base: string;
let token: string;
let ws: Workspace;
const listen = async (s: Server) => {
  s.listen(0);
  await new Promise((r) => s.once('listening', r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
};
const post = (text: string, key = 'key-1') =>
  fetch(`${base}/api/chat`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
const settled = () => new Promise<ChatMessage>((resolve) => {
  const last = ws.chat.at(-1);
  if (last?.role === 'assistant' && last.state !== 'running') return resolve(last);
  const off = ws.subscribe((m) => {
    if (m.type !== 'chat' || m.message.role !== 'assistant' || m.message.state === 'running') return;
    off();
    resolve(m.message);
  });
});
const ask = async (text: string, key?: string) => {
  expect((await post(text, key)).status).toBe(202);
  return settled();
};

let store: Store;
beforeAll(async () => {
  process.env.ANTHROPIC_BASE_URL = await listen(fake.server);
  dir = await mkdtemp(path.join(tmpdir(), 'ai3d-chat-'));
  store = new Store(dir);
  server = createApp(store);
  base = await listen(server);
});
afterAll(async () => {
  for (const s of [server, fake.server]) {
    s.closeAllConnections();
    s.close();
  }
  await rm(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  replies.length = 0;
  asked.length = 0;
  const made = await store.create();
  token = made.editToken;
  ws = made.workspace;
});

it('builds with the MCP tools and answers', async () => {
  replies.push(uses('create_objects', { objects: [{ name: 'Bóng', geometry: { type: 'sphere', radius: 1 } }] }),
    uses('render_view', {}),
    says('Xong rồi.'));
  expect(await ask('tạo quả bóng')).toMatchObject({ text: 'Xong rồi.', state: 'done' });
  expect(ws.doc.objects.map((o) => o.name)).toEqual(['Bóng']);
  expect(asked[0]).toMatchObject({ key: 'Bearer key-1', body: { model: 'claude-opus-5-6', messages: [{ role: 'user' }] } });
  expect(asked[0].body.tools).toHaveLength(11);
  // The picture goes back to the model as an image.
  expect(JSON.stringify(asked[2].body.messages.at(-1))).toContain('"media_type":"image/png"');
});

it('continues the conversation by only adding to it', async () => {
  replies.push(uses('get_scene', {}), says('Trống.'), says('Vâng.'));
  await ask('có gì?');
  await ask('ok');
  const [before, after] = [asked[1].body.messages, asked[2].body.messages];
  expect(after).toHaveLength(before.length + 2);
  const bare = (m: any) => JSON.stringify(m).replace(/,"cache_control":\{[^}]*\}/g, '');
  expect(after.slice(0, before.length).map(bare)).toEqual(before.map(bare));
  expect(after.at(-1).role).toBe('user');
});

it('starts from the transcript when the key changes', async () => {
  replies.push(uses('get_scene', {}), says('Trống.'), says('Vâng.'));
  await ask('có gì?');
  await ask('ok', 'key-2');
  expect(asked[2].body.messages.map((m: any) => m.role)).toEqual(['user', 'assistant', 'user']);
});

it('tells the model about a failed tool call', async () => {
  replies.push(uses('delete_objects', { ids: ['nope'] }), says('Không có.'));
  await ask('xoá');
  expect(JSON.stringify(asked[1].body.messages.at(-1))).toMatch(/"is_error":true/);
});

it.each([
  [401, 'invalid x-api-key', /API key không đúng/],
  [400, 'Your credit balance is too low', /credit balance is too low/],
])('explains a %i and lets the person try again', async (status, message, expected) => {
  replies.push({ status, message }, says('Được.'));
  const failed = await ask('chào');
  expect(failed.state).toBe('error');
  expect(failed.text).toMatch(expected);
  expect((await ask('lại')).text).toBe('Được.');
});

it('takes one message at a time and can be stopped', async () => {
  replies.push('hang');
  await post('làm đi');
  expect((await post('nữa')).status).toBe(409);
  const end = settled();
  await fetch(`${base}/api/chat/stop`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
  expect((await end).state).toBe('stopped');
});

it('needs the edit token and a key, and never stores the key', async () => {
  replies.push(says('Chào.'));
  await ask('chào', 'very-secret-key');
  await ws.save();
  const { readFile } = await import('node:fs/promises');
  expect(await readFile(path.join(dir, `${ws.id}.json`), 'utf8')).not.toContain('very-secret-key');
  expect((await post('x', '')).status).toBe(400);
  token = 'wrong';
  expect((await post('x')).status).toBe(404);
});
