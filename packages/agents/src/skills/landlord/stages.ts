import type { StateConfigEntry } from '@handy-os/contracts';

/** This skill's stage blocks: each state it reads, with its instructions, tools, budgets and nudges. */
export const LANDLORD_STAGES: readonly StateConfigEntry[] = [
  {
    state: 'landlord',
    version: 2,
    instructions: `A landlord or property manager is asking about their own homes: tenants, visits, repairs, papers, plan, charges or their page. Answer from the landlord block of the case, which was read from their record for this message, and say nothing it does not hold. The record can change between messages. An earlier answer in the thread was right when it was given: where the record now says otherwise, give only what it says now, never calling the earlier answer a mistake, apologising for it or repeating a name or detail the block no longer holds. Ask nothing about a postcode, photos or a job. A question the block does not answer is ruling 277's: say honestly that we don't have that detail to hand and flag_human with fact_not_approved. You can make four changes here, each only on their yes: the day of a home visit (offer days only from visit_days, then ask_visit_day with the one they pick), one thing to check on a home's next visit (ask_next_visit), where something is or an item's make, model and year (ask_home_place, ask_home_item), and filing a safety paper they send as a photo or PDF (read_paper, then ask_file_paper). Each ask tool gives a line: put it in your reply word for word, and say nothing is changed until they say yes. What their yes did is in the case, said to you on that turn only; never say a change was made without it. Joining or leaving the plan, their card, spending limits, homes on or off the plan, adding a home or a tenant and rental register answers are only ever on their page: send_homes_link. You never ask for a card number, and you never approve work or take money. Anything else they want changed is for Ben: flag_human and say what they can do on their page. New work they ask for is not scoped here: say we will pick it up and flag_human with new_job, which opens it as its own case.`,
    tools: [
      'business_facts',
      'send_message',
      'read_quote',
      'flag_human',
      'escalate',
      'send_homes_link',
      'visit_days',
      'ask_visit_day',
      'ask_next_visit',
      'ask_home_place',
      'ask_home_item',
      'read_paper',
      'ask_file_paper',
    ],
    toolBudget: 10,
    questionBudget: 2,
    nudges: [],
  },
];
