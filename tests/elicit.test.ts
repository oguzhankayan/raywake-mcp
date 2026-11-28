import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, expect, it, vi } from 'vitest';
import { createMcpServer, RaywakeClient } from '../src/server.js';

const modelDocument = {
  id: 'm', name: 'Mock model',
  openapi: { components: { schemas: { Input: {
    type: 'object', required: ['prompt', 'mode'],
    properties: {
      prompt: { type: 'string', description: 'Prompt text' },
      mode: { type: 'string', enum: ['fast', 'hq'], default: 'fast', description: 'Render mode' },
      width: { type: 'integer', minimum: 64, maximum: 1024 },
    },
  } } } },
};
const objectModelDocument = {
  id: 'm2', name: 'Object model',
  openapi: { components: { schemas: { Input: {
    type: 'object', required: ['prompt', 'config'],
    properties: { prompt: { type: 'string' }, config: { type: 'object' } },
  } } } },
};

function response(data: unknown, init?: ResponseInit) { return new Response(JSON.stringify(data), init); }

// The first quote POST fails 400 once; later ones succeed. Records every request body.
function mockFetch() {
  let failed = false;
  return vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const target = String(url);
    if (target.includes('/v1/models/m2')) return response(objectModelDocument);
    if (target.includes('/v1/models/m')) return response(modelDocument);
    if (target.includes('/v1/quotes') && init?.method === 'POST') {
      if (!failed) { failed = true; return response({ detail: 'missing field' }, { status: 400 }); }
      return response({ quote_id: 'q1', model: 'm', price_usd: '1.00', expires_at: new Date(Date.now() + 60_000).toISOString() });
    }
    if (target.includes('/v1/generate') && init?.method === 'POST') return response({ job_id: 'j1', status: 'succeeded' });
    return response({}, { status: 404 });
  });
}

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
async function connectModern() {
  const fetch = mockFetch();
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

const withElicit = { elicitation: {} };
const input = { prompt: 'x' };

function quoteCalls(fetch: ReturnType<typeof mockFetch>) {
  return fetch.mock.calls.filter(([url, init]) => String(url).includes('/v1/quotes') && init?.method === 'POST');
}
function callQuote(raw: ReturnType<typeof rawClient>, args: Record<string, unknown>, capabilities?: Record<string, unknown>, extra?: Record<string, unknown>) {
  return raw.request('tools/call', { name: 'quote', arguments: args, ...extra }, capabilities);
}

it('returns input_required with a form elicitation when a required input is missing', async () => {
  const { raw } = await connectModern();
  const reply = await callQuote(raw, { model: 'm', input }, withElicit);
  expect(reply.error).toBeUndefined();
  expect(reply.result?.resultType).toBe('input_required');
  const requests = reply.result?.inputRequests as Record<string, { method: string; params: Record<string, unknown> }>;
  const elicit = requests['raywake-inputs'];
  expect(elicit.method).toBe('elicitation/create');
  const schema = elicit.params.requestedSchema as { required: string[]; properties: Record<string, { enum?: string[]; type: string }> };
  expect(schema.required).toEqual(['mode']);
  expect(schema.properties.mode.enum).toEqual(['fast', 'hq']);
  expect(schema.properties.mode.default).toBe('fast');
  expect(schema.properties).not.toHaveProperty('prompt');
  expect(String(elicit.params.message)).toContain('mode');
  expect(String(elicit.params.message)).not.toMatch(/price|pay|secret|key/i);
});

it('retries the quote with merged input when the user accepts', async () => {
  const { raw, fetch } = await connectModern();
  const first = await callQuote(raw, { model: 'm', input }, withElicit);
  expect(first.result?.resultType).toBe('input_required');
  const retry = await callQuote(raw, { model: 'm', input }, withElicit, {
    inputResponses: { 'raywake-inputs': { action: 'accept', content: { mode: 'hq' } } },
  });
  expect(retry.error).toBeUndefined();
  expect(retry.result?.resultType).toBe('complete');
  expect(retry.result?.structuredContent).toMatchObject({ quote_id: 'q1' });
  const calls = quoteCalls(fetch);
  expect(calls).toHaveLength(2);
  expect(JSON.parse(String(calls[1][1]?.body))).toMatchObject({ input: { prompt: 'x', mode: 'hq' } });
});

it('returns the merged input with an elicited quote and passes it exactly to generate', async () => {
  const { raw, fetch } = await connectModern();
  const first = await callQuote(raw, { model: 'm', input }, withElicit);
  expect(first.result?.resultType).toBe('input_required');
  const retry = await callQuote(raw, { model: 'm', input }, withElicit, {
    inputResponses: { 'raywake-inputs': { action: 'accept', content: { mode: 'hq' } } },
  });
  const quoted = retry.result?.structuredContent as Record<string, unknown>;
  expect(quoted).toMatchObject({ quote_id: 'q1', input: { prompt: 'x', mode: 'hq' } });
  expect(quoted.instruction).toBe('Show this USD price and expiry to the user and obtain approval before calling generate. For usage-settled jobs this is the maximum reservation; unused balance is returned. This quote was priced for the exact input returned here as "input"; call generate with exactly this input and this quote_id.');
  const generated = await raw.request('tools/call', { name: 'generate', arguments: { model: 'm', input: quoted.input, quote_id: 'q1' } }, withElicit);
  expect(generated.error).toBeUndefined();
  expect(generated.result?.isError).toBeUndefined();
  expect(generated.result?.structuredContent).toMatchObject({ job_id: 'j1', status: 'succeeded', idempotency_key: expect.any(String) });
  const posts = fetch.mock.calls.filter(([url, init]) => String(url).includes('/v1/generate') && init?.method === 'POST');
  expect(posts).toHaveLength(1);
  expect(JSON.parse(String(posts[0][1]?.body))).toEqual({ model: 'm', input: { prompt: 'x', mode: 'hq' }, quote_id: 'q1' });
});

it('keeps the original input fields the form did not ask for', async () => {
  const { raw, fetch } = await connectModern();
  await callQuote(raw, { model: 'm', input: { prompt: 'x', width: 256 } }, withElicit);
  await callQuote(raw, { model: 'm', input: { prompt: 'x', width: 256 } }, withElicit, {
    inputResponses: { 'raywake-inputs': { action: 'accept', content: { mode: 'fast' } } },
  });
  const calls = quoteCalls(fetch);
  expect(JSON.parse(String(calls[1][1]?.body))).toMatchObject({ input: { prompt: 'x', width: 256, mode: 'fast' } });
});

it('returns an error and does not re-quote when the user declines', async () => {
  const { raw, fetch } = await connectModern();
  await callQuote(raw, { model: 'm', input }, withElicit);
  const retry = await callQuote(raw, { model: 'm', input }, withElicit, {
    inputResponses: { 'raywake-inputs': { action: 'decline' } },
  });
  expect(retry.result?.resultType).toBe('complete');
  expect(retry.result?.isError).toBe(true);
  expect(retry.result?.structuredContent).toMatchObject({ error_code: 'elicit_declined' });
  expect(quoteCalls(fetch)).toHaveLength(1);
});

it('keeps the plain error when the client declares no elicitation capability', async () => {
  const { raw, fetch } = await connectModern();
  const reply = await callQuote(raw, { model: 'm', input }, {});
  expect(reply.result?.resultType).toBe('complete');
  expect(reply.result?.isError).toBe(true);
  expect(reply.result?.structuredContent).toMatchObject({
    error: 'Invalid model input or quote. Read get_model, use its exact input schema, then re-quote if the input changes.',
  });
  const modelFetches = fetch.mock.calls.filter(([url]) => String(url).includes('/v1/models/m'));
  expect(modelFetches).toHaveLength(0);
});

it('keeps the plain error when a deficient field is not form-elicitable', async () => {
  const { raw } = await connectModern();
  const reply = await callQuote(raw, { model: 'm2', input }, withElicit);
  expect(reply.result?.isError).toBe(true);
  expect(reply.result?.resultType).toBe('complete');
  expect(reply.result?.structuredContent).not.toHaveProperty('error_code', 'elicit_declined');
});

it('quotes valid input without eliciting', async () => {
  const fetch = mockFetch();
  const server = createMcpServer(new RaywakeClient({ apiKey: 'dummy', baseUrl: 'https://mock.invalid', fetch }));
  const inner = server.server as never as { _supportedProtocolVersions: string[]; _negotiatedProtocolVersion?: string };
  inner._supportedProtocolVersions = [...inner._supportedProtocolVersions, '2026-07-28'];
  inner._negotiatedProtocolVersion = '2026-07-28';
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await ct.start();
  sessions.push({ close: async () => { await ct.close(); await server.close(); } });
  const raw = rawClient(ct);
  const reply = await callQuote(raw, { model: 'm', input: { prompt: 'x', mode: 'fast' } }, withElicit);
  // First quote failed 400 — but the input has no deficiency, so the plain error stands
  // (the schema lookup happens to learn that; no elicitation is produced).
  expect(reply.result?.isError).toBe(true);
  expect(reply.result?.resultType).toBe('complete');
  expect(reply.result).not.toHaveProperty('inputRequests');
  const second = await callQuote(raw, { model: 'm', input: { prompt: 'x', mode: 'fast' } }, withElicit);
  expect(second.result?.isError).toBeUndefined();
  expect(second.result?.structuredContent).toMatchObject({ quote_id: 'q1' });
});

it('never elicits for non-input failures like 402 payment errors', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async url => {
    if (String(url).includes('/v1/quotes')) return response({}, { status: 402 });
    return response({}, { status: 404 });
  });
  const server = createMcpServer(new RaywakeClient({ apiKey: 'dummy', baseUrl: 'https://mock.invalid', fetch }));
  const inner = server.server as never as { _supportedProtocolVersions: string[]; _negotiatedProtocolVersion?: string };
  inner._supportedProtocolVersions = [...inner._supportedProtocolVersions, '2026-07-28'];
  inner._negotiatedProtocolVersion = '2026-07-28';
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await ct.start();
  sessions.push({ close: async () => { await ct.close(); await server.close(); } });
  const raw = rawClient(ct);
  const reply = await callQuote(raw, { model: 'm', input }, withElicit);
  expect(reply.result?.isError).toBe(true);
  expect(reply.result?.resultType).toBe('complete');
});

