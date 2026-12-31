import { createServer, type Server } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocketServer, type WebSocket } from 'ws';
import { Chat, ChatBusyError } from './chat.js';
import { exportGlb } from './glb.js';
import type { Store } from './store.js';
import { createMcpServer } from './tools.js';

const NEW_PER_HOUR = 30;

export function createApp(store: Store, webDir = process.env.WEB_DIR): Server {
  const app = express();
  app.disable('x-powered-by');
  // Number of reverse proxies in front, so that req.ip is the real client.
  if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY));
  app.use(express.json({ limit: '2mb' }));
  // Access is by token, never by cookie, so any origin may ask.
  app.use((req, res, next) => {
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*, Authorization, X-Api-Key',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Referrer-Policy': 'no-referrer',
    });
    if (req.method === 'OPTIONS') res.sendStatus(204);
    else next();
  });

  app.get('/health', (_req, res) => void res.json({ ok: true }));

  let created = new Map<string, number>();
  setInterval(() => (created = new Map()), 3_600_000).unref();
  app.post('/api/workspaces', async (req, res) => {
    const ip = req.ip ?? '';
    const count = (created.get(ip) ?? 0) + 1;
    if (count > NEW_PER_HOUR) return void res.status(429).json({ error: 'Too many new workspaces, try again later' });
    created.set(ip, count);
    const { editToken, viewToken } = await store.create();
    res.status(201).json({ editToken, viewToken });
  });

  app.get('/api/scene.glb', async (req, res) => {
    const ws = await store.find('view', String(req.query.token ?? ''));
    if (!ws) return void res.status(404).json({ error: 'Unknown workspace' });
    res.type('model/gltf-binary').attachment('scene.glb').send(await exportGlb(ws.doc));
  });

  // Lets a viewer tell a server it cannot reach from a workspace that is gone.
  app.get('/api/workspace', async (req, res) => {
    const ws = await store.find('view', String(req.query.token ?? ''));
    res.status(ws ? 200 : 404).json({ exists: !!ws });
  });

  const chat = new Chat();
  const editing = (req: Request) => store.find('edit', /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '');
  // Answers at once. The reply and the changes reach the app through its socket.
  app.post('/api/chat', async (req, res) => {
    const ws = await editing(req);
    if (!ws) return void res.status(404).json({ error: 'Unknown workspace' });
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    const apiKey = req.get('x-api-key')?.trim();
    if (!text || text.length > 8000) return void res.status(400).json({ error: 'Send between 1 and 8000 characters' });
    if (!apiKey) return void res.status(400).json({ error: 'Missing API key' });
    try {
      chat.send(ws, text, apiKey);
    } catch (e) {
      if (e instanceof ChatBusyError) return void res.status(409).json({ error: e.message });
      throw e;
    }
    res.status(202).json({ ok: true });
  });
  app.post('/api/chat/stop', async (req, res) => {
    const ws = await editing(req);
    if (!ws) return void res.status(404).json({ error: 'Unknown workspace' });
    chat.stop(ws);
    res.json({ ok: true });
  });

  // The secret can sit in the URL (clients without header support) or in a bearer header.
  app.post(['/mcp', '/mcp/:token'], async (req, res) => {
    const token = req.params.token ?? /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '';
    const ws = await store.find('edit', String(token));
    if (!ws) return void res.status(404).json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unknown workspace' } });
    ws.touch();
    const mcp = createMcpServer(ws);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => void mcp.close());
    await mcp.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  // Stateless: there is no server-to-client stream to open or session to delete.
  app.all(['/mcp', '/mcp/:token'], (_req, res) => void res.status(405).set('Allow', 'POST').end());

  // The web build of the viewer, for trying it on a phone without installing anything.
  if (webDir) app.use(express.static(webDir));

  app.use((err: Error & { status?: number }, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const status = err.status ?? 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Server error' : err.message });
  });

  const server = createServer(app);
  attachViewers(server, store);
  return server;
}

/** Viewers receive the scene. Nothing they send is ever read. */
function attachViewers(server: Server, store: Store) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  server.on('upgrade', async (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    try {
      const url = new URL(req.url ?? '', 'http://localhost');
      const ws = url.pathname === '/ws' ? await store.find('view', url.searchParams.get('token') ?? '') : null;
      if (!ws) return void socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      wss.handleUpgrade(req, socket, head, (client) => {
        client.on('error', () => client.terminate());
        client.send(JSON.stringify(ws.snapshot()));
        client.on('close', ws.subscribe((m) => client.send(JSON.stringify(m))));
      });
    } catch (e) {
      console.error(e);
      socket.destroy();
    }
  });

  // Phones vanish without closing the socket; drop those that stop answering.
  const answered = new WeakSet<WebSocket>();
  const pinged = new WeakSet<WebSocket>();
  const timer = setInterval(() => {
    for (const c of wss.clients) {
      if (pinged.has(c) && !answered.has(c)) {
        c.terminate();
        continue;
      }
      answered.delete(c);
      if (!pinged.has(c)) c.on('pong', () => answered.add(c));
      pinged.add(c);
      c.ping();
    }
  }, 30_000);
  timer.unref();
  server.on('close', () => clearInterval(timer));
}
