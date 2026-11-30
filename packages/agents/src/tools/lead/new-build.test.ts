/**
 * The founder's quote review of 28 Nov 2026: the walls of a new build are often plasterboard, so the
 * quote assumes it and the customer is not asked.
 */
import { openConversation } from '@handy-os/desk/testing';
import { describe, expect, it } from 'vitest';
import { assumedFieldAssumptions, leadThreadOf, recordLeadBrief } from '../../turn/desk-case';
import { hiddenDetailsOpen } from './hidden-details';
import { newBuildOf } from './new-build';
import { configFor, leadCase, thread, toolContext } from './test-case';
import { runLeadTool, scopingStillNeeded } from '.';
import type { LeadCase } from './types';

const tv = (said: string, notes: LeadCase['brief']['notes'] = {}) =>
  leadCase({
    thread: thread(['customer', said]),
    brief: {
      category: 'tv_mounting',
      fields: { job_type: { value: 'mount tv', confidence: 1, evidence: 1 } },
      notes,
      questions: [],
    },
  });
const needed = (c: LeadCase) => scopingStillNeeded(c).map((field) => field.key);

describe('a new build', () => {
  it.each([
    ['said by the customer', tv('Can you mount my TV? It is a new build.')],
    [
      'recorded on the brief',
      tv('Can you mount my TV?', { new_build: { value: true, confidence: 1, evidence: 1 } }),
    ],
  ])('is not asked what its wall is made of when %s', async (_how, c) => {
    expect(needed(c)).toContain('tv_size_in');
    expect(needed(c)).not.toContain('wall_type');
    expect(hiddenDetailsOpen(c).map((d) => d.field.key)).not.toContain('wall_type');
    const send = await runLeadTool(
      'send_message',
      { text: 'Is the wall solid or plasterboard?', template: null },
      configFor('chat_scoping').tools,
      toolContext(c),
    );
    expect(send.refused).toMatch(/new build/);
  });

  it.each([
    'Can you mount my TV?',
    'Can you mount my TV? It is not a new build.',
    'Can you mount my TV? Do you do new builds?',
  ])('leaves the wall to be asked otherwise: %s', (said) => {
    expect(newBuildOf(tv(said))).toBe(false);
    expect(needed(tv(said))).toContain('wall_type');
  });

  it('writes the plasterboard wall on the quote as an assumption', () => {
    const { file, turn } = openConversation({ text: 'Mount my TV please, it is a new build.' });
    const { messages } = leadThreadOf(file);
    const job = { value: 'mount tv', confidence: 1, evidence: 1 };
    expect(
      recordLeadBrief(
        file,
        { category: 'tv_mounting', fields: { job_type: job } },
        messages,
        () => turn.id,
        {},
      ),
    ).toEqual([]);
    expect(assumedFieldAssumptions(file).map((a) => a.assumption)).toEqual([
      'Assumes a plasterboard wall, as the home is a new build.',
    ]);
  });
});
