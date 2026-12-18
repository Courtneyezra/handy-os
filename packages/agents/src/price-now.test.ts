/**
 * HAO-846, the captain's choices: added work that is asked for at a price is re-priced at once onto
 * the open quote with Ben told, a change that asks nothing of the kind still asks "shall we update?",
 * and the pending question waits for her yes or no. Niro's "a quote for two of these" was asked about
 * and then lost.
 */
import { expect, it, vi } from 'vitest';
import { appendTurn, recordFact, scopeFactIds, type CaseFile } from '@handy-os/desk';
import { Desk } from './desk';
import { openedOn } from './test-support';
import { RecordingGate, FakeModelClient, routerReading, composerWrites, boundedScope } from './testing';

const at = new Date('2026-12-09T13:00:00Z');

function quotedGate() {
  const file = openedOn('Please fit a gate latch. NG1 1AA.', at.toISOString());
  const source = { kind: 'thread' as const, turnId: file.turns[0]!.id };
  for (const [key, value] of [
    ['job_type', 'Fit a gate latch'],
    ['location', 'NG1 1AA'],
  ])
    recordFact(file, { key: key!, value: value!, source, by: 'scoping' });
  recordFact(file, {
    key: 'scoping_assessment',
    value: JSON.stringify({
      assessment: boundedScope,
      scopeFactIds: scopeFactIds(file),
      evaluatedTurnId: file.turns[0]!.id,
    }),
    source,
    by: 'scoping',
  });
  file.stage = 'quoted';
  file.intent = 'after_quote';
  file.job.quoteRef = 'quote-gate';
  return file;
}

function inbound(file: CaseFile, body: string, when: string) {
  const result = appendTurn(file, {
    at: when,
    channel: 'whatsapp',
    direction: 'inbound',
    partyId: file.parties[0]!.personId,
    kind: 'text',
    body,
    media: [],
    runId: null,
    approver: null,
  });
  if (!result.ok) throw Error(result.reason);
  return result.value;
}

function deskWith(
  read: Parameters<typeof routerReading>[0],
  reprice: { begin: ReturnType<typeof vi.fn>; handyPriced?: () => Promise<boolean> },
  leadFlagCard: () => Promise<void> = async () => undefined,
) {
  return new Desk({
    client: new FakeModelClient({
      router: () => routerReading(read),
      composer: () => composerWrites('Noted.'),
    }),
    gate: new RecordingGate(),
    now: () => at,
    quoteOf: async (file: CaseFile) => file.job.quoteRef,
    reprice: {
      repricesItself: async () => true,
      handyPriced: reprice.handyPriced,
      unsent: async () => false,
      begin: reprice.begin,
      settle: async () => 'updated',
    },
    quoting: {} as never,
    leadFlagCard,
  } as never);
}

const SIGNS = 'I would like a quote for two of these to ground the grass area';

it('prices added work at once when the customer asks for a price, and tells Ben without holding it', async () => {
  const file = quotedGate();
  const turn = inbound(file, SIGNS, '2026-12-09T13:09:00Z');
  const begin = vi.fn(async () => ({ settled: 'updated' as const }));
  const card = vi.fn(async () => undefined);
  await deskWith(
    {
      intent: 'after_quote',
      proposedStage: 'quoted',
      scopeAmendment: { words: SIGNS, added: ['two A-frame signs anchored into grass'], askedPrice: true },
    },
    { begin },
    card,
  ).handleTurn(file, turn);
  expect(begin).toHaveBeenCalledTimes(1);
  expect(card).toHaveBeenCalledTimes(1);
  expect(file.requoteAskedTurnId).toBeUndefined();
  expect(file.facts.map((f) => String(f.value)).join(' ')).toMatch(/priced onto the open quote at once/);
  expect(file.held.filter((item) => item.reason.startsWith('scope_changed:'))).toEqual([]);
});

// Intent: the captain, 17 Dec 2026 (A5, A6): an outright ask for added work is re-priced at once, no question.
it('prices an outright ask for added work at once, with no question', async () => {
  const file = quotedGate();
  const words = 'Could you also fit a mirror in the bathroom?';
  const turn = inbound(file, words, '2026-12-09T13:09:00Z');
  const begin = vi.fn(async () => ({ settled: 'updated' as const }));
  await deskWith(
    {
      intent: 'after_quote',
      proposedStage: 'quoted',
      scopeAmendment: { words, added: ['fit a mirror in the bathroom'], asksOutright: true },
    },
    { begin, handyPriced: async () => true },
  ).handleTurn(file, turn);
  expect(begin).toHaveBeenCalledTimes(1);
  expect(file.requoteAskedTurnId).toBeUndefined();
});

