import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { createMcpServer, RaywakeClient } from '../src/server.js';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  dependencies: Record<string, string>; devDependencies: Record<string, string>;
};
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8')) as {
  packages: { '': { dependencies: Record<string, string>; devDependencies: Record<string, string> } };
};

it('pins the SDK packages whose private tool-dispatch surface the tasks shim uses', () => {
  expect(manifest.dependencies['@modelcontextprotocol/server']).toBe('2.4.0');
  expect(manifest.devDependencies['@modelcontextprotocol/client']).toBe('2.4.0');
  expect(lock.packages[''].dependencies['@modelcontextprotocol/server']).toBe('2.4.0');
  expect(lock.packages[''].devDependencies['@modelcontextprotocol/client']).toBe('2.4.0');
});

it('finds every SDK internal the tasks shim touches, without starting the server', () => {
  const server = createMcpServer(new RaywakeClient({ apiKey: 'dummy', baseUrl: 'https://mock.invalid', fetch: vi.fn<typeof globalThis.fetch>() }));
  const mcp = server as unknown as {
    validateToolInput: unknown; executeToolHandler: unknown; validateToolOutput: unknown;
    createToolError: unknown; _registeredTools: Record<string, { enabled?: unknown; executor?: unknown }>;
  };
  expect(typeof mcp.validateToolInput).toBe('function');
  expect((mcp.validateToolInput as (...args: never[]) => unknown).length).toBe(3);
  expect(typeof mcp.executeToolHandler).toBe('function');
  expect((mcp.executeToolHandler as (...args: never[]) => unknown).length).toBe(3);
  expect(typeof mcp.validateToolOutput).toBe('function');
  expect((mcp.validateToolOutput as (...args: never[]) => unknown).length).toBe(3);
  expect(typeof mcp.createToolError).toBe('function');
  expect((mcp.createToolError as (...args: never[]) => unknown).length).toBe(1);
  expect(typeof server.server.projectCallToolResult).toBe('function');
  expect(server.server.projectCallToolResult.length).toBe(2);
  expect(mcp._registeredTools).toBeTypeOf('object');
  expect(Array.isArray(mcp._registeredTools)).toBe(false);
  expect(mcp._registeredTools.generate).toBeTypeOf('object');
  expect(mcp._registeredTools.generate.enabled).toBe(true);
  expect(typeof mcp._registeredTools.generate.executor).toBe('function');
});
