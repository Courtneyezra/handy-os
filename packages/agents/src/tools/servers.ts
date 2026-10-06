/**
 * Contract 6 - the tool servers. The specialists' and the ask agent's tools are served through MCP
 * servers (answer 151), grouped as answer 178 rules: one server per lane (Scoping, Quoting, Diary,
 * Service) plus one shared read server that the desk and the ask agent both use. Each lane connects
 * only to its own server and the shared one; the ask agent connects only to the shared one. Every
 * server runs inside the existing app: in-process for the desk and the ask agent (connection.ts),
 * and mounted as an endpoint for anything that speaks MCP over HTTP (http.ts). No new process.
 *
 * The two rules of `§mcp`, held here for every server:
 *   Narrow and purpose-built: a tool is a named spec answering one question; there is no generic
 *   query tool, and a name a server does not carry is refused.
 *   Read-only: every spec declares `readOnly: true` or the server will not build; a tool reads a
 *   frozen copy of what it is given, so a write attempt throws and is refused; and a call naming a
 *   write is refused outright. A change is a proposal a person confirms (answer 110), never a tool.
 *
 * Which tool each lane's server carries is the lane's own item; a server with none still exists,
 * lists nothing and refuses every call.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';

export const LANES = ['scoping', 'quoting', 'diary', 'service'] as const;
export type Lane = (typeof LANES)[number];
export const SERVER_NAMES = [...LANES, 'shared'] as const;
export type ServerName = (typeof SERVER_NAMES)[number];
/** Who connects: a lane, or the ask agent. */
export type Connector = Lane | 'ask';
export const CONNECTORS: readonly Connector[] = [...LANES, 'ask'];

/** Answer 178: a lane connects to its own server and the shared one; the ask agent to the shared one. */
export function serversFor(connector: Connector): ServerName[] {
  return connector === 'ask' ? ['shared'] : [connector, 'shared'];
}

export function isServerName(v: unknown): v is ServerName {
  return typeof v === 'string' && (SERVER_NAMES as readonly string[]).includes(v);
}

export function isConnector(v: unknown): v is Connector {
  return typeof v === 'string' && (CONNECTORS as readonly string[]).includes(v);
}

export interface ToolInputSchema {
  type: 'object';
  properties?: Record<string, unknown>;
  required?: string[];
}

/** One narrow tool. `run` receives the server's context frozen, and returns facts with their source. */
export interface ToolSpec<C> {
  name: string;
  description: string;
  inputSchema: ToolInputSchema;
  readOnly: true;
  run: (input: Record<string, unknown>, ctx: C) => Promise<object> | object;
}

/** What a refused call returns, on every server and through every connection. */
export interface Refusal {
  status: 'refused';
  reason: string;
}

export const WRITE_REFUSAL =
  'no tool on these servers writes; a change is a proposal a person confirms (answer 110)';
/** A tool name that asks for a change rather than a fact. */
const RE_WRITE_NAME =
  /^(?:draft|propose|record|write|update|set|send|create|delete|remove|reissue|change|release|close|book|cancel|put|insert|edit|save)(?:_|$)/i;

export function isWriteName(name: string): boolean {
  return RE_WRITE_NAME.test(name);
}

/** The refusal for a tool name a server does not carry, naming why. */
export function refusalFor(
  name: string,
  server: ServerName,
  catalogue: Readonly<Record<ServerName, readonly string[]>>,
): string {
  if (isWriteName(name)) return `${name}: ${WRITE_REFUSAL}`;
  const owner = SERVER_NAMES.find((s) => s !== server && catalogue[s].includes(name));
  if (owner)
    return `${name} is on the ${owner} server, not the ${server} server; each lane connects only to its own server and the shared one`;
  return `no tool named ${name} on the ${server} server`;
}

/** A frozen deep copy: a tool reading it cannot change what it was given. Plain data only: a function in it throws a DataCloneError. */
export function frozenCopy<T>(value: T): T {
  return deepFreeze(structuredClone(value));
}

export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
  }
  return value;
}

/** A write to a frozen object throws a TypeError of one of these shapes. */
const RE_FROZEN_WRITE =
  /read[- ]only|frozen|not extensible|Cannot assign|Cannot add property|Cannot delete|Cannot define property/i;

function resultOf(body: object, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(body) }],
    structuredContent: body as Record<string, unknown>,
    ...(isError ? { isError: true } : {}),
  };
}

function refused(reason: string): CallToolResult {
  return resultOf({ status: 'refused', reason } satisfies Refusal, true);
}

/** Builds one server over its specs and its context. Throws on a spec that does not declare itself read-only, or a name used twice. */
export function buildServer<C>(
  name: ServerName,
  specs: readonly ToolSpec<C>[],
  ctx: C,
  catalogue: Readonly<Record<ServerName, readonly string[]>>,
): Server {
  const byName = new Map<string, ToolSpec<C>>();
  for (const spec of specs) {
    if (spec.readOnly !== true)
      throw new Error(`${name} server: tool ${spec.name} does not declare readOnly; no tool writes`);
    if (byName.has(spec.name)) throw new Error(`${name} server: tool ${spec.name} is listed twice`);
    byName.set(spec.name, spec);
  }
  const server = new Server({ name: `desk-${name}`, version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: specs.map((s) => ({
      name: s.name,
      description: s.description,
      inputSchema: s.inputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const spec = byName.get(req.params.name);
    if (!spec) return refused(refusalFor(req.params.name, name, catalogue));
    try {
      return resultOf(await spec.run(frozenCopy(req.params.arguments ?? {}), ctx));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof TypeError && RE_FROZEN_WRITE.test(message))
        return refused(`${spec.name} tried to write: ${WRITE_REFUSAL}`);
      return refused(`${spec.name} failed: ${message}`);
    }
  });
  return server;
}
