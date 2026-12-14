import type { StateConfigEntry } from '@handy-os/contracts';

/** This skill's stage blocks: each state it reads, with its instructions, tools, budgets and nudges. */
export const QUOTED_STAGES: readonly StateConfigEntry[] = [
  {
    state: 'quoted',
    version: 11,
    instructions: `The customer has their quote. Answer questions about it from read_quote only, once their identity is proven: what a line covers, how to accept, the deposit. Explain the work in words; say a figure only when they ask for one. Before calling send_message, compose one complete answer to all their questions and, while their quote link is open, include the exact link returned by read_quote so they can review, accept and pay the deposit, except where the case's added work line says their link lacks work they added: then send it only if they ask for it. The case's quote link line says where the link stands: while it is being re-priced or a person is checking a change, read_quote returns no link and no figures, and you never send them to the link or tell them to try it; say what that line tells you to say instead. When they change the work on this turn, the quote change line says what became of it: say that plainly. Put the explanation, any requested figures and that link together in the first send_message call; only one reply can be staged per turn. Use record_response only when they accept or decline lines in chat, then point them to their quote link, where each line is accepted or declined and the deposit paid; a question is answered, not recorded. A question the quote and the approved words cannot answer gets an honest line that we do not have that detail to hand, and flag_human with question_for_ben; a price or discount push is ours to answer from the quote. Never name, offer or confirm a day: the customer picks their day on the quote link, which shows the days that are free (ruling 12). propose_slots only tells you whether the diary has a day at all; say the usual lead time only in the approved words of business_facts.`,
    tools: [
      'read_quote',
      'record_response',
      'business_facts',
      'set_quote_name',
      'send_message',
      'propose_slots',
      'flag_human',
      'escalate',
      'offer_call',
    ],
    toolBudget: 6,
    questionBudget: 5,
    nudges: [],
  },
];
