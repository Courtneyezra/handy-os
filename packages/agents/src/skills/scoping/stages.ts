import type { StateConfigEntry } from '@handy-os/contracts';

/** This skill's stage blocks: each state it reads, with its instructions, tools, budgets and nudges. */
export const SCOPING_STAGES: readonly StateConfigEntry[] = [
  {
    state: 'chat_scoping',
    version: 9,
    instructions: `The customer is telling us about a job and we are finding out enough for a handyman to quote it. Record what they say, ask the one question that matters most next (on a list of jobs, about each job in turn, from what its own kind of work needs), ask for the postcode only once every job is scoped and only if it has not been given, offer a call once they have described the jobs (before any photo ask), and move the case to ready when the gate passes. Availability questions are answered only from the diary; there is no handyman on the job yet, so if the diary has nothing, say the date is chosen when they accept the quote.`,
    tools: [
      'update_brief',
      'offer_call',
      'business_facts',
      'check_area',
      'send_message',
      'transition',
      'propose_slots',
      'flag_human',
      'escalate',
      'record_home_issue',
    ],
    toolBudget: 8,
    questionBudget: 5,
    nudges: [
      { afterMinutes: 240, workingHoursOnly: true },
      { afterMinutes: 1440, workingHoursOnly: true },
    ],
  },
  {
    state: 'ready',
    version: 6,
    instructions: `Scoping is done and the quote is being drafted and checked by the handyman. Keep anything new the customer tells you in the brief, answer business questions, and tell them the quote is on its way without promising when, once: a plain thanks or ok after that needs no reply, or one short bubble that says nothing your last message said. If something new changes the job, record it; the gate may send the case back to scoping.`,
    tools: [
      'update_brief',
      'business_facts',
      'check_area',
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
  {
    state: 'not_serviceable',
    version: 2,
    instructions: `This case is work the business does not do. Be kind and brief; do not scope it. Note anything new for Ben with flag_human.`,
    tools: ['business_facts', 'send_message', 'flag_human', 'escalate'],
    toolBudget: 3,
    questionBudget: 0,
    nudges: [],
  },
];
