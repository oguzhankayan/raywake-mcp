import { InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, expect, it, vi } from 'vitest';
import { createMcpServer, RaywakeClient } from '../src/server.js';

const model = 'm'; const input = { prompt: 'x' };
const TASKS_EXTENSION = 'io.modelcontextprotocol/tasks';

function response(data: unknown, init?: ResponseInit) { return new Response(JSON.stringify(data), init); }

function mockFetch(jobStatus: string) {
  return vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (String(url).includes('/quotes')) return response({ quote_id: 'q1', model, price_usd: '1.00', expires_at: new Date(Date.now() + 60_000).toISOString() });
    if (String(url).includes('/generate') && init?.method === 'POST') return response({ job_id: 'j1', status: 'running' });
    if (String(url).includes('/jobs/j1')) return response({ job_id: 'j1', status: jobStatus });
    return response({}, { status: 404 });
  });
}

// The v2 client SDK cannot decode resultType 'task' (the extension is server-author territory),
// so tests speak raw JSON-RPC on one end of the linked pair — this also verifies exact wire shapes.
interface RawReply { result?: Record<string, unknown>; error?: { code: number; message: string } }
function rawClient(transport: ReturnType<typeof InMemoryTransport.createLinkedPair>[0]) {
  let id = 0;
  const pending = new Map<number, (message: RawReply) => void>();
  transport.onmessage = (message: RawReply & { id?: number }) => {
    if (message.id !== undefined && pending.has(message.id)) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  };
  return {
    async request(method: string, params: Record<string, unknown> = {}, capabilities?: Record<string, unknown>): Promise<RawReply> {
      id += 1;
      const reply = new Promise<RawReply>(resolve => pending.set(id, resolve));
      await transport.send({ jsonrpc: '2.0', id, method, params: { ...params, _meta: {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        'io.modelcontextprotocol/clientInfo': { name: 'raw-modern-test', version: '1' },
        'io.modelcontextprotocol/clientCapabilities': capabilities ?? {},
      } } });
      return reply;
    },
  };
}

const sessions: { close: () => Promise<void> }[] = [];
// Replicates what serveStdio does for a modern-classified connection:
// pin the negotiated revision and install the server/discover handler.
async function connectModern(jobStatus = 'succeeded', fetch = mockFetch(jobStatus)) {
  const server = createMcpServer(new RaywakeClient({ apiKey: 'dummy', baseUrl: 'https://mock.invalid', fetch }));
  const inner = server.server as never as {
    _supportedProtocolVersions: string[]; _negotiatedProtocolVersion?: string;
    setRequestHandler(method: string, handler: () => unknown): void; _ondiscover(): unknown;
  };
  inner._supportedProtocolVersions = [...inner._supportedProtocolVersions, '2026-07-28'];
  inner._negotiatedProtocolVersion = '2026-07-28';
  inner.setRequestHandler('server/discover', () => inner._ondiscover());
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await ct.start();
  sessions.push({ close: async () => { await ct.close(); await server.close(); } });
  return { fetch, raw: rawClient(ct) };
}
afterEach(async () => { for (const session of sessions.splice(0)) await session.close(); });

const withTasks = { extensions: { [TASKS_EXTENSION]: {} } };

async function quoteThenGenerate(raw: ReturnType<typeof rawClient>, capabilities?: Record<string, unknown>) {
  await raw.request('tools/call', { name: 'quote', arguments: { model, input } }, capabilities);
  return raw.request('tools/call', { name: 'generate', arguments: { model, input, quote_id: 'q1' } }, capabilities);
}

it('advertises the tasks extension in server/discover', async () => {
  const { raw } = await connectModern();
  const reply = await raw.request('server/discover');
  expect(reply.error).toBeUndefined();
  expect(reply.result?.capabilities).toMatchObject({ extensions: { [TASKS_EXTENSION]: {} } });
});

it('answers generate with a CreateTaskResult when the request declares the tasks extension', async () => {
  const { raw, fetch } = await connectModern();
  const reply = await quoteThenGenerate(raw, withTasks);
  expect(reply.error).toBeUndefined();
  const task = reply.result!;
  expect(task).toMatchObject({
    resultType: 'task', taskId: 'j1', status: 'working', ttlMs: null, pollIntervalMs: expect.any(Number),
  });
  expect(task.createdAt).toEqual(expect.any(String));
  expect(task.lastUpdatedAt).toEqual(expect.any(String));
  expect((task._meta as { raywake: { idempotency_key: string } }).raywake.idempotency_key).toEqual(expect.any(String));
  expect(fetch.mock.calls.filter(([url, init]) => String(url).includes('/generate') && init?.method === 'POST')).toHaveLength(1);
});

