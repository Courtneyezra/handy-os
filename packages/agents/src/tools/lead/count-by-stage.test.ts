/**
 * HAO-846, the captain's plan: 5 questions to scope a job before its quote, then 2 more for each job
 * added after it; "Shall we update your quote?" never counts. Niro's one update question was refused
 * because his five gate questions were spent.
 */
import { describe, expect, it } from 'vitest';
import { LEAD_TOOLS as ALL } from '@handy-os/contracts';
import { runLeadTool } from './index';
import { configFor, leadCase, thread, toolContext } from './test-case';
import { caseQuestionBudget, jobDetailAsks } from './tools';

const UPDATE_ASK = 'Shall we add them to your quote?';

const quotedWithAddedWork = (asked: number) =>
  leadCase({
    state: 'quoted',
    addedWork: { jobs: 1 },
    questionsAsked: asked,
    quote: { ref: 'q-1', status: 'sent', link: 'open' },
    thread: thread(['customer', 'Two A-frame signs anchored into grass please'], ['agent', 'Noted.']),
  });
const send = (text: string, asked: number) =>
  runLeadTool('send_message', { text, template: null }, ALL, toolContext(quotedWithAddedWork(asked)));

describe('the question count by stage', () => {
  it('gives work added after the quote 2 questions of its own, however many the gate used', () => {
    const config = configFor('quoted');
    expect(caseQuestionBudget(leadCase({ state: 'quoted' }), config)).toBe(5);
    expect(caseQuestionBudget(quotedWithAddedWork(0), config)).toBe(2);
    expect(caseQuestionBudget({ ...quotedWithAddedWork(0), addedWork: { jobs: 3 } }, config)).toBe(6);
  });

  it('accepts two scoping questions on added work and refuses the third', async () => {
    expect((await send('How wide is the grass area?', 1)).refused).toBeUndefined();
    expect((await send('How wide is the grass area?', 2)).refused).toMatch(
      /the 2 questions for the work they added are spent/,
    );
  });

  it('tells the lead to price on stated assumptions, not to stop, when the added work is out of questions', async () => {
    const run = await send('How wide is the grass area?', 2);
    expect(run.refused).toMatch(/priced on stated assumptions/);
    expect(run.refused).not.toMatch(/offer_call|not known/);
  });

  it('never counts the update question: accepted with the added work already at its limit', async () => {
    expect(jobDetailAsks(UPDATE_ASK)).toEqual([]);
    expect((await send(UPDATE_ASK, 2)).refused ?? '').not.toMatch(/question budget/);
    const spentGate = toolContext(leadCase({ state: 'quoted', questionsAsked: 5 }));
    const run = await runLeadTool('send_message', { text: UPDATE_ASK, template: null }, ALL, spentGate);
    expect(run.refused ?? '').not.toMatch(/question budget/);
  });
});
