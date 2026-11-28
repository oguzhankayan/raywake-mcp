import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, expect, it, vi } from 'vitest';
import { createMcpServer, RaywakeClient } from '../src/server.js';

function response(data: unknown, init?: ResponseInit) { return new Response(JSON.stringify(data), init); }

function mockFetch() {
  return vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const target = String(url);
    if (target.includes('/v1/storage')) return response({ items: [
      { id: 'a1', kind: 'upload', url: 'https://api.raywake.com/files/x.mp4', content_type: 'video/mp4', size_bytes: 100 },
      { id: 'a2', kind: 'upload', url: 'https://evil.example.com/x.mp4', content_type: 'video/mp4' },
    ] });
    if (target.includes('/v1/jobs/j1')) return response({ job_id: 'j1', status: 'succeeded', outputs: [
      { url: 'https://cdn.raywake.com/out/1.png', content_type: 'image/png', name: 'render.png' },
    ] });
    if (target.includes('/v1/generate') && init?.method === 'POST') return response({ job_id: 'j1', status: 'succeeded', outputs: [
      { url: 'https://cdn.raywake.com/out/1.png', content_type: 'image/png' },
    ] });
    if (target.includes('/v1/quotes')) return response({ quote_id: 'q1', model: 'm', price_usd: '1.00', expires_at: new Date(Date.now() + 60_000).toISOString() });
    return response({}, { status: 404 });
  });
}

const sessions: { close: () => Promise<void> }[] = [];
async function connectLegacy() {
  const fetch = mockFetch();
  const server = createMcpServer(new RaywakeClient({ apiKey: 'dummy', baseUrl: 'https://mock.invalid', fetch }));
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  const client = new Client({ name: 'test', version: '1' }, { capabilities: {} });
  await client.connect(ct);
  sessions.push({ close: async () => { await client.close(); await server.close(); } });
  return { client, server, fetch };
}
afterEach(async () => { for (const session of sessions.splice(0)) await session.close(); });

it('lists an outputSchema and icons for every tool', async () => {
  const { client } = await connectLegacy();
  const { tools } = await client.listTools();
  expect(tools).toHaveLength(11);
  for (const tool of tools) {
    expect(tool.outputSchema, `${tool.name} outputSchema`).toBeDefined();
    expect(tool.icons?.some(icon => icon.src === 'https://raywake.si/icon.svg'), `${tool.name} icons`).toBe(true);
  }
});

it('advertises server icons to the client', async () => {
  const { client } = await connectLegacy();
  const meta = client.getServerVersion() as { icons?: { src: string }[] } | undefined;
  expect(meta?.icons?.some(icon => icon.src === 'https://raywake.si/apple-icon.png')).toBe(true);
});

it('appends resource_link blocks for list_media files on owned hosts', async () => {
  const { client } = await connectLegacy();
  const result = await client.callTool({ name: 'list_media', arguments: {} }) as {
    content: { type: string; uri?: string; mimeType?: string }[];
  };
  const links = result.content.filter(block => block.type === 'resource_link');
  expect(links).toHaveLength(1);
  expect(links[0]).toMatchObject({ uri: 'https://api.raywake.com/files/x.mp4', mimeType: 'video/mp4' });
});

it('appends resource_link blocks for job outputs in get_job', async () => {
  const { client } = await connectLegacy();
  const result = await client.callTool({ name: 'get_job', arguments: { job_id: 'j1', wait_seconds: 0 } }) as {
    content: { type: string; uri?: string; name?: string }[]; structuredContent?: Record<string, unknown>;
  };
  expect(result.structuredContent).toMatchObject({ job_id: 'j1', status: 'succeeded' });
  const links = result.content.filter(block => block.type === 'resource_link');
  expect(links).toHaveLength(1);
  expect(links[0]).toMatchObject({ uri: 'https://cdn.raywake.com/out/1.png', name: 'render.png' });
});

it('sends monotonically increasing progress notifications while waiting', async () => {
  let polls = 0;
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (String(url).includes('/v1/quotes')) return response({ quote_id: 'q1', model: 'm', price_usd: '1.00', expires_at: new Date(Date.now() + 60_000).toISOString() });
    if (String(url).includes('/v1/generate') && init?.method === 'POST') return response({ job_id: 'j1', status: 'running' });
    if (String(url).includes('/v1/jobs/j1')) {
      polls += 1;
      return response({ job_id: 'j1', status: polls >= 3 ? 'succeeded' : 'running' });
    }
    return response({}, { status: 404 });
  });
  const server = createMcpServer(new RaywakeClient({ apiKey: 'dummy', baseUrl: 'https://mock.invalid', fetch }));
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await ct.start();
  sessions.push({ close: async () => { await ct.close(); await server.close(); } });
  const progress: { progress: number; message?: string }[] = [];
  const tokens: unknown[] = [];
  const waiters = new Map<number, (message: Record<string, unknown>) => void>();
  ct.onmessage = (message: Record<string, unknown> & { id?: number; method?: string; params?: Record<string, unknown> }) => {
    if (message.method === 'notifications/progress') {
      progress.push(message.params as { progress: number; message?: string });
      tokens.push(message.params?.progressToken);
    }
    if (typeof message.id === 'number') waiters.get(message.id)?.(message);
  };
  const replyTo = (id: number) => new Promise<Record<string, unknown>>(resolve => waiters.set(id, resolve));
  const quoting = replyTo(6);
  await ct.send({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: {
    name: 'quote', arguments: { model: 'm', input: { prompt: 'x' } },
  } });
  await quoting;
  const generating = replyTo(7);
  await ct.send({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: {
    name: 'generate', arguments: { model: 'm', input: { prompt: 'x' }, quote_id: 'q1' },
    _meta: { progressToken: 'tok-1' },
  } });
  const reply = await generating;
  expect(reply.error).toBeUndefined();
  expect(progress.length).toBeGreaterThanOrEqual(2);
  for (let index = 1; index < progress.length; index++) {
    expect(progress[index].progress).toBeGreaterThan(progress[index - 1].progress);
  }
  expect(progress.every(p => /running|succeeded/.test(p.message ?? ''))).toBe(true);
  expect(tokens.every(token => token === 'tok-1')).toBe(true);
});

it('sends no progress notifications without a progressToken', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async url => {
    if (String(url).includes('/v1/jobs/j1')) return response({ job_id: 'j1', status: 'succeeded' });
    return response({}, { status: 404 });
  });
  const server = createMcpServer(new RaywakeClient({ apiKey: 'dummy', baseUrl: 'https://mock.invalid', fetch }));
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await ct.start();
  sessions.push({ close: async () => { await ct.close(); await server.close(); } });
  let progressCount = 0;
  const done = new Promise<Record<string, unknown>>(resolve => {
    ct.onmessage = (message: Record<string, unknown> & { id?: number; method?: string }) => {
      if (message.method === 'notifications/progress') progressCount += 1;
      if (message.id === 9) resolve(message);
    };
  });
  await ct.send({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: {
    name: 'get_job', arguments: { job_id: 'j1', wait_seconds: 0 },
  } });
  await done;
  expect(progressCount).toBe(0);
});