it('legacy era: the SDK shim fulfils the same input_required return server-to-client', async () => {
  const fetch = mockFetch();
  const server = createMcpServer(new RaywakeClient({ apiKey: 'dummy', baseUrl: 'https://mock.invalid', fetch }));
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  const client = new Client({ name: 'legacy-test', version: '1' }, { capabilities: { elicitation: {} } });
  client.setRequestHandler('elicitation/create', async () => ({ action: 'accept', content: { mode: 'hq' } }));
  await client.connect(ct);
  sessions.push({ close: async () => { await client.close(); await server.close(); } });
  const result = await client.callTool({ name: 'quote', arguments: { model: 'm', input } }) as {
    structuredContent?: Record<string, unknown>; isError?: boolean;
  };
  expect(result.isError).toBeUndefined();
  expect(result.structuredContent).toMatchObject({ quote_id: 'q1' });
  const calls = quoteCalls(fetch);
  expect(calls).toHaveLength(2);
  expect(JSON.parse(String(calls[1][1]?.body))).toMatchObject({ input: { prompt: 'x', mode: 'hq' } });
});

it('legacy era: declining surfaces the declined error', async () => {
  const fetch = mockFetch();
  const server = createMcpServer(new RaywakeClient({ apiKey: 'dummy', baseUrl: 'https://mock.invalid', fetch }));
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  const client = new Client({ name: 'legacy-test', version: '1' }, { capabilities: { elicitation: {} } });
  client.setRequestHandler('elicitation/create', async () => ({ action: 'decline' }));
  await client.connect(ct);
  sessions.push({ close: async () => { await client.close(); await server.close(); } });
  const result = await client.callTool({ name: 'quote', arguments: { model: 'm', input } }) as {
    structuredContent?: Record<string, unknown>; isError?: boolean;
  };
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({ error_code: 'elicit_declined' });
  expect(quoteCalls(fetch)).toHaveLength(1);
});
