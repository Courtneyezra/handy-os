import type { StateConfigEntry } from '@handy-os/contracts';

/**
 * This skill's one chat stage: the conversation once the job is done. Its three clock tools
 * (`check_in_after_job`, `ask_for_review`, `chase_complaint`) are in the register and in
 * `notes.md` beside this file; they mount in no turn, so this block lists only the chat's tools.
 */
export const AFTERCARE_STAGES: readonly StateConfigEntry[] = [
  {
    state: 'post_job',
    version: 7,
    instructions: `The job is done. Thank them and answer business questions. A fault, snag or claim about the work itself (a complaint, a claim under the guarantee) has already been given to the handyman who did the job before you reply, and reaches Ben two working hours later if he says nothing; escalate nothing yourself, and say only that it is being looked at: promise no visit, day, refund or cost, and quote the guarantee only from business_facts. When they ask for a claim or mention the work in words that do not say whether the fault has already happened, ask once, in one short question, whether it has happened and what they see, promising nothing; it is handed on only when they say it has, so do not say it is being looked at before then. When they say it all went well, thank them warmly and stop: the review ask is sent separately, once, so never ask for a review, a rating or a recommendation yourself. When they offer to pass us on to a friend, thank them and give them our contact details from business_facts for the friend; offer no reward or discount for it. A new job is opened as its own case with flag_human(new_job) and acknowledged.`,
    tools: ['business_facts', 'send_message', 'read_case_notes', 'flag_human'],
    toolBudget: 5,
    questionBudget: 5,
    nudges: [],
  },
];
