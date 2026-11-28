import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createMcpServer, RaywakeClient } from '../src/server.js';

const sessions: { client: Client; server: ReturnType<typeof createMcpServer> }[] = [];
async function connect() {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const server = createMcpServer(new RaywakeClient({ apiKey: 'dummy', baseUrl: 'https://mock.invalid', fetch }));
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  sessions.push({ client, server });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, fetch };
}
afterEach(async () => { for (const { client, server } of sessions.splice(0)) { await client.close(); await server.close(); } });

describe('MCP protocol', () => {
  it('lists all eleven tools with cost descriptions, schemas and annotations', async () => {
    const { client, fetch } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map(t => t.name).sort()).toEqual(['search_models', 'list_categories', 'get_model', 'quote', 'generate', 'get_job', 'list_jobs', 'get_account', 'get_playbook', 'upload_file', 'list_media'].sort());
    const descriptions = {
      search_models: 'Free. Search Raywake AI models; returns indicative starting prices in USD. Use get_model before quote. Modality filters category/tags locally before pagination.',
      list_categories: 'Free. List the available model categories for search_models.',
      get_model: 'Free. Read a model input schema and indicative starting price in USD. Never invent inputs. For a local file the model should use, call upload_file and put the returned url into the matching media field.',
      quote: 'Free. Get a time-limited USD price for exact model+input without spending balance. Show the price, expiry and any usage-based maximum reservation to the user and obtain approval before generate. If it expires first, quote the same model and input again and show the new USD price before generating.',
      generate: 'PAID: the only tool that spends the user\'s Raywake balance. Call ONLY after the user approves the quoted USD price, with quote_id from quote for exactly the same model+input. Waits up to 45 seconds. Save the returned idempotency_key even on errors; reuse it with the exact request to recover a lost response. Continue existing jobs with free get_job, never a new generation.',
      get_job: 'Free. Read an existing job and its outputs, optionally waiting up to 45 seconds. Does not start or bill a new generation. Review states are terminal; do not resubmit.',
      list_jobs: 'Free. List recent jobs for this account, newest first. Recover an existing job_id and continue with get_job.',
      get_account: 'Free. Read available, reserved and debt wallet balances in USD. To add balance, top up at https://raywake.si/billing.',
      upload_file: expect.stringContaining('Never upload customer files to third-party hosts'),
      list_media: 'Free. List the user\'s uploaded input files, newest first, 20 per page, with url, type, size and how long each is kept. Use it to reuse an earlier upload or a file the user added on the Raywake website, and to get a fresh link for a file uploaded more than 7 days ago. Needs the jobs:read permission.',
      get_playbook: 'Free. Read the short Raywake workflow: search, schema, free quote, user price approval, paid generate, free job polling. Explains USD prices and how to use local files as inputs.',
    } as const;
    for (const tool of tools) {
      expect(tool.description).toEqual(descriptions[tool.name as keyof typeof descriptions]);
      expect(tool.inputSchema.type).toBe('object');
      if (!['quote', 'generate', 'upload_file'].includes(tool.name)) expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
    }
    const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]));
    expect(byName.generate.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true });
    expect(byName.quote.annotations).toMatchObject({ readOnlyHint: false, idempotentHint: false, openWorldHint: true });
    expect(byName.upload_file.annotations).toMatchObject({ readOnlyHint: false, idempotentHint: false, openWorldHint: true });
    expect(byName.get_playbook.annotations).toMatchObject({ openWorldHint: false });
    expect(byName.search_models.inputSchema).toMatchObject({ properties: {
      query: { type: 'string', maxLength: 100 }, category: { type: 'string', maxLength: 100 },
      modality: { type: 'string', enum: ['image', 'video', 'audio'] }, page: { type: 'integer', minimum: 1, maximum: 10000, default: 1 },
    } });
    expect(byName.get_model.inputSchema).toMatchObject({ required: ['model'], properties: { model: { type: 'string', minLength: 1, maxLength: 512 } } });
    expect(byName.quote.inputSchema).toMatchObject({ required: ['model', 'input'], properties: { input: { type: 'object' } } });
    expect(byName.generate.inputSchema).toMatchObject({ required: ['model', 'input', 'quote_id'], properties: {
      quote_id: { type: 'string', minLength: 1, maxLength: 512 },
      idempotency_key: { type: 'string', minLength: 1, maxLength: 200, pattern: '^[\\x21-\\x7e]+$' },
    } });
    expect(byName.get_job.inputSchema).toMatchObject({ required: ['job_id'], properties: { wait_seconds: { type: 'integer', minimum: 0, maximum: 45, default: 0 } } });
    expect(byName.list_jobs.inputSchema).toMatchObject({ properties: { limit: { type: 'integer', minimum: 1, maximum: 500, default: 20 }, offset: { type: 'integer', minimum: 0, default: 0 }, status: { type: 'string', maxLength: 20 } } });
    expect(byName.upload_file.inputSchema).toMatchObject({ required: ['path'], properties: { path: { type: 'string', minLength: 1, maxLength: 4096 } } });
    expect(byName.list_media.inputSchema).toMatchObject({ properties: { page: { type: 'integer', minimum: 1, maximum: 500, default: 1 } } });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('returns the playbook without API access', async () => {
    const { client, fetch } = await connect();
    const result = await client.callTool({ name: 'get_playbook', arguments: {} });
    expect(result.structuredContent).toMatchObject({ guide: expect.stringContaining('explicit approval') });
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([
    ['get_job', { job_id: 'j1', wait_seconds: 46 }], ['get_job', { job_id: 'j1', wait_seconds: -1 }],
    ['generate', { model: 'm', input: {} }], ['generate', { model: 'm', input: {}, quote_id: 'q', idempotency_key: 'bad\nkey' }],
    ['quote', { model: 'm', input: 'not-an-object' }], ['search_models', { page: 0 }],
    ['search_models', { query: 'a'.repeat(101) }], ['list_jobs', { limit: 501 }],
  ])('rejects invalid %s arguments before fetch', async (name, args) => {
    const { client, fetch } = await connect();
    const result = await client.callTool({ name: name as string, arguments: args });
    expect(result.isError).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('returns structured API errors with isError for clients', async () => {
    const { client, fetch } = await connect();
    fetch.mockResolvedValue(new Response('{}', { status: 402 }));
    const result = await client.callTool({ name: 'get_account', arguments: {} });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ error: expect.stringContaining('https://raywake.si/billing'), http_status: 402 });
  });
});
