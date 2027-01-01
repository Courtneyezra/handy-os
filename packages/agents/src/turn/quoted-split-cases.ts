/**
 * Quoted, scoping and booked cases with invented people, for the quoted split's tests and its
 * input measurement. Each is a turn the desk could meet after the quote has gone.
 */
import type { LeadCase } from '../tools/lead/types';
import { leadCase, thread } from '../tools/lead/test-case';

export const quotedCases = (): Record<string, LeadCase> => ({
  scoping: leadCase(),
  link_question: leadCase({
    state: 'quoted',
    jobId: '00000000-0000-4000-8000-0000000000a1',
    thread: thread(
      ['customer', 'My kitchen tap drips all the time. NG9 2AB'],
      ['agent', 'Thanks, we will get that priced up.'],
      ['agent', 'Your quote is ready: https://handy.example/q/abc'],
      ['customer', 'What does the second line on my quote cover?'],
    ),
    brief: {
      category: 'plumbing_taps',
      fields: { job_type: { value: 'repair dripping tap', confidence: 0.95, evidence: 1 } },
      questions: [],
    },
    quote: { ref: 'Q-1001', status: 'sent', link: 'open' },
    questionsAsked: 2,
  }),
  staff_promise: leadCase({
    state: 'quoted',
    thread: thread(
      ['customer', 'Can you fix a leaking radiator valve? NG5 1AA'],
      ['ben', 'We will bring a spare valve, no extra charge for that.'],
      ['agent', 'Your quote is ready: https://handy.example/q/xyz'],
      ['customer', 'Will you bring the valve like Ben said?'],
    ),
    brief: {
      category: 'heating',
      fields: {},
      notes: { staff_promise: { value: 'spare valve brought at no charge', confidence: 0.9, evidence: 2 } },
      questions: [],
    },
    quote: { ref: 'Q-1002', status: 'sent', link: 'open' },
  }),
  unproven: leadCase({
    state: 'quoted',
    identity: { proven: false },
    thread: thread(['customer', 'Can you tell me what my quote came to?']),
    quote: { ref: 'Q-1003', status: 'sent', link: 'open' },
  }),
  repricing: leadCase({
    state: 'quoted',
    thread: thread(
      ['customer', 'Fit a shelf please. NG7 3CD'],
      ['agent', 'Your quote is ready: https://handy.example/q/s1'],
      ['customer', 'Actually two shelves, can you update it?'],
    ),
    quote: { ref: 'Q-1004', status: 'sent', link: 'repricing', change: 'confirm', updatePending: true },
  }),
  lookalike_notes: leadCase({
    state: 'quoted',
    thread: thread(['customer', 'Is the valve included?']),
    brief: {
      category: 'heating',
      fields: {},
      notes: {
        staff_promise: { value: 'valve brought at no charge', confidence: 0.9, evidence: 1 },
        staff_promise_extra: { value: 'lookalike key', confidence: 0.9, evidence: 1 },
        not_staff_promise: { value: 'customer wish', confidence: 0.9, evidence: 1 },
      },
      questions: [],
    },
    quote: { ref: 'Q-1006', status: 'sent', link: 'open' },
  }),
  photo_offer_complaint: leadCase({
    state: 'quoted',
    thread: [
      {
        n: 1,
        from: 'customer',
        text: 'The tap you fitted still drips',
        at: null,
        media: [{ id: 'img-77', kind: 'image', description: 'a dripping tap' }],
      },
    ],
    offer: { name: 'Christmas offer', contact: true },
    complaintCarded: true,
    quote: { ref: 'Q-1007', status: 'sent', link: 'open' },
  }),
  booked: leadCase({
    state: 'booked',
    thread: thread(['customer', 'What time is the handyman coming tomorrow?']),
    quote: { ref: 'Q-1005', status: 'accepted', link: 'accepted' },
  }),
});
