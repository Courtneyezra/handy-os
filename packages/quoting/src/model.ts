/**
 * The seam the model sits behind. The engine and the estimator are handed a client; nothing in this
 * package constructs one, names a provider or holds a key. The model layer (packages/agents)
 * supplies the real client; tests supply a fake (`@handy-os/quoting/testing`).
 */
import type { z } from 'zod';

/** What a call is for, so the client can route it, meter it and record the run. */
export type ModelTask = 'price_lines' | 'polish_description' | 'proposal_summary';

export interface StructuredRequest {
  task: ModelTask;
  system: string;
  user: string;
  /** The shape the answer must have. The client asks the model for structured output of this shape. */
  schema: z.ZodType;
  maxTokens: number;
  temperature: number;
}

export interface ModelClient {
  /** One structured completion. Resolves with the model's answer as a value; the caller validates it. */
  structured(request: StructuredRequest): Promise<unknown>;
}

/** One tool the estimator may call. `run` rejects with a readable message when it refuses the input. */
export interface AgentTool {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  run(input: unknown): Promise<unknown>;
}

export interface AgentRunRequest {
  name: string;
  system: string;
  goal: string;
  tools: AgentTool[];
  maxTurns: number;
  maxTokens: number;
}

export interface AgentRunResult {
  finalText: string;
  turns: number;
  model?: string;
}

/** A model that works towards a goal by calling tools, turn by turn. */
export interface AgentRunner {
  run(request: AgentRunRequest): Promise<AgentRunResult>;
}

/** What a runner throws when the model ran out of output before it finished. The estimator retries once. */
export class OutputLimitError extends Error {
  constructor(message = 'the model hit max_tokens before it finished') {
    super(message);
    this.name = 'OutputLimitError';
  }
}
