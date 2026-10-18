/**
 * The adapters the worker hands the quoting package. The desk's model client speaks the estimator's
 * tool loop and the engine's structured call. Nothing here prices: the price is written only by
 * the quoting package's price writer.
 */
import { span, toolExecutionAttributes } from '@handy-os/telemetry';
import type { ToolInputSchema } from './tools/servers';
import { providerToolDefinition } from './models/provider-tools';
import { z } from 'zod';
import type {
  AgentRunner,
  AgentRunRequest,
  ModelClient as QuotingModel,
  StructuredRequest,
} from '@handy-os/quoting';
import { SPECIALIST_MODEL, type ModelClient } from './models/clients';

/**
 * One structured call of the quoting package, made by the desk's client. A failure is thrown. An
 * error whose words say `max_tokens` is kept as those words, so the estimator retries once.
 */
export function asQuotingModel(client: ModelClient): QuotingModel {
  return {
    async structured(request: StructuredRequest): Promise<unknown> {
      const res = await client.structured({
        role: 'specialist',
        model: SPECIALIST_MODEL,
        effort: 'medium',
        system: request.system,
        user: request.user,
        schema: request.schema,
        maxTokens: request.maxTokens,
      });
      if (res.output == null) throw new Error(res.error ?? 'the model returned nothing');
      return res.output;
    },
  };
}

/**
 * The estimator's tool loop. Each step names one tool. The model reads every tool's schema, and
 * every call it made with what came back. A thrown refusal is handed back as `{ refused }`.
 * `submit_build` without a refusal ends the loop.
 */
export function asEstimatorRunner(client: ModelClient): AgentRunner {
  return {
    async run(request: AgentRunRequest) {
      if (!request.tools.length) throw new Error('the estimator needs at least one tool');
      // One object declares all arguments. The selected tool retains its own validation;
      // fields belonging to another tool can be omitted or explicitly null.
      const fields: Record<string, z.ZodType> = {};
      for (const tool of request.tools) {
        if (!(tool.inputSchema instanceof z.ZodObject)) throw new Error('Estimator tools need object inputs');
        for (const [name, field] of Object.entries(tool.inputSchema.shape)) {
          if (fields[name]) throw new Error(`Estimator tools share an argument name: ${name}`);
          fields[name] = (field as z.ZodType).nullable().optional();
        }
      }
      const stepSchema = z.object({
        tool: z.enum(request.tools.map((tool) => tool.name)),
        input: z.object(fields),
      });
      const system = `${request.system}\n\nEach step is one call: {"tool": <name>, "input": <arguments>}.\n\nUse only the selected tool's input fields. Omit other tools' fields or set them to null.`;
      const transcript: string[] = [request.goal];
      for (let turns = 1; turns <= request.maxTurns; turns++) {
        const res = await client.structured({
          role: 'specialist',
          model: SPECIALIST_MODEL,
          effort: 'medium',
          system,
          user: transcript.join('\n\n'),
          schema: stepSchema,
          tools: request.tools.map((tool) =>
            providerToolDefinition({
              name: tool.name,
              description: tool.description,
              inputSchema: z.toJSONSchema(tool.inputSchema, { io: 'input' }) as ToolInputSchema,
            }),
          ),
          maxTokens: request.maxTokens,
        });
        if (res.output == null) throw new Error(res.error ?? 'the model returned nothing');
        const step = stepSchema.parse(res.output);
        const tool = request.tools.find((t) => t.name === step.tool);
        transcript.push(`You called ${step.tool} with: ${JSON.stringify(step.input)}`);
        if (!tool) {
          transcript.push(
            `No tool named ${step.tool}. Use one of: ${request.tools.map((t) => t.name).join(', ')}.`,
          );
          continue;
        }
        try {
          const input = Object.fromEntries(Object.entries(step.input).filter(([, value]) => value !== null));
          tool.inputSchema.parse(input);
          const result = await span('tool', tool.name, () => tool.run(input), {
            metadata: toolExecutionAttributes({ name: tool.name }),
          });
          if (step.tool === 'submit_build') return { finalText: 'submitted', turns, model: SPECIALIST_MODEL };
          transcript.push(`Tool ${step.tool} returned: ${JSON.stringify(result)}`);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          transcript.push(`Tool ${step.tool} returned: ${JSON.stringify({ refused: message })}`);
        }
      }
      throw new Error(`the estimator used ${request.maxTurns} turns without submit_build`);
    },
  };
}
