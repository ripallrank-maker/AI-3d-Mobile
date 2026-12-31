import { createServer } from 'node:http';

export type Reply = { content: any[]; stop_reason: string } | { status: number; message: string } | 'hang';

export const says = (text: string): Reply => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn' });
export const uses = (name: string, input: object): Reply => ({
  content: [{ type: 'tool_use', id: `t${Math.random()}`, name, input }],
  stop_reason: 'tool_use',
});

/** Stands in for the Claude API: queue `replies`, then read what was `asked`. */
export function createFakeClaude() {
  const replies: Reply[] = [];
  const asked: { key: unknown; body: any }[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    asked.push({ key: req.headers.authorization, body: JSON.parse(raw) });
    const reply = replies.shift() ?? { status: 400, message: 'No reply queued' };
    if (reply === 'hang') return;
    if ('status' in reply) {
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify({ type: 'error', error: { type: 'x', message: reply.message } }));
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send('message_start', {
      message: {
        id: 'msg', type: 'message', role: 'assistant', model: 'm', content: [], stop_reason: null, stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    });
    reply.content.forEach((block, index) => {
      const isText = block.type === 'text';
      send('content_block_start', { index, content_block: isText ? { type: 'text', text: '' } : { ...block, input: {} } });
      send('content_block_delta', {
        index,
        delta: isText ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
      });
      send('content_block_stop', { index });
    });
    send('message_delta', { delta: { stop_reason: reply.stop_reason, stop_sequence: null }, usage: { output_tokens: 1 } });
    send('message_stop', {});
    res.end();
  });
  return { server, replies, asked };
}
