/**
 * The adapters the worker hands the quoting package. The desk's model client speaks the estimator's
 * tool loop and the engine's structured call. Nothing here prices: the price is written only by
 * the quoting package's price writer.
 */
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

/** Every tool's name, description and input schema, as the model reads them. */
function toolsPrompt(tools: AgentRunRequest['tools']): string {
  return [
    'Each step is one call: {"tool": <name>, "input": <an object of that tool\'s input schema>}. The tools:',
    ...tools.map(
      (t) =>
        `${t.name}: ${t.description}\nInput schema: ${JSON.stringify(z.toJSONSchema(t.inputSchema, { io: 'input' }))}`,
    ),
  ].join('\n\n');
}

/**
 * The estimator's tool loop. Each step names one tool. The model reads every tool's schema, and
 * every call it made with what came back. A thrown refusal is handed back as `{ refused }`.
 * `submit_build` without a refusal ends the loop.
 */
export function asEstimatorRunner(client: ModelClient): AgentRunner {
  return {
    async run(request: AgentRunRequest) {
      // The provider closes object schemas. A free-form record becomes {}, so use each
      // tool's real schema to allow its arguments through the structured-output protocol.
      const [first, ...rest] = request.tools.map((tool) =>
        z.object({ tool: z.literal(tool.name), input: tool.inputSchema }),
      );
      if (!first) throw new Error('the estimator needs at least one tool');
      const stepSchema = z.union([first, ...rest]);
      const system = `${request.system}\n\n${toolsPrompt(request.tools)}`;
      const transcript: string[] = [request.goal];
      for (let turns = 1; turns <= request.maxTurns; turns++) {
        const res = await client.structured({
          role: 'specialist',
          model: SPECIALIST_MODEL,
          effort: 'medium',
          system,
          user: transcript.join('\n\n'),
          schema: stepSchema,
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
          const result = await tool.run(step.input);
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
