import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { diffScene, emptyScene, type Activity, type ChatMessage, type SceneDoc, type ServerMessage } from '@ai3d/shared';

const HISTORY = 50;
const ACTIVITY = 50;
const CHAT = 100;

interface Saved {
  editHash: string;
  viewHash: string;
  doc: SceneDoc;
  activity: Activity[];
  /** Missing in files written before the chat existed. */
  chat?: ChatMessage[];
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export class Workspace {
  private past: SceneDoc[] = [];
  private future: SceneDoc[] = [];
  private listeners = new Set<(m: ServerMessage) => void>();
  private saving: Promise<void> = Promise.resolve();
  aiActiveAt: number | null = null;

  constructor(
    readonly id: string,
    private file: string,
    private saved: Saved,
  ) {}

  get doc() {
    return this.saved.doc;
  }

  get chat(): ChatMessage[] {
    return this.saved.chat ?? [];
  }

  putChat(message: ChatMessage) {
    const known = this.chat.some((m) => m.id === message.id);
    const chat = known ? this.chat.map((m) => (m.id === message.id ? message : m)) : [...this.chat, message];
    this.saved = { ...this.saved, chat: chat.slice(-CHAT) };
    this.emit({ type: 'chat', message });
    if (message.state !== 'running') this.saveSoon();
  }

  get watched() {
    return this.listeners.size > 0;
  }

  /** `change` returns the new content; the revision number is managed here. */
  commit(tool: string, summary: string, change: Partial<Pick<SceneDoc, 'objects' | 'environment'>>) {
    this.past = [...this.past, this.doc].slice(-HISTORY);
    this.future = [];
    this.replace({ ...this.doc, ...change }, tool, summary);
  }

  undo(): boolean {
    const target = this.past.pop();
    if (!target) return false;
    this.future.push(this.doc);
    this.replace(target, 'undo', 'Hoàn tác');
    return true;
  }

  redo(): boolean {
    const target = this.future.pop();
    if (!target) return false;
    this.past.push(this.doc);
    this.replace(target, 'redo', 'Làm lại');
    return true;
  }

  private replace(content: SceneDoc, tool: string, summary: string) {
    const before = this.doc;
    // Revisions only go up, undo included, so viewers can order patches.
    const doc = { ...content, rev: before.rev + 1 };
    const activity: Activity = { at: Date.now(), tool, summary };
    this.saved = { ...this.saved, doc, activity: [...this.saved.activity, activity].slice(-ACTIVITY) };
    this.emit({ type: 'patch', patch: diffScene(before, doc), activity });
    this.saveSoon();
  }

  private saveSoon() {
    void this.save().catch((e) => console.error(`Could not save workspace ${this.id}:`, e));
  }

  touch() {
    this.aiActiveAt = Date.now();
    this.emit({ type: 'ai', at: this.aiActiveAt });
  }

  snapshot(): ServerMessage {
    const { doc, activity } = this.saved;
    return { type: 'snapshot', doc, activity, aiActiveAt: this.aiActiveAt, chat: this.chat };
  }

  subscribe(listener: (m: ServerMessage) => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private emit(m: ServerMessage) {
    for (const l of this.listeners) l(m);
  }

  /** Writes are serialised and atomic: a crash leaves the previous file intact. */
  save(): Promise<void> {
    const write = async () => {
      await writeFile(`${this.file}.tmp`, JSON.stringify(this.saved), { mode: 0o600 });
      await rename(`${this.file}.tmp`, this.file);
    };
    this.saving = this.saving.catch(() => {}).then(write);
    return this.saving;
  }

  allows(role: 'edit' | 'view', secret: string) {
    const expected = role === 'edit' ? this.saved.editHash : this.saved.viewHash;
    return timingSafeEqual(Buffer.from(sha(secret)), Buffer.from(expected));
  }
}

export class Store {
  private open = new Map<string, Promise<Workspace | null>>();

  constructor(private dir: string) {}

  async create() {
    await mkdir(this.dir, { recursive: true });
    const id = randomBytes(8).toString('hex');
    const edit = randomBytes(24).toString('hex');
    const view = randomBytes(24).toString('hex');
    const ws = new Workspace(id, this.file(id), {
      editHash: sha(edit),
      viewHash: sha(view),
      doc: emptyScene(),
      activity: [],
    });
    await ws.save();
    this.open.set(id, Promise.resolve(ws));
    return { workspace: ws, editToken: `${id}.${edit}`, viewToken: `${id}.${view}` };
  }

  /** A view token never opens a workspace for editing, and the other way round. */
  async find(role: 'edit' | 'view', token: string): Promise<Workspace | null> {
    const match = /^([0-9a-f]{16})\.([0-9a-f]{48})$/.exec(token);
    if (!match) return null;
    const [, id, secret] = match;
    let pending = this.open.get(id);
    if (!pending) {
      pending = this.load(id);
      this.open.set(id, pending);
    }
    let ws: Workspace | null;
    try {
      ws = await pending;
    } catch (e) {
      this.open.delete(id);
      throw e;
    }
    if (!ws) this.open.delete(id);
    return ws?.allows(role, secret) ? ws : null;
  }

  private async load(id: string) {
    try {
      const saved: Saved = JSON.parse(await readFile(this.file(id), 'utf8'));
      // A reply still marked as running belongs to a run that died with the server.
      const chat = saved.chat?.map((m) => (m.state === 'running' ? { ...m, state: 'stopped' as const } : m));
      return new Workspace(id, this.file(id), { ...saved, chat });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }

  private file(id: string) {
    return path.join(this.dir, `${id}.json`);
  }
}
