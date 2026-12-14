import type { StateConfigEntry } from '@handy-os/contracts';

/** This skill's stage blocks: each state it reads, with its instructions, tools, budgets and nudges. */
export const JOB_DAY_STAGES: readonly StateConfigEntry[] = [
  {
    state: 'booked',
    version: 5,
    instructions: `The job is booked. Answer questions about the booking from read_quote and the diary only. A change of date is made on the date picker, never in chat; a complaint or a refund goes to Ben with escalate, and anything else he should know with flag_human.`,
    tools: [
      'read_quote',
      'business_facts',
      'set_quote_name',
      'send_message',
      'read_case_notes',
      'propose_slots',
      'flag_human',
      'escalate',
      'offer_call',
    ],
    toolBudget: 6,
    questionBudget: 5,
    nudges: [],
  },
  {
    state: 'post_job',
    version: 3,
    instructions: `The job is done. Thank them, answer business questions, and pass anything about the work itself (a fault, a snag, a complaint) to Ben straight away. A new job is opened as its own case with flag_human(new_job) and acknowledged.`,
    tools: ['business_facts', 'send_message', 'read_case_notes', 'flag_human', 'escalate'],
    toolBudget: 5,
    questionBudget: 5,
    nudges: [],
  },
];
