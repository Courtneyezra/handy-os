/**
 * How a lane or the ask agent reaches its tools: an MCP client per server it may connect to, each
 * linked in-process to that server (no port, no new process), and one record of every call made.
 *
 * `ToolConnection.open` refuses a server outside answer 178's rule for the connector, and `call` refuses
 * a tool none of the connected servers carries, naming the server that does, so a lane can never
 * reach another lane's tool. Every call, answered or refused, is recorded with the server that
 * answered it, which is how a run shows which servers its tools came through.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  buildServer,
  isWriteName,
  serversFor,
  WRITE_REFUSAL,
  SERVER_NAMES,
  type Connector,
  type Refusal,
  type ServerName,
  type ToolSpec,
} from './servers';
import { QUOTING_TOOLS, type QuotingContext } from './quoting-server';
import { SCOPING_TOOLS, type ScopingContext } from './scoping-server';
import { SHARED_TOOLS, type SharedReadContext } from './shared-server';
import { toolExecutionAttributes } from '@handy-os/telemetry';
import { span, type ToolCallRecord } from '@handy-os/desk';

export type { ToolCallRecord };

/** A lane whose server carries no tool yet: it lists nothing and needs no context. */
type NoContext = Record<string, never>;
const NO_TOOLS: readonly ToolSpec<NoContext>[] = [];

/** Each server's tools. Diary and Service carry none until those lanes are built. */
export const SERVER_TOOLS = {
  scoping: SCOPING_TOOLS,
  quoting: QUOTING_TOOLS,
  diary: NO_TOOLS,
  service: NO_TOOLS,
  shared: SHARED_TOOLS,
} as const;

/** Each server's context: what its tools may read. A lane with no tools yet needs none. */
export interface ServerContexts {
  scoping: ScopingContext;
  quoting: QuotingContext;
  diary: NoContext;
  service: NoContext;
  shared: SharedReadContext;
}

export const TOOL_CATALOGUE: Readonly<Record<ServerName, readonly string[]>> = Object.fromEntries(
  SERVER_NAMES.map((s) => [s, SERVER_TOOLS[s].map((t) => t.name)]),
) as unknown as Record<ServerName, readonly string[]>;

/** Builds one server over its context. */
export function serverFor<S extends ServerName>(name: S, ctx: ServerContexts[S]): Server {
  return buildServer(name, SERVER_TOOLS[name] as readonly ToolSpec<ServerContexts[S]>[], ctx, TOOL_CATALOGUE);
}

/**
 * How long one tool call may take. The SDK's default is 60 s, which describe_media outruns: a large
 * video is uploaded, polled and described by Gemini, each step with its own 60 s limit and one retry.
 */
export const TOOL_CALL_TIMEOUT_MS = 10 * 60_000;

