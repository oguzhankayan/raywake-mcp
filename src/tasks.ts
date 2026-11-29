import type { McpServer } from '@modelcontextprotocol/server';
import { ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { RaywakeError, type RaywakeClient, type JsonObject } from './client.js';
import { errorResult } from './tool-result.js';

const TASKS_EXTENSION = 'io.modelcontextprotocol/tasks';
const CLIENT_CAPABILITIES_META_KEY = 'io.modelcontextprotocol/clientCapabilities';
const failed = new Set(['failed', 'needs_review', 'submission_unknown', 'needs_reconciliation']);
const CANCEL_MESSAGE = 'Cancellation was acknowledged cooperatively, but the Raywake job could not be stopped; it may still finish and be billed as quoted.';
// Generations usually run for minutes; a slow poll keeps tasks/get traffic low.
const POLL_INTERVAL_MS = 10_000;
const taskIdSchema = z.object({ taskId: z.string().min(1).max(128) });

function iso(value: unknown): string {
  const date = typeof value === 'string' || typeof value === 'number' ? new Date(value) : new Date();
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function statusOf(rawStatus: string): 'working' | 'completed' | 'failed' {
  if (rawStatus === 'succeeded') return 'completed';
  if (failed.has(rawStatus)) return 'failed';
  return 'working';
}

function toolResult(data: JsonObject) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }], structuredContent: data };
}

// Schema v2 DetailedTask: flat task fields; completed carries the original tools/call result, failed a JSON-RPC error object.
function detailedTask(job: JsonObject, cancelAcknowledged: boolean): JsonObject {
  const rawStatus = String(job.status ?? 'queued');
  const status = statusOf(rawStatus);
  const base: JsonObject = {
    taskId: String(job.job_id), status,
    createdAt: iso(job.created_at ?? job.createdAt), lastUpdatedAt: iso(job.updated_at ?? job.updatedAt),
    ttlMs: null, pollIntervalMs: POLL_INTERVAL_MS,
  };
  if (cancelAcknowledged) base.statusMessage = CANCEL_MESSAGE;
  if (status === 'completed') return { ...base, result: toolResult(job) };
  if (status === 'failed') {
    const message = `Raywake job ended as ${rawStatus}.`;
    return { ...base, statusMessage: String(base.statusMessage ?? message), error: { code: -32000, message, data: job } };
  }
  return base;
}

function hasTasksExtension(ctx: unknown): boolean {
  const envelope = (ctx as { mcpReq?: { envelope?: Record<string, unknown> } })?.mcpReq?.envelope;
  const capabilities = envelope?.[CLIENT_CAPABILITIES_META_KEY] as { extensions?: Record<string, unknown> } | undefined;
  return capabilities?.extensions !== undefined && typeof capabilities.extensions === 'object' && TASKS_EXTENSION in capabilities.extensions;
}

function isUnknownTask(error: unknown): boolean {
  return error instanceof RaywakeError && error.details.http_status === 404;
}

export function installTasks(server: McpServer, client: RaywakeClient): void {
  const mcp = server as unknown as {
    validateToolInput: (tool: unknown, args: unknown, name: string) => Promise<Record<string, unknown>>;
    executeToolHandler: (tool: unknown, args: unknown, ctx: unknown) => Promise<unknown>;
    validateToolOutput: (tool: unknown, result: unknown, name: string) => Promise<void>;
    createToolError: (message: string) => unknown;
    _registeredTools: Record<string, unknown>;
  };
  const cancelAcknowledged = new Set<string>();
  server.server.registerCapabilities({ extensions: { [TASKS_EXTENSION]: {} } } as never);
  (server.server as never as { setRequestHandler(method: string, handler: (request: any, ctx: any) => Promise<any>): void }).setRequestHandler('tools/call', async (request, ctx) => {
    const tool = mcp._registeredTools[request.params.name];
    if (!tool) return mcp.createToolError(`Tool ${request.params.name} not found`);
    try {
      const args = await mcp.validateToolInput(tool, request.params.arguments, request.params.name);
      if (request.params.name === 'generate' && hasTasksExtension(ctx)) {
        const typed = args as { model: string; input: JsonObject; quote_id: string; idempotency_key?: string };
        // The paid POST is the durable creation: the job exists on Raywake before the task result is sent.
        const { job, key } = await client.startGeneration(typed.model, typed.input, typed.quote_id, typed.idempotency_key, Date.now() + 45_000, ctx.mcpReq.signal);
        return {
          resultType: 'task', ...detailedTask(job, false),
          content: [{ type: 'text', text: `Raywake generation task ${job.job_id} created. Poll it with tasks/get; the job continues on Raywake even if this connection closes.` }],
          _meta: { raywake: { idempotency_key: key } },
        };
      }
      const result = await mcp.executeToolHandler(tool, args, ctx);
      if ((result as { resultType?: string }).resultType === 'input_required') return result as never;
      await mcp.validateToolOutput(tool, result, request.params.name);
      return server.server.projectCallToolResult(result as never, (tool as { outputSchemaJson?: Record<string, unknown> }).outputSchemaJson) as never;
    } catch (error) {
      if (error instanceof RaywakeError) return errorResult(error) as never;
      return mcp.createToolError(error instanceof Error ? error.message : String(error)) as never;
    }
  });
  (server.server as any).setRequestHandler('tasks/get', { params: taskIdSchema }, async (params: any) => {
    try {
      const job = await client.getJob(params.taskId, 0);
      return detailedTask(job, cancelAcknowledged.has(params.taskId)) as never;
    } catch (error) {
      if (isUnknownTask(error)) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown taskId: ${params.taskId}`);
      throw error;
    }
  });
  (server.server as any).setRequestHandler('tasks/cancel', { params: taskIdSchema }, async (params: any) => {
    try {
      await client.getJob(params.taskId, 0);
    } catch (error) {
      if (isUnknownTask(error)) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown taskId: ${params.taskId}`);
      throw error;
    }
    // Cooperative only: Raywake generations cannot be stopped once submitted. The empty ack is
    // schema v2's CancelTaskResult; the honest message rides on later tasks/get responses.
    cancelAcknowledged.add(params.taskId);
    return {} as never;
  });
}