it('carries the recovery key after a task-path submission timeout and reuses it on retry', async () => {
  const submissions = new Map<string, { job_id: string; status: string }>();
  let billablePosts = 0;
  let hangFirst = true;
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const target = String(url);
    if (target.includes('/quotes')) return response({ quote_id: 'q1', model, price_usd: '1.00', expires_at: new Date(Date.now() + 60_000).toISOString() });
    if (target.includes('/generate') && init?.method === 'POST') {
      const key = String((init.headers as Record<string, unknown>)['Idempotency-Key']);
      const existing = submissions.get(key);
      if (existing) return response(existing);
      billablePosts += 1;
      const job = { job_id: 'j1', status: 'queued' };
      submissions.set(key, job);
      if (hangFirst) {
        hangFirst = false;
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      }
      return response(job);
    }
    return response({}, { status: 404 });
  });
  const { raw } = await connectModern('succeeded', fetch);
  await raw.request('tools/call', { name: 'quote', arguments: { model, input } }, withTasks);
  vi.useFakeTimers();
  const pending = raw.request('tools/call', { name: 'generate', arguments: { model, input, quote_id: 'q1' } }, withTasks);
  await vi.advanceTimersByTimeAsync(15_000);
  const first = await pending;
  vi.useRealTimers();
  expect(first.error).toBeUndefined();
  expect(first.result?.isError).toBe(true);
  const structured = first.result?.structuredContent as Record<string, unknown>;
  expect(structured).toMatchObject({
    error: 'Raywake request interrupted or unavailable. For generation, the outcome may be unknown; retry only with the same idempotency_key.',
    idempotency_key: expect.any(String),
    instruction: 'If submission may have reached Raywake, retry generate with this same key, model, input and quote_id. Never use a new key to recover a lost response.',
  });
  const key = String(structured.idempotency_key);
  const retry = await raw.request('tools/call', { name: 'generate', arguments: { model, input, quote_id: 'q1', idempotency_key: key } }, withTasks);
  expect(retry.result).toMatchObject({ resultType: 'task', taskId: 'j1', status: 'working' });
  const posts = fetch.mock.calls.filter(([url, init]) => String(url).includes('/generate') && init?.method === 'POST');
  const keys = posts.map(([, init]) => (init?.headers as Record<string, string>)['Idempotency-Key']);
  expect(posts).toHaveLength(2);
  expect([...new Set(keys)]).toEqual([key]);
  expect(billablePosts).toBe(1);
});

it('answers generate with a blocking result when the request lacks the tasks extension', async () => {
  const { raw, fetch } = await connectModern();
  const reply = await quoteThenGenerate(raw);
  expect(reply.error).toBeUndefined();
  expect(reply.result?.resultType).toBe('complete');
  expect(reply.result).not.toHaveProperty('taskId');
  expect(reply.result?.structuredContent).toMatchObject({ job_id: 'j1', status: 'succeeded' });
  expect(fetch.mock.calls.filter(([url, init]) => String(url).includes('/generate') && init?.method === 'POST')).toHaveLength(1);
});

it('answers generate with a blocking result when extensions omit the tasks key', async () => {
  const { raw } = await connectModern();
  const reply = await quoteThenGenerate(raw, { extensions: {} });
  expect(reply.result?.resultType).toBe('complete');
  expect(reply.result).not.toHaveProperty('taskId');
});

it.each([
  ['succeeded', 'completed'], ['failed', 'failed'], ['needs_review', 'failed'],
  ['submission_unknown', 'failed'], ['needs_reconciliation', 'failed'], ['running', 'working'], ['queued', 'working'],
])('maps job status %s to task status %s in tasks/get without another paid call', async (jobStatus, taskStatus) => {
  const { raw, fetch } = await connectModern(jobStatus);
  await quoteThenGenerate(raw, withTasks);
  const before = fetch.mock.calls.length;
  const reply = await raw.request('tasks/get', { taskId: 'j1' }, withTasks);
  expect(reply.error).toBeUndefined();
  expect(reply.result).toMatchObject({ resultType: 'complete', taskId: 'j1', status: taskStatus, ttlMs: null, pollIntervalMs: expect.any(Number) });
  expect(fetch.mock.calls.slice(before).every(([url, init]) => String(url).includes('/jobs/') && init?.method !== 'POST')).toBe(true);
});

it('carries the terminal get_job result inside a completed tasks/get response', async () => {
  const { raw } = await connectModern('succeeded');
  await quoteThenGenerate(raw, withTasks);
  const reply = await raw.request('tasks/get', { taskId: 'j1' }, withTasks);
  const result = (reply.result as { result: { structuredContent: Record<string, unknown>; content: unknown[] } }).result;
  expect(result.structuredContent).toMatchObject({ job_id: 'j1', status: 'succeeded' });
  expect(Array.isArray(result.content)).toBe(true);
});

it('carries a JSON-RPC error object inside a failed tasks/get response', async () => {
  const { raw } = await connectModern('needs_review');
  await quoteThenGenerate(raw, withTasks);
  const reply = await raw.request('tasks/get', { taskId: 'j1' }, withTasks);
  expect(reply.result).toMatchObject({ status: 'failed', error: { code: expect.any(Number), message: expect.stringContaining('needs_review') } });
});

it('acknowledges tasks/cancel with an empty result and reports honestly afterwards', async () => {
  const { raw, fetch } = await connectModern('running');
  await quoteThenGenerate(raw, withTasks);
  const ack = await raw.request('tasks/cancel', { taskId: 'j1' }, withTasks);
  expect(ack.error).toBeUndefined();
  expect(ack.result).toMatchObject({ resultType: 'complete' });
  expect(ack.result).not.toHaveProperty('taskId');
  expect(ack.result).not.toHaveProperty('status');
  const after = await raw.request('tasks/get', { taskId: 'j1' }, withTasks);
  expect(after.result?.status).toBe('working');
  expect(after.result?.statusMessage).toContain('could not be stopped');
  expect(after.result?.statusMessage).toContain('may still finish and be billed as quoted');
  expect(fetch.mock.calls.filter(([url, init]) => String(url).includes('/generate') && init?.method === 'POST')).toHaveLength(1);
});

it('answers tasks/get and tasks/cancel for an unknown taskId with -32602', async () => {
  const { raw } = await connectModern();
  const get = await raw.request('tasks/get', { taskId: 'missing' }, withTasks);
  expect(get.error?.code).toBe(-32602);
  const cancel = await raw.request('tasks/cancel', { taskId: 'missing' }, withTasks);
  expect(cancel.error?.code).toBe(-32602);
});
