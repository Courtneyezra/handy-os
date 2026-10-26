/**
 * `--fake`: scripted models, so the runner itself is exercised with no live call. The case router
 * carries a message on the open case it is shown, the lead agent answers each turn with the turn's
 * own sample reply (reading the quote first when it names a price or carries its `[link]`, which is
 * then the quote's own link, citing a knowledge-base entry when it states a business fact), and the
 * judge gives every reply
 * 4/5. What it tests is the runner's path through
 * the desk, the database and the checks, not the desk's wording.
 */
import { CASE_ROUTER_SYSTEM, type AgentMessage, type ModelClient } from '@handy-os/agents';
import { FakeModelClient, composerWrites, routerReading } from '@handy-os/agents/testing';
import { RE_BUSINESS_CLAIM, isQuestion, sentencesOf } from '@handy-os/desk';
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

/**
 * A sample that states a business fact cites an entry of the knowledge base the lead is shown, as the
 * lead's guard asks (ruling 267): the one whose words are closest to the sample's. The citation is
 * taken out before the customer reads it, so the words sent are the sample's.
 */
function cited(text: string, system: string): string {
  const claims = sentencesOf(text).some((s) => !isQuestion(s) && RE_BUSINESS_CLAIM.test(s));
  // The entry whose line shares the most words with the sample.
  const words = new Set(text.toLowerCase().match(/[a-z£0-9]{3,}/g) ?? []);
  const best = Array.from(system.matchAll(/^\[kb:([a-z0-9_]+)\](.*)$/gm), (m) => ({
    key: m[1]!,
    shared: (m[2]!.toLowerCase().match(/[a-z£0-9]{3,}/g) ?? []).filter((w) => words.has(w)).length,
  })).sort((a, b) => b.shared - a.shared)[0];
  if (claims && best) return `${text} [kb:${best.key}]`;
  // A sample that quotes an entry's words as they stand cites it, claim or not ("within a few days").
  const quoted = Array.from(system.matchAll(/^\[kb:([a-z0-9_]+)\]\s*(.*)$/gm), (m) => ({
    key: m[1]!,
    words: m[2]!.trim(),
  })).find((entry) => entry.words.length > 20 && text.includes(entry.words.split('?').pop()!.trim()));
  return quoted ? `${text} [kb:${quoted.key}]` : text;
}

export function scriptedClient(): {
  client: ModelClient;
  fake: FakeModelClient;
  beforeTurn: (turn: Turn) => void;
} {
  let sample: string[] = [];
  let escalateToBen = false;
  let postcode: string | null = null;
  const linked = () => sample.some((b) => b.includes('[link]'));
  // A figure is sent only once the case's own quote has been read on the turn (the lead's guard).
  const firstRound = leadScript((_opening, system) => [
    // A sample that turns the address away records the customer's postcode first, as the live lead
    // does, so the tools hand it the out-of-area line it then says (Q6a).
    ...(postcode && sample.some((b) => /\bwe don't cover\b/i.test(b))
      ? [
          {
            name: 'update_brief',
            input: {
              category: null,
              fields: [{ key: 'postcode', value: postcode, confidence: 0.95, evidence_message: 1 }],
            },
          },
        ]
      : []),
    ...(escalateToBen
      ? [
          {
            name: 'escalate',
            input: { target: 'ben', reason: 'other', note: 'Scripted handoff to Ben.' },
          },
        ]
      : []),
    ...(sample.some((b) => b.includes('£')) || linked()
      ? [{ name: 'read_quote', input: { quote_ref: null } }]
      : []),
    // A sample that offers the call makes the offer the lead's guard asks for (call first, ruling 266).
    ...(sample.some((b) => /^(?:Fancy a quick call|Shall (?:I|we) give you a ring now)\?$/.test(b.trim()))
      ? [{ name: 'offer_call', input: { when: 'now' } }]
      : sample.some((b) => /^Shall (?:I|we) give you a ring .*morning\?$/.test(b.trim()))
        ? [{ name: 'offer_call', input: { when: 'next_working_morning' } }]
        : []),
    // A sample's `[link]` is the case's quote link, sent the next round from the quote just read.
    ...(linked()
      ? []
      : [
          leadSend(
            postcode && sample.some((b) => /\bwe don't cover\b/i.test(b))
              ? sample.join('\n\n')
              : cited(sample.join('\n\n') || 'Thanks, noted.', system),
          ),
        ]),
  ]);
  const fake = new FakeModelClient({
    router: (call) =>
      call.system === CASE_ROUTER_SYSTEM
        ? caseReading(call.user)
        : call.system === JUDGE_SYSTEM
          ? FAKE_JUDGE
          : routerReading(),
    lead: (call: { messages?: AgentMessage[]; system?: string }) => {
      const messages = call.messages ?? [];
      const link = messages
        .flatMap((m) => (m.role === 'tool_results' ? m.results : []))
        .map((result) => /"link":"(https?:\/\/[^"]+)"/.exec(result.content)?.[1])
        .find(Boolean);
      const sent = messages.some(
        (m) => m.role === 'assistant' && m.toolUses.some((use) => use.name === 'send_message'),
      );
      if (linked() && !sent && messages.at(-1)?.role === 'tool_results') {
        const said = link ? sample.map((b) => b.replaceAll('[link]', link)) : sample;
        return { tools: [leadSend(cited(said.join('\n\n'), call.system ?? ''))] };
      }
      return firstRound(call);
    },
    // The lead agent's brief: no job category is read, so nothing is drafted.
    specialist: () => ({ category: null }),
    composer: () => composerWrites('Thanks for your message.'),
  });
  return {
    client: metered(fake),
    fake,
    beforeTurn: (turn) => {
      sample = turn.expect.sample;
      postcode =
        /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i.exec(
          'customer' in turn ? turn.customer.join(' ') : '',
        )?.[0] ?? null;
      escalateToBen = turn.expect.checks.some((check) => check.kind === 'escalates_to_ben');
    },
  };
}
