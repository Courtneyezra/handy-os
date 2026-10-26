/**
 * Scripted model responses for the runners' smoke tests, which run the desk as production does
 * (`PRODUCTION_DESK_FLAGS`): the case router reads each burst first, and the lead agent answers it
 * in rounds of its tool loop. No model is called.
 */
import { CASE_ROUTER_SYSTEM, noteModelCall, type AgentMessage, type ModelClient } from '@handy-os/agents';
import { callRepliesRead, routerReading, type FakeModelClient } from '@handy-os/agents/testing';

/** The case router's reading of a plain enquiry: a new case, read with confidence. */
export const enquiryReading = {
  intent: 'new_enquiry',
  case_id: null,
  urgency: 'none',
  confidence: 0.9,
  entities: { job: null, location: null, when: null },
};

/** The router role's answer: the case router's reading by its prompt, the lane router's otherwise. */
export const routerScript = callRepliesRead(
  {
    'Need a handyman for a few bits, can you call me? No photos or further description available. Job location NG1 1AA.':
      'now',
  },
  (call) => (call.system === CASE_ROUTER_SYSTEM ? enquiryReading : routerReading()),
);

/** The lead agent's rounds: `tools` on the customer's turn, then the closing answer once they have run. */
export const leadScript =
  (tools: (opening: string, system: string) => { name: string; input: Record<string, unknown> }[]) =>
  ({ messages, system }: { messages?: AgentMessage[]; system?: string }) => {
    if (messages?.at(-1)?.role === 'tool_results')
      return { final: { rationale: 'Answered the turn.', outcome: 'replied', declined: false } };
    const opening = messages?.[0]?.role === 'user' ? messages[0].text : '';
    return { tools: tools(opening, system ?? '') };
  };

/** The lead agent's message to the customer. */
export const leadSend = (text: string) => ({ name: 'send_message', input: { text, template: null } });

/** Each scripted call metered as a provider's would be, the lead agent's rounds included. */
export function metered(
  fake: FakeModelClient,
  structured: ModelClient['structured'] = (call) => fake.structured(call),
): ModelClient {
  const note = (model: string, shape: string) =>
    noteModelCall({ provider: 'anthropic', model, shape, usage: { inputTokens: 100, outputTokens: 50 } });
  return {
    async structured(call) {
      note(call.model, 'structured');
      return structured(call);
    },
    async step(call) {
      note(call.model, 'agent');
      return fake.step(call);
    },
  };
}
