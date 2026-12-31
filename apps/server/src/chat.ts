import { createHash, randomUUID } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { mcpTools, type MCPClientLike } from '@anthropic-ai/sdk/helpers/beta/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { ChatMessage } from '@ai3d/shared';
import type { Workspace } from './store.js';
import { createMcpServer, INSTRUCTIONS } from './tools.js';

const MODEL = 'claude-opus-5-6';
const MAX_STEPS = 40;
/** Past this, the next turn starts over from the plain transcript instead of the full history. */
const MAX_CONTEXT = 150_000;
const EMIT_EVERY_MS = 150;

const SYSTEM = `${INSTRUCTIONS}

You are chatting with that person inside the viewer app, on a small screen. Reply in their language, in one to three short sentences of plain text without Markdown. Do not mention ids, tools or coordinates unless asked. When a request leaves details open, choose sensible ones and build; ask only when a wrong guess would waste real work. Other AI apps may edit the same scene between messages, so call get_scene before you change something that already exists.`;

export class ChatBusyError extends Error {}

/** Shown to the person as is. */
class ReplyError extends Error {}

type History = Anthropic.Beta.BetaMessageParam[];
type Photos = { messageId: string; jpegs: string[] };

/** The in-app assistant: the same MCP tools as any outside AI, run with the person's own API key. */
export class Chat {
  private running = new Map<string, AbortController>();
  /** Only in memory. `key` is a hash: thinking blocks are valid only for the account that made them. */
  private histories = new WeakMap<Workspace, { key: string; messages: History }>();

  /** The last photos sent, so that a conversation rebuilt from the transcript still has them. Only in memory. */
  private photos = new WeakMap<Workspace, Photos>();

  /** `jpegs` are base64. */
  send(ws: Workspace, text: string, apiKey: string, jpegs: string[] = []) {
    if (this.running.has(ws.id)) throw new ChatBusyError('The assistant is still working');
    const abort = new AbortController();
    this.running.set(ws.id, abort);
    const key = createHash('sha256').update(apiKey).digest('hex');
    const known = this.histories.get(ws);
    const past = known?.key === key ? known.messages : transcript(ws.chat, this.photos.get(ws));
    // Kept again only if this turn ends well; otherwise the next one uses the transcript.
    this.histories.delete(ws);

    const id = randomUUID();
    ws.putChat({ id, role: 'user', text, at: Date.now(), state: 'done', ...(jpegs.length && { photos: jpegs.length }) });
    if (jpegs.length) this.photos.set(ws, { messageId: id, jpegs });
    const reply: ChatMessage = { id: randomUUID(), role: 'assistant', text: '', at: Date.now(), state: 'running' };
    ws.putChat(reply);

    void this.run(ws, [...past, { role: 'user', content: withPhotos(text, jpegs) }], apiKey, abort.signal, (t) => {
      reply.text = t;
      ws.putChat({ ...reply });
    })
      .then((messages) => {
        if (messages) this.histories.set(ws, { key, messages });
        reply.state = 'done';
      })
      .catch((e) => {
        reply.state = abort.signal.aborted ? 'stopped' : 'error';
        if (!abort.signal.aborted) reply.text = [reply.text, explain(e)].filter(Boolean).join('\n\n');
      })
      .finally(() => {
        this.running.delete(ws.id);
        ws.putChat({ ...reply });
      });
  }

  stop(ws: Workspace) {
    this.running.get(ws.id)?.abort();
  }

