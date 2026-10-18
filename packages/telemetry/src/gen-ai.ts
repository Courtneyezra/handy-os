/**
 * The attributes of a model call and a tool execution, hand-written after the OpenTelemetry GenAI
 * semantic conventions (development stability, so emitted explicitly rather than taken from the
 * conventions package, TECHNICAL-DECISIONS.md 20). Every value is a count, an id or a name; the
 * prompt and the answer are the span's words and stay behind `withTrace`.
 */
import type { Attributes } from '@opentelemetry/api';

export const ATTR_GEN_AI_OPERATION_NAME = 'gen_ai.operation.name';
export const ATTR_GEN_AI_PROVIDER_NAME = 'gen_ai.provider.name';
export const ATTR_GEN_AI_REQUEST_MODEL = 'gen_ai.request.model';
export const ATTR_GEN_AI_RESPONSE_MODEL = 'gen_ai.response.model';
export const ATTR_GEN_AI_USAGE_INPUT_TOKENS = 'gen_ai.usage.input_tokens';
export const ATTR_GEN_AI_USAGE_OUTPUT_TOKENS = 'gen_ai.usage.output_tokens';
export const ATTR_GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS = 'gen_ai.usage.cache_read_input_tokens';
export const ATTR_GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS = 'gen_ai.usage.cache_creation_input_tokens';
export const ATTR_GEN_AI_TOOL_NAME = 'gen_ai.tool.name';
export const ATTR_GEN_AI_TOOL_TYPE = 'gen_ai.tool.type';
/** Ours, beside the conventions: what the call cost in fractional pence, the role it was made for, the road it took. */
export const ATTR_HANDY_COST_PENCE = 'handy.cost_pence';
export const ATTR_HANDY_ROLE = 'handy.role';
export const ATTR_HANDY_ROUTE = 'handy.route';
export const ATTR_HANDY_EFFORT = 'handy.effort';
export const ATTR_HANDY_REFUSED = 'handy.refused';
export const ATTR_HANDY_FAILURE = 'handy.failure';
export const ATTR_HANDY_CACHED = 'handy.cached';
export const ATTR_HANDY_DURATION_MS = 'handy.duration_ms';

export interface ModelCallAttributes {
  /** `chat`, `describe` or `transcribe`. */
  operation: 'chat' | 'describe' | 'transcribe';
  provider: string;
  requestModel: string | null;
  responseModel?: string | null;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costPence?: number | null;
  role?: string | null;
  route?: string | null;
  effort?: string | null;
  refused?: boolean;
  failure?: string | null;
  cached?: boolean;
  durationMs?: number | null;
}

const put = (into: Attributes, key: string, value: string | number | boolean | null | undefined) => {
  if (value !== null && value !== undefined) into[key] = value;
};

/** The attributes of one model call, as metadata for a `model` span: dotted keys are exported as themselves. */
export function modelCallAttributes(call: ModelCallAttributes): Attributes {
  const out: Attributes = {
    [ATTR_GEN_AI_OPERATION_NAME]: call.operation,
    [ATTR_GEN_AI_PROVIDER_NAME]: call.provider,
  };
  put(out, ATTR_GEN_AI_REQUEST_MODEL, call.requestModel);
  put(out, ATTR_GEN_AI_RESPONSE_MODEL, call.responseModel);
  put(out, ATTR_GEN_AI_USAGE_INPUT_TOKENS, call.inputTokens);
  put(out, ATTR_GEN_AI_USAGE_OUTPUT_TOKENS, call.outputTokens);
  put(out, ATTR_GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS, call.cacheReadTokens);
  put(out, ATTR_GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS, call.cacheWriteTokens);
  put(out, ATTR_HANDY_COST_PENCE, call.costPence);
  put(out, ATTR_HANDY_ROLE, call.role);
  put(out, ATTR_HANDY_ROUTE, call.route);
  put(out, ATTR_HANDY_EFFORT, call.effort);
  put(out, ATTR_HANDY_REFUSED, call.refused);
  put(out, ATTR_HANDY_FAILURE, call.failure);
  put(out, ATTR_HANDY_CACHED, call.cached);
  put(out, ATTR_HANDY_DURATION_MS, call.durationMs);
  return out;
}

/** The attributes of one tool execution, as metadata for a `tool` span. */
export function toolExecutionAttributes(tool: { name: string; type?: string }): Attributes {
  return {
    [ATTR_GEN_AI_OPERATION_NAME]: 'execute_tool',
    [ATTR_GEN_AI_TOOL_NAME]: tool.name,
    [ATTR_GEN_AI_TOOL_TYPE]: tool.type ?? 'function',
  };
}

/** The span name the conventions give a model call: the operation and the model. */
export function modelSpanName(operation: ModelCallAttributes['operation'], model: string | null): string {
  return model ? `${operation} ${model}` : operation;
}
