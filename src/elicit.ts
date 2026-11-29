import { inputRequired, inputResponse, type McpServer } from '@modelcontextprotocol/server';
import { RaywakeError, type RaywakeClient, type JsonObject } from './client.js';

const ELICIT_KEY = 'raywake-inputs';
const CLIENT_CAPABILITIES_META_KEY = 'io.modelcontextprotocol/clientCapabilities';

type ToolResult = {
  content: { type: 'text'; text: string }[]; structuredContent: JsonObject; isError?: boolean;
} | ReturnType<typeof inputRequired>;

function supportsForm(elicitation: unknown): boolean {
  if (!elicitation || typeof elicitation !== 'object' || Array.isArray(elicitation)) return false;
  if ('form' in elicitation) return true;
  // An empty elicitation object means form mode only, on every era.
  return Object.keys(elicitation).length === 0;
}

function formElicitationSupported(server: McpServer, ctx: unknown): boolean {
  const envelope = (ctx as { mcpReq?: { envelope?: Record<string, unknown> } }).mcpReq?.envelope;
  if (envelope) {
    const capabilities = envelope[CLIENT_CAPABILITIES_META_KEY] as { elicitation?: unknown } | undefined;
    return supportsForm(capabilities?.elicitation);
  }
  return supportsForm((server.server.getClientCapabilities() as { elicitation?: unknown } | undefined)?.elicitation);
}

function inputSchemaOf(model: JsonObject): JsonObject | undefined {
  const openapi = model.openapi as JsonObject | undefined;
  const schemas = (openapi?.components as JsonObject | undefined)?.schemas as JsonObject | undefined;
  const input = schemas?.Input;
  return input && typeof input === 'object' && !Array.isArray(input) ? input as JsonObject : undefined;
}

type Field = { name: string; property: JsonObject };

// The quote-invalid fields a form can ask for: required inputs that are absent,
// or enum inputs whose value is not in the schema's enum. Objects and arrays
// without enums cannot ride a form schema, so they make the whole recovery bail out.
function deficientFields(schema: JsonObject, input: JsonObject): Field[] | undefined {
  const properties = schema.properties as JsonObject | undefined;
  if (!properties || typeof properties !== 'object') return undefined;
  const required = Array.isArray(schema.required) ? schema.required.map(String) : [];
  const fields: Field[] = [];
  for (const name of required) {
    if (input[name] !== undefined || !(properties[name] as JsonObject | undefined)) continue;
    fields.push({ name, property: properties[name] as JsonObject });
  }
  for (const [name, property] of Object.entries(properties)) {
    if (input[name] === undefined) continue;
    const prop = property as JsonObject;
    if (Array.isArray(prop.enum) && !prop.enum.includes(input[name])) {
      fields.push({ name, property: prop });
    }
  }
  if (fields.length === 0) return undefined;
  const primitive = new Set(['string', 'number', 'integer', 'boolean']);
  for (const field of fields) {
    const type = field.property.type;
    if (!Array.isArray(field.property.enum) && (typeof type !== 'string' || !primitive.has(type))) return undefined;
  }
  return fields;
}

function formSchema(fields: Field[]): JsonObject {
  const properties: JsonObject = {};
  for (const field of fields) {
    const source = field.property;
    const target: JsonObject = {};
    if (Array.isArray(source.enum)) {
      target.type = 'string';
      const values = source.enum.filter(value => typeof value === 'string');
      if (values.length > 0) target.enum = values;
    } else target.type = source.type;
    for (const key of ['title', 'description', 'default', 'minimum', 'maximum', 'minLength', 'maxLength', 'format'] as const) {
      if (source[key] !== undefined) target[key] = source[key];
    }
    properties[field.name] = target;
  }
  return { type: 'object', properties, required: fields.map(field => field.name) };
}

function validValue(field: Field, value: unknown): boolean {
  if (Array.isArray(field.property.enum)) return field.property.enum.includes(value);
  switch (field.property.type) {
    case 'number': case 'integer': return typeof value === 'number' && Number.isFinite(value);
    case 'boolean': return typeof value === 'boolean';
    default: return typeof value === 'string';
  }
}

function invalidInput(error: unknown): error is RaywakeError {
  return error instanceof RaywakeError && (error.details.http_status === 400 || error.details.http_status === 422);
}

function errorResult(data: JsonObject): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data, isError: true };
}

function failure(error: unknown): JsonObject {
  return error instanceof RaywakeError ? { error: error.message, ...error.details } : { error: 'Raywake tool failed. Check the inputs and try again.' };
}

// Decision 2: elicitation exists only to repair a missing/invalid model input on quote.
// Never secrets, never payment data, never the price approval itself.
export async function quoteWithInputRecovery(server: McpServer, client: RaywakeClient, args: { model: string; input: JsonObject }, ctx: unknown): Promise<ToolResult> {
  const responses = (ctx as { mcpReq?: { inputResponses?: Record<string, unknown> } }).mcpReq?.inputResponses;
  const answer = inputResponse(responses, ELICIT_KEY);
  if (answer.kind !== 'missing') {
    if (answer.kind !== 'elicit' || answer.action !== 'accept' || !answer.content) {
      return errorResult({ error: 'Input collection was declined or cancelled. Read get_model for the exact input schema, adjust the input, and call quote again.', error_code: 'elicit_declined' });
    }
    try {
      const model = await client.getModel(args.model);
      const schema = inputSchemaOf(model);
      const fields = schema ? deficientFields(schema, args.input) : undefined;
      if (!fields) return errorResult({ error: 'The collected input could not be applied. Read get_model for the exact input schema and call quote again.', error_code: 'elicit_mismatch' });
      const merged = { ...args.input };
      for (const field of fields) {
        const value = answer.content[field.name];
        if (value !== undefined && validValue(field, value)) merged[field.name] = value;
      }
      const data = await client.quote(args.model, merged);
      const quoted = { ...data, input: merged,
        instruction: `${data.instruction} This quote was priced for the exact input returned here as "input"; call generate with exactly this input and this quote_id.` };
      return { content: [{ type: 'text', text: JSON.stringify(quoted, null, 2) }], structuredContent: quoted };
    } catch (error) {
      return errorResult(failure(error));
    }
  }
  try {
    const data = await client.quote(args.model, args.input);
    return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data };
  } catch (error) {
    if (!invalidInput(error) || !formElicitationSupported(server, ctx)) return errorResult(failure(error));
    let model: JsonObject;
    try { model = await client.getModel(args.model); } catch { return errorResult(failure(error)); }
    const schema = inputSchemaOf(model);
    const fields = schema ? deficientFields(schema, args.input) : undefined;
    if (!fields) return errorResult(failure(error));
    const names = fields.map(field => field.name).join(', ');
    return inputRequired({ inputRequests: { [ELICIT_KEY]: inputRequired.elicit({
      message: `Raywake could not quote ${args.model}: the input is missing or has invalid values for: ${names}. Provide values for these model input fields so the quote can be retried.`,
      requestedSchema: formSchema(fields) as never,
    }) } });
  }
}
