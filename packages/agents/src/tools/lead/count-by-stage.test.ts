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
import { quoteLinkLines } from '../../turn/prompt';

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
    expect(run.refused).toMatch(/priced on stated assumptions.*flag_human/);
    expect(run.refused).not.toMatch(/offer_call|not known/);
  });

  it('never counts the update question: accepted with the added work already at its limit', async () => {
    expect(jobDetailAsks(UPDATE_ASK)).toEqual([]);
    expect((await send(UPDATE_ASK, 2)).refused ?? '').not.toMatch(/spent/);
    const spentGate = toolContext(leadCase({ state: 'quoted', questionsAsked: 5 }));
    const run = await runLeadTool('send_message', { text: UPDATE_ASK, template: null }, ALL, spentGate);
    expect(run.refused ?? '').not.toMatch(/spent/);
  });

  // Intent: HAO-855 review, the added-work refusal says to tell Ben; the change refusal on flag_human
  // must not turn that same note away while the update question waits.
  it('lets the lead note Ben after the added-work limit, while the update question waits', async () => {
    const waiting = leadCase({
      ...quotedWithAddedWork(2),
      quote: { ref: 'q-1', status: 'sent', link: 'open', change: 'confirm', updatePending: true },
    });
    const ctx = toolContext(waiting);
    const refused = await runLeadTool(
      'send_message',
      { text: 'How wide is the grass area?', template: null },
      ALL,
      ctx,
    );
    expect(refused.refused).toMatch(/flag_human/);
    const note = await runLeadTool(
      'flag_human',
      { reason: 'other', note: 'signs priced on assumptions: width of the grass not given' },
      ALL,
      ctx,
    );
    expect(note.refused).toBeUndefined();
    // Without that invitation the change refusal still turns a flag away once.
    const plain = toolContext(waiting);
    const first = await runLeadTool('flag_human', { reason: 'other', note: 'about the signs' }, ALL, plain);
    expect(first.refused).toMatch(/the change to their quote is ours/);
  });

  // Intent: the founder's rule, the desk asks "once, in one line": a later message gets its own line.
  it('does not let the lead ask the update question again on a later message', async () => {
    const waiting = leadCase({
      ...quotedWithAddedWork(0),
      quote: {
        ref: 'q-1',
        status: 'sent',
        link: 'open',
        change: 'confirm',
        updatePending: true,
        updateAskedBefore: true,
      },
    });
    const again = await runLeadTool(
      'send_message',
      { text: UPDATE_ASK, template: null },
      ALL,
      toolContext(waiting),
    );
    expect(again.refused).toMatch(/already asked them whether to update/);
    const answer = await runLeadTool(
      'send_message',
      { text: 'Parking on the street is fine.', template: null },
      ALL,
      toolContext(waiting),
    );
    expect(answer.refused).toBeUndefined();
    expect(quoteLinkLines(waiting).join('\n')).toMatch(/already asked them[\s\S]*do not ask it again/i);
  });

  // Intent: HAO-855 review, "once" holds for a vague re-ask and the refusals tell the lead the truth.
  it('refuses a vague re-ask and words the stand-and-limit refusals for an update already asked once', async () => {
    const asked = (updateAskedBefore: boolean) =>
      leadCase({
        ...quotedWithAddedWork(2),
        quote: {
          ref: 'q-1',
          status: 'sent',
          link: 'open',
          change: 'confirm',
          updatePending: true,
          updateAskedBefore,
        },
      });
    const sendTo = (text: string, updateAskedBefore: boolean) =>
      runLeadTool('send_message', { text, template: null }, ALL, toolContext(asked(updateAskedBefore)));
    // A re-ask that does not name the quote is caught by the vague check, not the explicit one.
    const vagueText = 'Shall we update it to include the mirror?';
    expect((await sendTo(vagueText, true)).refused).toMatch(
      /asks again whether to change their quote.*do not ask it again/,
    );
    expect((await sendTo(vagueText, false)).refused).toMatch(
      /does not name their quote: ask in so many words/,
    );
    const stands = 'Your quote stays as it is.';
    const standsAsked = (await sendTo(stands, true)).refused;
    expect(standsAsked).toMatch(/already asked whether to update it: do not ask again/);
    expect(standsAsked).not.toMatch(/Ask once/);
    expect((await sendTo(stands, false)).refused).toMatch(/Ask once whether to update/);
    const limitText = 'How wide is the grass area?';
    const limitAsked = (await sendTo(limitText, true)).refused;
    expect(limitAsked).toMatch(/update question is already asked and waits/);
    expect(limitAsked).not.toMatch(/Ask only whether to update/);
    expect((await sendTo(limitText, false)).refused).toMatch(/Ask only whether to update their quote/);
  });
});
