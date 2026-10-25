/**
 * `--fake`: scripted models, so the runner itself is exercised with no live call. The case router
 * carries a message on the open case it is shown, the lead agent answers each turn with the turn's
 * own sample reply (reading the quote first when it names a price), and the judge gives every reply
 * 4/5. What it tests is the runner's path through
 * the desk, the database and the checks, not the desk's wording.
 */
import { CASE_ROUTER_SYSTEM, type ModelClient } from '@handy-os/agents';
import { FakeModelClient, composerWrites, routerReading } from '@handy-os/agents/testing';
import { leadScript, leadSend, metered } from '../v1/scripted-production';
import { JUDGE_SYSTEM } from './judge';
import type { Turn } from './scenario';

/** The case router's reading: on the open case it was shown, else a new enquiry. */
export function caseReading(user: string) {
  const open = /^- (case:[^:\s]+):/m.exec(user)?.[1] ?? null;
  return {
    intent: 'new_enquiry',
    case_id: open,
    urgency: 'none',
    confidence: 0.9,
    entities: { job: null, location: null, when: null },
  };
}

export const FAKE_JUDGE = { score: 4, reason: 'scripted judge' };

export function scriptedClient(): {
  client: ModelClient;
  fake: FakeModelClient;
  beforeTurn: (turn: Turn) => void;
} {
  let sample: string[] = [];
  const fake = new FakeModelClient({
    router: (call) =>
      call.system === CASE_ROUTER_SYSTEM
        ? caseReading(call.user)
        : call.system === JUDGE_SYSTEM
          ? FAKE_JUDGE
          : routerReading(),
    // A figure is sent only once the case's own quote has been read on the turn (the lead's guard).
    lead: leadScript(() => [
      ...(sample.some((b) => b.includes('£')) ? [{ name: 'read_quote', input: { quote_ref: null } }] : []),
      // A sample that offers the call makes the offer the lead's guard asks for (call first, ruling 266).
      ...(sample.some((b) => /^(?:Fancy a quick call|Shall (?:I|we) give you a ring now)\?$/.test(b.trim()))
        ? [{ name: 'offer_call', input: { when: 'now' } }]
        : sample.some((b) => /^Shall (?:I|we) give you a ring .*morning\?$/.test(b.trim()))
          ? [{ name: 'offer_call', input: { when: 'next_working_morning' } }]
          : []),
      leadSend(sample.join('\n\n') || 'Thanks, noted.'),
    ]),
    // The lead agent's brief: no job category is read, so nothing is drafted.
    specialist: () => ({ category: null }),
    composer: () => composerWrites('Thanks for your message.'),
  });
  return { client: metered(fake), fake, beforeTurn: (turn) => (sample = turn.expect.sample) };
}
