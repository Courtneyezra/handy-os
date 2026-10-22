import { rethrowObsoleteWork } from '../../currentness';
/**
 * The lead agent's tools as the turn loop mounts and runs them: the strict provider definitions of
 * the tools a state mounts, and one call run through its schema, its precondition and its guard.
 */
import { LEAD_TOOLS, type LeadTool } from '@handy-os/contracts';
import { z } from 'zod';
import { providerToolDefinition, type ProviderToolDefinition } from '../../models/provider-tools';
import type { ToolInputSchema } from '../servers';
import { LEAD_TOOL_DEFS } from './tools';
import { briefFieldKeys, briefProviderSchema } from './brief-schema';
export { briefInputSchema } from './brief-schema';
import type { LeadToolContext, ToolRun } from './types';

export * from './business-facts';
export * from './questions';
export * from './tools';
export * from './types';

export const isLeadTool = (name: string): name is LeadTool =>
  (LEAD_TOOLS as readonly string[]).includes(name);

/** The provider's strict definitions of the tools mounted in a state, in the vocabulary's order. */
export function leadToolDefinitions(
  mounted: readonly LeadTool[],
  category: string | null = null,
  reopened: readonly string[] = [],
): ProviderToolDefinition[] {
  return LEAD_TOOLS.filter((name) => mounted.includes(name)).map((name) => {
    const def = LEAD_TOOL_DEFS[name];
    const inputSchema = {
      ...(z.toJSONSchema(
        name === 'update_brief' ? briefProviderSchema(category, reopened) : def.input,
      ) as Record<string, unknown>),
    };
    delete inputSchema.$schema;
    return providerToolDefinition({
      name,
      description: def.description,
      inputSchema: inputSchema as unknown as ToolInputSchema,
    });
  });
}

/** One tool call, as the loop records it: what was asked, whether it ran, what the model was told. */
export interface LeadToolCall {
  name: string;
  args: Record<string, unknown>;
  /** The preconditions the runtime had established when the call was made. */
  preconditions: string[];
  /** The guard's reason, when the call was refused and had no effect. */
  refused?: string;
  result: unknown;
}

/** Run one call: unknown or unmounted tools, bad arguments and an unmet precondition are refused before the guard. */
export async function runLeadTool(
  name: string,
  input: Record<string, unknown>,
  mounted: readonly LeadTool[],
  ctx: LeadToolContext,
): Promise<LeadToolCall> {
  const preconditions = ctx.leadCase.identity.proven ? ['contact_identity'] : [];
  const refused = (reason: string): LeadToolCall => ({
    name,
    args: input,
    preconditions,
    refused: reason,
    result: null,
  });
  if (!isLeadTool(name)) return refused(`${name} is not one of the lead agent's tools`);
  if (!mounted.includes(name)) return refused(`${name} is not available in the ${ctx.leadCase.state} state`);
  const def = LEAD_TOOL_DEFS[name] as unknown as {
    input: z.ZodType<unknown>;
    precondition?: 'contact_identity';
    run: (args: unknown, ctx: LeadToolContext) => Promise<ToolRun> | ToolRun;
  };
  const dropped: string[] = [];
  let prepared = input;
  if (name === 'update_brief') {
    const allowed = briefFieldKeys(
      (input.category as string | null | undefined) ?? ctx.leadCase.brief.category,
      ctx.leadCase.brief.reopened?.fields.map((f) => f.key),
    );
    const keep = (key: string) => {
      if (allowed.has(key)) return true;
      dropped.push(key);
      return false;
    };
    const fields = Array.isArray(input.fields)
      ? input.fields.filter((f) => f && typeof f === 'object' && keep(String(f.key)))
      : input.fields && typeof input.fields === 'object'
        ? Object.fromEntries(Object.entries(input.fields).filter(([key]) => keep(key)))
        : input.fields;
    prepared = { ...input, fields };
  }
  const parsed = def.input.safeParse(prepared);
  if (!parsed.success)
    return refused(`the arguments do not fit ${name}: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
  if (def.precondition && !preconditions.includes(def.precondition))
    return refused(
      "the contact's identity is not proven on this channel: nothing on the case is read back until they write from the case's own number",
    );
  let run: ToolRun;
  try {
    run = await def.run(parsed.data, ctx);
  } catch (error) {
    rethrowObsoleteWork(error);
    run = {
      ok: false,
      refused: `the tool failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (run.ok && name === 'update_brief' && dropped.length) {
    const result = run.result as { dropped: string[]; dropped_count: number };
    result.dropped.push(...dropped);
    result.dropped_count = result.dropped.length;
  }
  return run.ok
    ? { name, args: input, preconditions, result: run.result }
    : { name, args: input, preconditions, refused: run.refused, result: null };
}
