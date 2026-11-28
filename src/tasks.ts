import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { RaywakeClient, JsonObject } from './client.js';

const terminal = new Set(['succeeded', 'failed', 'needs_review', 'submission_unknown', 'needs_reconciliation']);
const failed = new Set(['failed', 'needs_review', 'submission_unknown', 'needs_reconciliation']);
const taskIdSchema = z.object({ taskId: z.string().min(1) });

type TaskStatus = 'working' | 'completed' | 'failed' | 'cancelled';
type Task = {
  taskId: string; status: TaskStatus; ttl: null; createdAt: string; lastUpdatedAt: string; pollInterval: number; statusMessage?: string;
};

function iso(value: unknown): string {
  const date = typeof value === 'string' || typeof value === 'number' ? new Date(value) : new Date();
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function taskFor(job: JsonObject, message?: string, cancelled = false): Task {
  const rawStatus = String(job.status ?? 'queued');
  const status: TaskStatus = cancelled ? 'cancelled' : rawStatus === 'succeeded' ? 'completed' : failed.has(rawStatus) ? 'failed' : 'working';
  return {
    taskId: String(job.job_id), status, ttl: null,
    createdAt: iso(job.created_at ?? job.createdAt), lastUpdatedAt: iso(job.updated_at ?? job.updatedAt),
    pollInterval: 1000,
    ...(message || status === 'failed' ? { statusMessage: message ?? `Raywake job ended as ${rawStatus}.` } : {}),
  };
}

function toolResult(data: JsonObject) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }], structuredContent: data };
}

export function installTasks(server: McpServer, client: RaywakeClient): void {
  const mcp = server as unknown as {
    validateToolInput: (tool: unknown, args: unknown, name: string) => Promise<Record<string, unknown>>;
    executeToolHandler: (tool: unknown, args: unknown, ctx: unknown) => Promise<unknown>;
    validateToolOutput: (tool: unknown, result: unknown, name: string) => Promise<void>;
    createToolError: (message: string) => unknown;
    _registeredTools: Record<string, unknown>;
  };
  const cancelled = new Set<string>();
  server.server.registerCapabilities({ tasks: { cancel: {}, requests: { tools: { call: {} } } } });
  (server.server as never as { setRequestHandler(method: string, handler: (request: any, ctx: any) => Promise<any>): void }).setRequestHandler('tools/call', async (request, ctx) => {
    const tool = mcp._registeredTools[request.params.name];
    if (!tool) return mcp.createToolError(`Tool ${request.params.name} not found`);
    try {
      const args = await mcp.validateToolInput(tool, request.params.arguments, request.params.name);
      if (request.params.name === 'generate' && request.params.task) {
        const typed = args as { model: string; input: JsonObject; quote_id: string; idempotency_key?: string };
        const { job, key } = await client.startGeneration(typed.model, typed.input, typed.quote_id, typed.idempotency_key, Date.now() + 45_000, ctx.mcpReq.signal);
        return { task: taskFor(job), content: [{ type: 'text', text: `Raywake generation task ${job.job_id} created.` }], _meta: { 'io.modelcontextprotocol/related-task': { taskId: String(job.job_id) }, raywake: { idempotency_key: key } } };
      }
      const result = await mcp.executeToolHandler(tool, args, ctx);
      await mcp.validateToolOutput(tool, result, request.params.name);
      if ((result as { resultType?: string }).resultType === 'input_required') return result as never;
      return server.server.projectCallToolResult(result as never, (tool as { outputSchemaJson?: Record<string, unknown> }).outputSchemaJson) as never;
    } catch (error) {
      return mcp.createToolError(error instanceof Error ? error.message : String(error)) as never;
    }
  });
  (server.server as any).setRequestHandler('tasks/get', { params: taskIdSchema }, async (params: any) => {
    const job = await client.getJob(params.taskId, 0);
    return taskFor(job, cancelled.has(params.taskId) ? 'Cancellation was acknowledged cooperatively, but the Raywake job could not be stopped; it may still finish and be billed as quoted.' : undefined, cancelled.has(params.taskId)) as never;
  });
  (server.server as any).setRequestHandler('tasks/result', { params: taskIdSchema }, async (params: any) => {
    const job = await client.getJob(params.taskId, 0);
    return toolResult(job) as never;
  });
  (server.server as any).setRequestHandler('tasks/cancel', { params: taskIdSchema }, async (params: any) => {
    cancelled.add(params.taskId);
    let job: JsonObject = { job_id: params.taskId, status: 'cancelled' };
    try { job = await client.getJob(params.taskId, 0); } catch { /* acknowledgement does not depend on polling succeeding */ }
    return taskFor(job, 'Cancellation was acknowledged cooperatively, but the Raywake job could not be stopped; it may still finish and be billed as quoted.', true) as never;
  });
}

