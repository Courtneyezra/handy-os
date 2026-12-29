/**
 * Tool and answer schemas as a provider's strict grammar takes them, rendered here from zod's own
 * JSON Schema export so no provider's SDK is needed to describe a request. The rewrite follows the
 * strict-output rules Anthropic documents (closed objects, a short list of string formats, `minItems`
 * of 0 or 1; every other keyword moves into the description); gateways forward the same schema to
 * every company's model, and the strict subset is the one all of them accept. The request bodies
 * built from it are pinned byte for byte in `schema-render.test.ts`.
 */
import { z, type ZodType } from 'zod';

const STRING_FORMATS = new Set([
  'date-time',
  'time',
  'date',
  'duration',
  'email',
  'hostname',
  'uri',
  'ipv4',
  'ipv6',
  'uuid',
]);

type Json = Record<string, unknown>;

/** Removes `key` from `from` and returns what it held, so what is left over can be told to the model in words. */
function pop(from: Json, key: string): unknown {
  const value = from[key];
  delete from[key];
  return value;
}

function strict(input: Json): Json {
  const out: Json = {};
  const defs = pop(input, '$defs') as Record<string, Json> | undefined;
  if (defs !== undefined) {
    out.$defs = Object.fromEntries(Object.entries(defs).map(([name, def]) => [name, strict(def)]));
  }
  const ref = pop(input, '$ref');
  if (ref !== undefined) {
    out.$ref = ref;
    return out;
  }
  const type = pop(input, 'type');
  const anyOf = pop(input, 'anyOf');
  const oneOf = pop(input, 'oneOf');
  const allOf = pop(input, 'allOf');
  if (Array.isArray(anyOf)) out.anyOf = anyOf.map((v) => strict(v as Json));
  else if (Array.isArray(oneOf)) out.anyOf = oneOf.map((v) => strict(v as Json));
  else if (Array.isArray(allOf)) out.allOf = allOf.map((v) => strict(v as Json));
  else {
    if (type === undefined)
      throw new Error('JSON schema must have a type defined if anyOf/oneOf/allOf are not used');
    out.type = type;
  }
  const description = pop(input, 'description');
  if (description !== undefined) out.description = description;
  const title = pop(input, 'title');
  if (title !== undefined) out.title = title;
  if (type === 'object') {
    const properties = (pop(input, 'properties') as Record<string, Json> | undefined) ?? {};
    out.properties = Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, strict(v)]));
    pop(input, 'additionalProperties');
    out.additionalProperties = false;
    const required = pop(input, 'required');
    if (required !== undefined) out.required = required;
  } else if (type === 'string') {
    const format = pop(input, 'format');
    if (typeof format === 'string' && STRING_FORMATS.has(format)) out.format = format;
    else if (format !== undefined) input.format = format;
  } else if (type === 'array') {
    const items = pop(input, 'items');
    if (items !== undefined) out.items = strict(items as Json);
    const minItems = pop(input, 'minItems');
    if (minItems === 0 || minItems === 1) out.minItems = minItems;
    else if (minItems !== undefined) input.minItems = minItems;
  }
  if (Object.keys(input).length > 0) {
    const rest = Object.entries(input)
      .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
      .join(', ');
    out.description = `${out.description ? `${String(out.description)}\n\n` : ''}{${rest}}`;
  }
  return out;
}

const clone = (value: Json): Json => JSON.parse(JSON.stringify(value)) as Json;

/** The strict schema of a zod type, as a provider's structured output takes it. */
export function strictSchemaOfZod(schema: unknown): Json {
  return strict(clone(z.toJSONSchema(schema as ZodType, { reused: 'ref' }) as Json));
}

/** The strict schema of a tool's JSON Schema input. */
export function strictSchemaOfJson(schema: { type?: unknown }): Json {
  if (schema.type !== 'object')
    throw new Error(`JSON schema must be an object, but got ${String(schema.type)}`);
  return strict(clone(schema as Json));
}