  /** Returns the history to continue from, or null when it has grown too long. */
  private async run(ws: Workspace, messages: History, apiKey: string, signal: AbortSignal, show: (text: string) => void) {
    const [near, far] = InMemoryTransport.createLinkedPair();
    const server = createMcpServer(ws);
    const mcp = new Client({ name: 'in-app-chat', version: '0.1.0' });
    try {
      await server.connect(far);
      await mcp.connect(near);
      const { tools } = await mcp.listTools();
      // authToken: null keeps any credential of the server itself out of this request.
      const anthropic = new Anthropic({ apiKey, authToken: null });
      const runner = anthropic.beta.messages.toolRunner(
        {
          model: MODEL,
          max_tokens: 64_000,
          max_iterations: MAX_STEPS,
          system: SYSTEM,
          output_config: { effort: 'medium' },
          cache_control: { type: 'ephemeral' },
          tools: mcpTools(tools, mcp as MCPClientLike),
          messages,
          stream: true,
          // If a safety check declines by mistake, another model picks the turn up. Threads may skip that.
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          thread: false,
        },
        { signal },
      );

      let done = '';
      let last: Anthropic.Beta.BetaMessage | null = null;
      for await (const stream of runner) {
        ws.touch();
        let text = '';
        let shown = 0;
        stream.on('text', (delta) => {
          text += delta;
          if (Date.now() - shown < EMIT_EVERY_MS) return;
          shown = Date.now();
          show(join(done, text));
        });
        last = await stream.finalMessage();
        done = join(done, text);
        show(done);
        if (last.stop_reason === 'refusal') throw new ReplyError('AI từ chối yêu cầu này. Hãy thử diễn đạt khác.');
        if (last.stop_reason === 'max_tokens') throw new ReplyError('Câu trả lời quá dài nên bị cắt. Hãy chia yêu cầu nhỏ hơn.');
        if (last.stop_reason !== 'tool_use' && last.stop_reason !== 'end_turn' && last.stop_reason !== 'pause_turn') {
          throw new ReplyError(`AI dừng giữa chừng (${last.stop_reason}).`);
        }
      }
      signal.throwIfAborted();
      if (!last) throw new ReplyError('AI không trả lời.');
      if (last.stop_reason !== 'end_turn') throw new ReplyError('AI đã làm quá nhiều bước nên tạm dừng. Nhắn “làm tiếp” để tiếp tục.');
      if (!done) show('Xong.');

      const { usage } = last;
      const size = usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
      if (size > MAX_CONTEXT) return null;
      const history = [...runner.params.messages];
      if (history.at(-1)?.role !== 'assistant') history.push({ role: 'assistant', content: last.content });
      return history;
    } finally {
      await mcp.close();
      await server.close();
    }
  }
}

const join = (a: string, b: string) => [a, b.trim()].filter(Boolean).join('\n\n');

/** What was said, without the tool calls. The scene itself is always one get_scene away. */
function transcript(chat: ChatMessage[], photos?: Photos): History {
  return chat
    .filter((m) => m.text && m.state !== 'error')
    .slice(-30)
    .map(({ id, role, text }) => ({ role, content: withPhotos(text, id === photos?.messageId ? photos.jpegs : []) }));
}

function withPhotos(text: string, jpegs: string[]): string | Anthropic.Beta.BetaContentBlockParam[] {
  if (!jpegs.length) return text;
  return [
    ...jpegs.map((data) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data } })),
    { type: 'text' as const, text },
  ];
}

function explain(e: unknown): string {
  if (e instanceof ReplyError) return e.message;
  if (e instanceof Anthropic.AuthenticationError) return 'API key không đúng hoặc đã bị thu hồi.';
  if (e instanceof Anthropic.PermissionDeniedError) return 'API key này không có quyền dùng model.';
  if (e instanceof Anthropic.RateLimitError) return 'Đã chạm giới hạn của API key. Hãy đợi một lát rồi thử lại.';
  if (e instanceof Anthropic.APIConnectionError) return 'Server không gọi được Claude. Hãy thử lại.';
  if (e instanceof Anthropic.APIError) {
    // Billing and account problems arrive here, and only the API's own words say which.
    const detail = (e.error as { error?: { message?: string } } | undefined)?.error?.message;
    return `Claude báo lỗi ${e.status ?? ''}: ${detail ?? 'không rõ nguyên nhân'}`;
  }
  console.error('Chat failed:', e instanceof Error ? e.stack : e);
  return 'Có lỗi trên server. Hãy thử lại.';
}