// Intent: X13 limits the outright shortcut to a quote Handy priced; one a handyman approved keeps the question.
it('asks first about an outright ask on a price a handyman approved', async () => {
  const file = quotedGate();
  const words = 'Could you also fit a mirror in the bathroom?';
  const turn = inbound(file, words, '2026-12-09T13:09:00Z');
  const begin = vi.fn(async () => ({ settled: 'updated' as const }));
  await deskWith(
    {
      intent: 'after_quote',
      proposedStage: 'quoted',
      scopeAmendment: { words, added: ['fit a mirror in the bathroom'], asksOutright: true },
    },
    { begin, handyPriced: async () => false },
  ).handleTurn(file, turn);
  expect(begin).not.toHaveBeenCalled();
  expect(file.requoteAskedTurnId).toBe(turn.id);
});

// Intent: the shortcut needs affirmative Handy approval; a host that cannot say keeps the question.
it('asks first about an outright ask when nothing says Handy priced the quote', async () => {
  const file = quotedGate();
  const words = 'Could you also fit a mirror in the bathroom?';
  const turn = inbound(file, words, '2026-12-09T13:09:00Z');
  const begin = vi.fn(async () => ({ settled: 'updated' as const }));
  await deskWith(
    {
      intent: 'after_quote',
      proposedStage: 'quoted',
      scopeAmendment: { words, added: ['fit a mirror in the bathroom'], asksOutright: true },
    },
    { begin },
  ).handleTurn(file, turn);
  expect(begin).not.toHaveBeenCalled();
  expect(file.requoteAskedTurnId).toBe(turn.id);
});

it('still asks "shall we update?" once for a change that asks for no price', async () => {
  const file = quotedGate();
  const words = 'Actually I might want two signs as well';
  const turn = inbound(file, words, '2026-12-09T13:09:00Z');
  const begin = vi.fn(async () => ({ settled: 'updated' as const }));
  await deskWith(
    {
      intent: 'after_quote',
      proposedStage: 'quoted',
      scopeAmendment: { words, added: ['two signs'] },
    },
    { begin },
  ).handleTurn(file, turn);
  expect(begin).not.toHaveBeenCalled();
  expect(file.requoteAskedTurnId).toBe(turn.id);
  expect(file.requoteChange).toEqual({ added: ['two signs'] });
});

it('keeps the pending question through a message that answers neither way', async () => {
  const file = quotedGate();
  const asked = inbound(file, 'Actually I might want two signs as well', '2026-12-09T13:09:00Z');
  file.requoteAskedTurnId = asked.id;
  file.requoteChange = { added: ['two signs'] };
  const next = inbound(file, 'What time do you start on Friday?', '2026-12-09T13:12:00Z');
  const begin = vi.fn();
  await deskWith({ intent: 'after_quote', proposedStage: 'quoted' }, { begin }).handleTurn(file, next);
  expect(file.requoteAskedTurnId).toBe(asked.id);
  expect(file.requoteChange).toEqual({ added: ['two signs'] });
});

// Intent: HAO-846 where_added, "Ben is told": added work placed on the open quote notes Ben once, holds
// nothing, and a price-now note on the same turn is the only one.
it('notes Ben once when new work is placed on the open quote, and holds nothing', async () => {
  const file = quotedGate();
  const words = 'These will be delivered tomorrow, so happy for you to install it on Friday';
  const turn = inbound(file, words, '2026-12-09T13:09:00Z');
  const card = vi.fn(async () => undefined);
  await deskWith(
    { intent: 'after_quote', proposedStage: 'quoted', continuity: 'further_job' },
    { begin: vi.fn() },
    card,
  ).handleTurn(file, turn);
  expect(card).toHaveBeenCalledTimes(1);
  expect(file.facts.map((f) => String(f.value)).join(' ')).toMatch(/placed on the open quote/);
  // The note went on his desk as a card, so nothing was held for the want of one.
  expect(
    file.held.filter((h) => h.reason.startsWith('lead_flag') || h.reason.startsWith('scope_changed:')),
  ).toEqual([]);
});

it('adds no second note after a price-now note on the same turn', async () => {
  const file = quotedGate();
  const turn = inbound(file, SIGNS, '2026-12-09T13:09:00Z');
  const card = vi.fn(async () => undefined);
  await deskWith(
    {
      intent: 'after_quote',
      proposedStage: 'quoted',
      continuity: 'further_job',
      scopeAmendment: { words: SIGNS, added: ['two A-frame signs'], askedPrice: true },
    },
    { begin: vi.fn(async () => ({ settled: 'updated' as const })) },
    card,
  ).handleTurn(file, turn);
  expect(card).toHaveBeenCalledTimes(1);
});
