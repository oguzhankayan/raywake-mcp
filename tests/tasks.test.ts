import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createMcpServer, RaywakeClient } from '../src/server.js';

const model = 'm'; const input = { prompt: 'x' };
const sessions: { client: Client; server: ReturnType<typeof createMcpServer> }[] = [];
function response(data: unknown) { return new Response(JSON.stringify(data)); }
async function connect(jobStatus = 'succeeded') {
  const fetch = vi.fn<typeof globalThis.fetch>(async url => {
    if (String(url).includes('/quotes')) return response({ quote_id: 'q1', model, price_usd: '1.00', expires_at: new Date(Date.now() + 60_000).toISOString() });
    if (String(url).includes('/generate')) return response({ job_id: 'j1', status: 'running' });
    if (String(url).includes('/jobs/j1')) return response({ job_id: 'j1', status: jobStatus });
    return response({});
  });
  const server = createMcpServer(new RaywakeClient({ apiKey: 'dummy', baseUrl: 'https://mock.invalid', fetch }));
  const client = new Client({ name: 'tasks-test', version: '1' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  sessions.push({ client, server });
  await server.connect(st); await client.connect(ct);
  await client.request({ method: 'tools/call', params: { name: 'quote', arguments: { model, input } } }, z.any());
  return { client, fetch };
}
afterEach(async () => { for (const session of sessions.splice(0)) { await session.client.close(); await session.server.close(); } });

it('returns a task only for task-augmented generate and makes exactly one paid POST', async () => {
  const { client, fetch } = await connect();
  const result = await client.request({ method: 'tools/call', params: { name: 'generate', arguments: { model, input, quote_id: 'q1' }, task: {} } }, z.any());
  expect(result.task).toMatchObject({ taskId: 'j1', status: 'working', ttl: null });
  expect(result._meta.raywake.idempotency_key).toEqual(expect.any(String));
  expect(fetch.mock.calls.filter(([url, init]) => String(url).includes('/generate') && init?.method === 'POST').length).toBe(1);
  const plain = await client.callTool({ name: 'generate', arguments: { model, input, quote_id: 'q1', idempotency_key: result._meta.raywake.idempotency_key } });
  expect(plain.structuredContent).toMatchObject({ job_id: 'j1' });
  expect(plain).not.toHaveProperty('task');
});

it.each([
  ['succeeded', 'completed'], ['failed', 'failed'], ['needs_review', 'failed'], ['running', 'working'],
])('maps job status %s to task status %s without another paid call', async (jobStatus, taskStatus) => {
  const { client, fetch } = await connect(jobStatus);
  await client.request({ method: 'tools/call', params: { name: 'generate', arguments: { model, input, quote_id: 'q1' }, task: {} } }, z.any());
  const before = fetch.mock.calls.length;
  const task = await client.request({ method: 'tasks/get', params: { taskId: 'j1' } }, z.any());
  expect(task.status).toBe(taskStatus);
  expect(fetch.mock.calls.slice(before).every(([url, init]) => String(url).includes('/jobs/') && init?.method !== 'POST')).toBe(true);
});

it('returns the terminal get_job result from tasks/result', async () => {
  const { client } = await connect();
  await client.request({ method: 'tools/call', params: { name: 'generate', arguments: { model, input, quote_id: 'q1' }, task: {} } }, z.any());
  const result = await client.request({ method: 'tasks/result', params: { taskId: 'j1' } }, z.any());
  expect(result.structuredContent).toMatchObject({ job_id: 'j1', status: 'succeeded' });
});

it('acknowledges cancel honestly while the Raywake job continues', async () => {
  const { client, fetch } = await connect();
  await client.request({ method: 'tools/call', params: { name: 'generate', arguments: { model, input, quote_id: 'q1' }, task: {} } }, z.any());
  const cancelled = await client.request({ method: 'tasks/cancel', params: { taskId: 'j1' } }, z.any());
  expect(cancelled.status).toBe('cancelled');
  expect(cancelled.statusMessage).toContain('could not be stopped');
  expect(cancelled.statusMessage).toContain('may still finish and be billed as quoted');
  expect(fetch.mock.calls.filter(([url, init]) => String(url).includes('/generate') && init?.method === 'POST')).toHaveLength(1);
});
