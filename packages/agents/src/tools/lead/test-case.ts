/**
 * A lead case for tests and the eval binding: an open WhatsApp thread in chat scoping, contact
 * proven, working hours, nothing asked yet. Every field can be overridden. Invented people only.
 */
import type { StateConfigEntry } from '@handy-os/contracts';
import { stateConfigMap } from '../../turn/config';
import type { LeadCase, LeadMessage, LeadToolContext } from './types';

export function leadCase(overrides: Partial<LeadCase> = {}): LeadCase {
  return {
    caseId: '00000000-0000-4000-8000-0000000000c1',
    jobId: null,
    state: 'chat_scoping',
    thread: [
      { n: 1, from: 'customer', text: 'My kitchen tap drips all the time. NG9 2AB', at: null, media: [] },
    ],
    channel: 'whatsapp',
    window: { open: true },
    identity: { proven: true },
    workingHours: true,
    brief: { category: null, fields: {}, questions: [] },
    questionsAsked: 0,
    callOffered: false,
    prefersText: false,
    spokeToPerson: false,
    quote: null,
    repliesToday: 0,
    humanHoldsThread: false,
    ...overrides,
  };
}

export const thread = (...lines: [LeadMessage['from'], string][]): LeadMessage[] =>
  lines.map(([from, text], i) => ({ n: i + 1, from, text, at: null, media: [] }));

export function configFor(state: LeadCase['state']): StateConfigEntry {
  return stateConfigMap().get(state)!;
}

export function toolContext(c: LeadCase = leadCase(), over: Partial<LeadToolContext> = {}): LeadToolContext {
  return {
    leadCase: c,
    config: configFor(c.state),
    ports: { knowledge: () => [] },
    state: { reply: null, slots: [], quotePence: [], quotePaymentSentence: null, quoteLink: null },
    effects: [],
    now: new Date('2026-10-20T10:00:00Z'),
    ...over,
  };
}
