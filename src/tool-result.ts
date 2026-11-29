import { RaywakeError, type JsonObject } from './client.js';

export type ToolErrorResult = {
  content: { type: 'text'; text: string }[]; structuredContent: JsonObject; isError: true;
};

export function errorResult(error: unknown): ToolErrorResult {
  const data = error instanceof RaywakeError ? { error: error.message, ...error.details } : { error: 'Raywake tool failed. Check the inputs and try again.' };
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data, isError: true };
}
