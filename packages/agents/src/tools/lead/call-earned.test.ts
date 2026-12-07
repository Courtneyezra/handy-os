/**
 * Ruling 289 (the captain, 7 Dec 2026, HAO-665 option A): the desk offers a call unprompted only
 * when the chat cannot get what the price needs, and never once a photo or video is in.
 */
import { describe, expect, it } from 'vitest';
import { LEAD_TOOLS } from '@handy-os/contracts';
import { nextStep } from '../../turn/next-step';
import { runLeadTool } from './index';
import { configFor, leadCase, thread, toolContext } from './test-case';
import { callDue } from './tools';
import type { LeadCase, LeadMedia, LeadMessage } from './types';

const job = (value: string) => ({ value, confidence: 0.9, evidence: 1 });
const video: LeadMedia = { id: 'm1', kind: 'video', description: 'a wall with a shelf marked out' };
const withVideoAsk: [LeadMessage['from'], string] = [
  'agent',
  'If you can send a quick video of the wall, talking us through it, that helps us price it.',
];

/** The case of the production enquiry that was offered a call: three fitting jobs, the items supplied. */
const fittings = (over: Partial<LeadCase> = {}) =>
  leadCase({
    callFirst: true,
    brief: {
      category: 'odd_jobs',
      fields: { job_type: job('fit shelves; hang mirror; fit curtain poles') },
      questions: [],
    },
    thread: thread(
      ['customer', 'Hi, could you hang some shelves, a mirror and two curtain poles?'],
      ['agent', 'Who supplies the shelves, mirror and poles?'],
      ['customer', 'I have everything'],
    ),
    ...over,
  });

const step = (c: LeadCase) => nextStep(c, 'inbound', configFor('chat_scoping'));
const offer = (c: LeadCase) => runLeadTool('offer_call', { when: 'now' }, LEAD_TOOLS, toolContext(c));

describe('the call offer (ruling 289)', () => {
  it('asks for the video, not a call, on three fitting jobs with the items supplied, and refuses offer_call', async () => {
    const c = fittings();
    expect(callDue(c)).toBe(false);
    expect(step(c)?.kind).toBe('ask_video');
    expect((await offer(c)).refused).toMatch(/ruling 289/);
  });

  it('offers none after a video, whatever the job, and goes on to scoping', async () => {
    const c = leadCase({
      callFirst: true,
      brief: { category: 'odd_jobs', fields: { job_type: job('repair handle; fit shelves') }, questions: [] },
      thread: [
        ...thread(
          ['customer', 'The door handle has come loose'],
          ['agent', 'Is it the outside handle?'],
          withVideoAsk,
        ),
        { n: 4, from: 'customer', text: 'Here you go', at: null, media: [video] },
      ],
    });
    expect(callDue(c)).toBe(false);
    expect(step(c)?.kind).not.toBe('offer_call');
    expect((await offer(c)).refused).toMatch(/ruling 289/);
  });

  it('is due when the customer says the job is hard to explain, before any video', async () => {
    const c = fittings({
      thread: thread(
        ['customer', "It's a few jobs on the stairs and it's hard to explain in writing"],
        ['agent', 'Which jobs are they?'],
        ['customer', 'Honestly easier to explain over the phone'],
      ),
    });
    expect(callDue(c)).toBe(true);
    expect(step(c)).toEqual({ kind: 'offer_call' });
    expect((await offer(c)).refused).toBeUndefined();
  });

  it('is due, in working hours, when the job is still unnamed after a question and a video ask', async () => {
    const unnamed = (workingHours: boolean) =>
      leadCase({
        callFirst: true,
        workingHours,
        brief: { category: null, fields: {}, questions: [] },
        thread: thread(
          ['customer', 'Something is wrong in the kitchen'],
          ['agent', 'What is it doing?'],
          ['customer', 'Not sure, just wrong'],
          withVideoAsk,
          ['customer', 'No video, can you just give me a price?'],
        ),
      });
    expect(callDue(unnamed(true))).toBe(true);
    expect(callDue(unnamed(false))).toBe(false);
  });

  it('still offers a call to a customer who asks, after sending a video', async () => {
    const c = leadCase({
      callFirst: true,
      brief: { category: 'odd_jobs', fields: { job_type: job('fit shelves') }, questions: [] },
      thread: [
        ...thread(['customer', 'Fit a shelf please'], withVideoAsk),
        { n: 3, from: 'customer', text: 'Video sent. Can you give me a ring?', at: null, media: [video] },
      ],
    });
    expect((await offer(c)).refused).toBeUndefined();
  });
});
