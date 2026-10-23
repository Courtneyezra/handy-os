/**
 * A tool as a provider request carries it: the one definition every lane's `ToolSpec` is rendered to
 * when a request names tools (decision 7, `strict: true`). A strict tool's arguments are grammar-
 * constrained: the schema is a closed object, every property is required, and a property the spec
 * does not require is rendered nullable, so the model says "none" rather than leaving it out.
 *
 * The in-process tool servers (`../tools/servers.ts`) serve the same specs over MCP; this is the
 * provider's view of them, for the turn loop that hands tools to a model (WP3).
 */
import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';
import type { ToolSpec } from '../tools/servers';

export interface ProviderToolDefinition {
  name: string;
  description: string;
  input_schema: {
    type: 'object';
    properties: Record<string, unknown>;
    required: string[];
    additionalProperties: false;
  };
  strict: true;
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** A property schema with `null` allowed, as the GA grammar spells it. */
function nullable(schema: unknown): unknown {
  if (!record(schema)) return { anyOf: [schema, { type: 'null' }] };
  if (Array.isArray(schema.anyOf)) {
    return schema.anyOf.some((v) => record(v) && v.type === 'null')
      ? schema
      : { ...schema, anyOf: [...schema.anyOf, { type: 'null' }] };
  }
  if (typeof schema.type === 'string') {
    return schema.type === 'null' ? schema : { ...schema, type: [schema.type, 'null'] };
  }
  if (Array.isArray(schema.type)) {
    return schema.type.includes('null') ? schema : { ...schema, type: [...schema.type, 'null'] };
  }
  return { anyOf: [schema, { type: 'null' }] };
}

/** Every object in the schema closed, so a strict provider accepts it. */
function closed(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(closed);
  if (!record(schema)) return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) out[key] = closed(value);
  if (out.type === 'object') {
    const properties = record(out.properties) ? out.properties : {};
    out.properties = properties;
    out.additionalProperties = false;
    const required = Array.isArray(out.required) ? (out.required as string[]) : [];
    for (const key of Object.keys(properties)) {
      if (!required.includes(key)) properties[key] = nullable(properties[key]);
    }
    out.required = Object.keys(properties);
  }
  return out;
}

/** The provider's strict definition of one tool. */
export function providerToolDefinition(
  spec: Pick<ToolSpec<unknown>, 'name' | 'description' | 'inputSchema'>,
): ProviderToolDefinition {
  const input = closed(
    jsonSchemaOutputFormat(spec.inputSchema as Parameters<typeof jsonSchemaOutputFormat>[0]).schema,
  ) as ProviderToolDefinition['input_schema'];
  return { name: spec.name, description: spec.description, input_schema: input, strict: true };
}

/**
 * What one request's strict schemas ask of the provider's grammar compiler, counted the way its
 * published limits count them: every strict tool and the output format together. A union is an
 * `anyOf`, a `oneOf` or a type array, so a nullable property is one; depth counts the object and
 * array schemas on the longest path. Budgets: `grammar-budget.test.ts`.
 */
export interface GrammarLoad {
  strictTools: number;
  optional: number;
  unions: number;
  depth: number;
  enumValues: number;
}

export function grammarLoad(
  tools: readonly Pick<ProviderToolDefinition, 'input_schema' | 'strict'>[],
  outputFormat?: unknown,
): GrammarLoad {
  const load: GrammarLoad = { strictTools: 0, optional: 0, unions: 0, depth: 0, enumValues: 0 };
  const walk = (schema: unknown, depth: number): void => {
    if (Array.isArray(schema)) return schema.forEach((s) => walk(s, depth));
    if (!record(schema)) return;
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const nested = types.includes('object') || types.includes('array') ? depth + 1 : depth;
    load.depth = Math.max(load.depth, nested);
    if (Array.isArray(schema.anyOf) || Array.isArray(schema.oneOf) || Array.isArray(schema.type))
      load.unions++;
    if (Array.isArray(schema.enum)) load.enumValues += schema.enum.length;
    if ('const' in schema) load.enumValues++;
    if (record(schema.properties)) {
      const required = Array.isArray(schema.required) ? schema.required : [];
      load.optional += Object.keys(schema.properties).filter((k) => !required.includes(k)).length;
      Object.values(schema.properties).forEach((s) => walk(s, nested));
    }
    for (const key of ['items', 'anyOf', 'oneOf', 'allOf']) walk(schema[key], nested);
    if (record(schema.$defs)) walk(Object.values(schema.$defs), depth);
  };
  for (const tool of tools) {
    if (!tool.strict) continue;
    load.strictTools++;
    walk(tool.input_schema, 0);
  }
  if (outputFormat !== undefined) walk(outputFormat, 0);
  return load;
}

/** Every tool of a server, as the provider takes them. */
export function providerTools(
  specs: readonly Pick<ToolSpec<unknown>, 'name' | 'description' | 'inputSchema'>[],
): ProviderToolDefinition[] {
  return specs.map(providerToolDefinition);
}
