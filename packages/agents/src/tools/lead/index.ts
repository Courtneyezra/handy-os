import { rethrowObsoleteWork } from '../../currentness';
/**
 * The lead agent's tools as the turn loop mounts and runs them: the strict provider definitions of
 * the tools a state mounts, and one call run through its schema, its precondition and its guard.
 */
import { LEAD_TOOLS, type LeadTool } from '@handy-os/contracts';
import { note, span, toolExecutionAttributes } from '@handy-os/telemetry';
import { z } from 'zod';
import { providerToolDefinition, type ProviderToolDefinition } from '../../models/provider-tools';
import type { ToolInputSchema } from '../servers';
import { LEAD_TOOL_DEFS } from './tools';
import { briefProviderSchema } from './brief-schema';
export { briefInputSchema } from './brief-schema';
import type { LeadToolContext, ToolRun } from './types';

export * from './business-facts';
export * from './commitments';
export * from './questions';
export * from './quote-page';
export * from './own-to-answer';
export * from './tools';
export * from './repeats';
export * from './types';

export const isLeadTool = (name: string): name is LeadTool =>
  (LEAD_TOOLS as readonly string[]).includes(name);

/** What update_brief adds while an offer is live: when to cite a message as naming it. */
const OFFER_MENTION_WORDS =
  'offer_mention_message: the number of a customer message that says they came for, saw or want the current offer in their own words, otherwise 0; never for a message that only asks what offers there are.';

/** The provider's strict definitions of the tools mounted in a state, in the vocabulary's order. */
export function leadToolDefinitions(
  mounted: readonly LeadTool[],
  category: string | null = null,
  reopened: readonly string[] = [],
  offerLive = false,
): ProviderToolDefinition[] {
  return LEAD_TOOLS.filter((name) => mounted.includes(name)).map((name) => {
    const def = LEAD_TOOL_DEFS[name];
    const inputSchema = {
      ...(z.toJSONSchema(
        name === 'update_brief' ? briefProviderSchema(category, reopened, offerLive) : def.input,
      ) as Record<string, unknown>),
    };
    delete inputSchema.$schema;
    return providerToolDefinition({
      name,
      description:
        name === 'update_brief' && offerLive ? `${def.description} ${OFFER_MENTION_WORDS}` : def.description,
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

/** Links an executed tool to its model request, or identifies a code-originated call. */
export interface ToolExecution {
  toolUseId?: string;
  round?: number;
  origin?: 'model' | 'code';
}

/** Trace the execution receipt, including refusals made by the loop before dispatch. */
export function traceLeadTool(
  name: string,
  input: Record<string, unknown>,
  ctx: LeadToolContext,
  run: () => Promise<LeadToolCall> | LeadToolCall,
  execution: ToolExecution = {},
): Promise<LeadToolCall> {
  return span(
    'tool',
    name,
    async (s) => {
      const started = performance.now();
      const result = await run();
      note('guards', `lead tool checks: ${name}`, {
        output: {
          accepted: !result.refused,
          preconditions: result.preconditions,
          reason: result.refused ?? null,
        },
        error: result.refused ?? null,
        metadata: { caseId: ctx.leadCase.caseId, ...execution, tool: name },
      });
      s.set({
        output: result,
        error: result.refused ?? null,
        metadata: {
          durationMs: performance.now() - started,
          outcome: result.refused ? 'refused' : 'accepted',
        },
      });
      return result;
    },
    {
      input,
      metadata: {
        ...toolExecutionAttributes({ name }),
        caseId: ctx.leadCase.caseId,
        ...execution,
        origin: execution.origin ?? 'code',
      },
    },
  );
}

/** Run one call: unknown or unmounted tools, bad arguments and an unmet precondition are refused before the guard. */
export function runLeadTool(
  name: string,
  input: Record<string, unknown>,
  mounted: readonly LeadTool[],
  ctx: LeadToolContext,
  execution: ToolExecution = {},
): Promise<LeadToolCall> {
  return traceLeadTool(name, input, ctx, () => executeLeadTool(name, input, mounted, ctx), execution);
}

async function executeLeadTool(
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
  const parsed = def.input.safeParse(input);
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
  return run.ok
    ? { name, args: input, preconditions, result: run.result }
    : { name, args: input, preconditions, refused: run.refused, result: null };
}