export interface ListedTool {
  server: ServerName;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export class ToolConnection {
  readonly calls: ToolCallRecord[] = [];

  private constructor(
    readonly connector: Connector,
    private readonly clients: Map<ServerName, Client>,
  ) {}

  /** The servers this connection reaches, in answer 178's order. */
  get servers(): ServerName[] {
    return Array.from(this.clients.keys());
  }

  /**
   * Connects `connector` to the servers given. Throws for a server the connector may not reach;
   * the servers it may reach and was not given are connected with no context only if they carry no tools.
   */
  static async open(connector: Connector, contexts: Partial<ServerContexts>): Promise<ToolConnection> {
    const allowed = serversFor(connector);
    for (const name of Object.keys(contexts) as ServerName[]) {
      if (!allowed.includes(name))
        throw new Error(
          `${connector} may not connect to the ${name} server; it connects only to ${allowed.join(' and ')}`,
        );
    }
    const clients = new Map<ServerName, Client>();
    for (const name of allowed) {
      if (!(name in contexts) && SERVER_TOOLS[name].length)
        throw new Error(`${connector}: the ${name} server needs its context`);
      const server = serverFor(name, (contexts as ServerContexts)[name]);
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: `desk-${connector}`, version: '1.0.0' });
      await server.connect(serverSide);
      await client.connect(clientSide);
      clients.set(name, client);
    }
    return new ToolConnection(connector, clients);
  }

  /** Every tool the connected servers list, as each server lists it. */
  async tools(): Promise<ListedTool[]> {
    const out: ListedTool[] = [];
    for (const [server, client] of Array.from(this.clients)) {
      const { tools } = await client.listTools();
      for (const t of tools)
        out.push({
          server,
          name: t.name,
          description: t.description ?? '',
          inputSchema: t.inputSchema as Record<string, unknown>,
        });
    }
    return out;
  }

  /** Calls a tool through the connected server that carries it; refused when none does, or when the server refuses it. */
  async call<T extends object = Record<string, unknown>>(
    tool: string,
    args: Record<string, unknown> = {},
  ): Promise<T | Refusal> {
    return (await this.callRecorded<T>(tool, args)).out;
  }

  /** As `call`, with the record of this one call beside its answer. */
  callRecorded<T extends object = Record<string, unknown>>(
    tool: string,
    args: Record<string, unknown> = {},
  ): Promise<{ out: T | Refusal; record: ToolCallRecord }> {
    // One tool call, as a span of the desk's trace (@handy-os/telemetry), with the tool's own attributes.
    return span(
      'tool',
      tool,
      async (s) => {
        const res = await this.callOnce<T>(tool, args);
        s.set({
          output: res.out,
          metadata: { server: res.record.server, connector: this.connector, outcome: res.record.outcome },
          error:
            res.record.outcome === 'refused' ? `refused: ${res.record.reason ?? 'no reason given'}` : null,
        });
        return res;
      },
      { input: args, metadata: toolExecutionAttributes({ name: tool }) },
    );
  }

  private async callOnce<T extends object = Record<string, unknown>>(
    tool: string,
    args: Record<string, unknown> = {},
  ): Promise<{ out: T | Refusal; record: ToolCallRecord }> {
    const server = this.servers.find((s) => TOOL_CATALOGUE[s].includes(tool)) ?? null;
    if (!server) {
      const owner = SERVER_NAMES.find((s) => TOOL_CATALOGUE[s].includes(tool));
      const reason = isWriteName(tool)
        ? `${tool}: ${WRITE_REFUSAL}`
        : owner
          ? `${tool} is on the ${owner} server; the ${this.connector} connection reaches only the ${this.servers.join(' and ')} servers`
          : `no tool named ${tool} on the ${this.servers.join(' or ')} servers`;
      return this.refuse(null, tool, reason);
    }
    let res: Awaited<ReturnType<Client['callTool']>>;
    try {
      res = await this.clients
        .get(server)!
        .callTool({ name: tool, arguments: args }, undefined, { timeout: TOOL_CALL_TIMEOUT_MS });
    } catch (err) {
      return this.refuse(
        server,
        tool,
        `${tool} failed on the ${server} server: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const body = (res.structuredContent ?? parseText(res.content)) as T | Refusal;
    if (res.isError) return this.refuse(server, tool, (body as Refusal).reason ?? 'refused');
    const record: ToolCallRecord = { server, tool, outcome: 'answered' };
    this.calls.push(record);
    return { out: body, record };
  }

  private refuse(
    server: ServerName | null,
    tool: string,
    reason: string,
  ): { out: Refusal; record: ToolCallRecord } {
    const record: ToolCallRecord = { server, tool, outcome: 'refused', reason };
    this.calls.push(record);
    return { out: { status: 'refused', reason }, record };
  }

  async close(): Promise<void> {
    await Promise.all(Array.from(this.clients.values()).map((c) => c.close().catch(() => undefined)));
  }
}

function parseText(content: unknown): unknown {
  const first = Array.isArray(content) ? content.find((c: { type?: string }) => c?.type === 'text') : null;
  try {
    return first ? JSON.parse(first.text) : {};
  } catch {
    return {};
  }
}

export function isRefusal(v: unknown): v is Refusal {
  return (
    !!v &&
    typeof v === 'object' &&
    (v as Refusal).status === 'refused' &&
    typeof (v as Refusal).reason === 'string'
  );
}

/** One line of a run's evidence: each tool it called, through which server, refusals marked. */
export function toolCallsLine(calls: readonly ToolCallRecord[]): string {
  const seen = new Map<string, number>();
  for (const c of calls) {
    const key = `${c.server ?? 'none'}.${c.tool}${c.outcome === 'refused' ? ' refused' : ''}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return Array.from(seen, ([k, n]) => (n > 1 ? `${k} x${n}` : k)).join(', ');
}
