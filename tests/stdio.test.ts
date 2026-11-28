import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { Client as LegacyClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport as LegacyStdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { expect, it } from 'vitest';

const executable = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const env = { RAYWAKE_API_KEY: 'dummy-stdio-key', RAYWAKE_API_BASE: 'http://127.0.0.1:1' };

function v2Transport() {
  return new StdioClientTransport({ command: process.execPath, args: [executable], env, stderr: 'pipe' });
}

it('launches the built executable and serves a legacy client over real stdio without network', async () => {
  const transport = v2Transport();
  let stderr = '';
  transport.stderr?.on('data', chunk => { stderr += String(chunk); });
  const client = new Client({ name: 'stdio-test', version: '1.0.0' });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(11);
    expect(tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['generate', 'upload_file', 'list_media']));
    const playbook = await client.callTool({ name: 'get_playbook', arguments: {} });
    expect(playbook.isError).not.toBe(true);
    expect(playbook.structuredContent).toMatchObject({ guide: expect.stringContaining('explicit approval') });
    expect(stderr).not.toContain('dummy-stdio-key');
  } finally {
    await client.close();
    await transport.close();
  }
});

it('serves server/discover and per-request tools to a v2 client over real stdio', async () => {
  const transport = v2Transport();
  let stderr = '';
  transport.stderr?.on('data', chunk => { stderr += String(chunk); });
  const client = new Client({ name: 'stdio-v2-test', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
  try {
    await client.connect(transport);
    const discover = client.getDiscoverResult();
    expect(discover).toMatchObject({ supportedVersions: expect.arrayContaining(['2026-07-28']), capabilities: { tools: {} } });
    expect(discover?.capabilities).toMatchObject({ extensions: { 'io.modelcontextprotocol/tasks': {} } });
    expect(discover?.instructions).toContain('explicit approval');
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(11);
    const playbook = await client.callTool({ name: 'get_playbook', arguments: {} });
    expect(playbook.structuredContent).toMatchObject({ guide: expect.stringContaining('explicit approval') });
    expect(stderr).not.toContain('dummy-stdio-key');
  } finally {
    await client.close();
    await transport.close();
  }
}, 15_000);

it('still lists and calls tools for a legacy v1 SDK client over real stdio', async () => {
  const transport = new LegacyStdioClientTransport({ command: process.execPath, args: [executable], env, stderr: 'pipe' });
  let stderr = '';
  transport.stderr?.on('data', chunk => { stderr += String(chunk); });
  const client = new LegacyClient({ name: 'stdio-v1-test', version: '1.0.0' });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(11);
    const playbook = await client.callTool({ name: 'get_playbook', arguments: {} });
    expect(playbook.isError).not.toBe(true);
    expect(playbook.structuredContent).toMatchObject({ guide: expect.stringContaining('explicit approval') });
    expect(stderr).not.toContain('dummy-stdio-key');
  } finally {
    await client.close();
    await transport.close();
  }
});

it.each(['2025-03-26', '2025-06-18', '2025-11-25'])('answers a raw legacy initialize for protocol %s', async protocolVersion => {
  const child = spawn(process.execPath, [executable], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += String(chunk); });
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  try {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion, capabilities: {}, clientInfo: { name: 'raw-legacy-test', version: '1.0.0' },
    } })}\n`);
    const deadline = Date.now() + 5000;
    while (!stdout.includes('\n') && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    const line = stdout.split('\n')[0];
    expect(line).toBeTruthy();
    const message = JSON.parse(line);
    expect(message).toMatchObject({ id: 1, result: { protocolVersion, serverInfo: { name: 'raywake-mcp' } } });
    expect(stderr).not.toContain('dummy-stdio-key');
  } finally {
    child.stdin.end();
    child.kill('SIGTERM');
    await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 1000))]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
});
