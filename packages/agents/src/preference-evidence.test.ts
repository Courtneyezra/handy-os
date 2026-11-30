/** How the desk takes a channel preference: from its own reading only with words about contact, and from the intake's recorded reading as it stands. */
import { expect, it, vi } from 'vitest';
import { appendTurn, type CaseFile, type Turn } from '@handy-os/desk';
import { Desk } from './desk';
import { openedOn } from './test-support';
import { composerWrites, FakeModelClient, RecordingGate, routerReading, scopingReading } from './testing';

const at = new Date('2026-10-15T10:00:00Z');

function append(file: CaseFile, direction: 'inbound' | 'outbound', body: string, at: string): Turn {
  const result = appendTurn(file, {
    at,
    channel: 'whatsapp',
    direction,
    partyId: file.parties[0]!.personId,
    kind: 'text',
    body,
    media: [],
    runId: direction === 'outbound' ? `run:${at}` : null,
    approver: direction === 'outbound' ? 'agent:desk' : null,
  });
  if (!result.ok) throw Error(result.reason);
  return result.value;
}

/** A thread in which we last said `ours`, and a desk whose router reads the answer as a sure no-calls preference. */
function misreadable(ours: string, answer: string) {
  const file = openedOn('Can you replace my kitchen tap?', at.toISOString());
  append(file, 'outbound', ours, '2026-10-15T10:01:00Z');
  const turn = append(file, 'inbound', answer, '2026-10-15T10:02:00Z');
  const client = new FakeModelClient({
    router: () =>
      routerReading({
        intent: 'change_of_details',
        communication: { kind: 'call_only', confidence: 0.99 },
        asks: [{ intent: 'change_of_details', words: answer, preference: true }],
      }),
    specialist: () => scopingReading({ facts: [], answeredSubjects: [] }),
    composer: () => composerWrites("What's the postcode?"),
  });
  const commit = vi.fn(async () => true);
  return { file, turn, client, commit, gate: new RecordingGate() };
}

// The stated intent: words unrelated to contact are never read confidently as a call preference.
it('takes no preference from its own reading of an answer that is not about contact', async () => {
  const { file, turn, client, commit, gate } = misreadable(
    'Shall we take the old tap away, or would you like to keep it?',
    'Keeping it is fine',
  );
  await new Desk({ client, gate, now: () => at, commitCommunication: commit }).handleTurn(file, turn);
  expect(commit).toHaveBeenCalledWith(file, turn, null);
  expect(file.parties[0]!.prefersText).not.toBe(true);
  expect(file.facts.filter((fact) => fact.key === 'prefers_text')).toEqual([]);
  expect(file.requests!.filter((request) => request.outcome === 'action')).toEqual([]);
});

it('takes one from an answer to its own message about calling', async () => {
  const { file, turn, client, commit, gate } = misreadable(
    'Shall we give you a ring tomorrow, or is it easier to carry on here?',
    'No thanks, here is fine',
  );
  await new Desk({ client, gate, now: () => at, commitCommunication: commit }).handleTurn(file, turn);
  expect(commit).toHaveBeenCalledWith(file, turn, 'call_only');
  expect(file.parties[0]!.prefersText).toBe(true);
});

// The intake judges against the conversation's record, which can hold our question when the case file does not.
it('applies a recorded intake reading although the case file lacks the question it answered', async () => {
  const { file, turn, client, gate } = misreadable('What is the postcode?', 'No thanks, here is fine');
  await new Desk({
    client,
    gate,
    now: () => at,
    readCommunication: async () => ({
      verdict: { kind: 'call_only', confidence: 0.99 },
      sourceTurnIds: [turn.id],
      threshold: 0.9,
    }),
  }).handleTurn(file, turn);
  expect(file.parties[0]!.prefersText).toBe(true);
});
