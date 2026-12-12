import type { TemplateQuickReplyButton, TemplateUrlButton, TemplateVariableKind } from './approved-templates';

/**
 * The proposed utility copy of each notice a landlord is told of, for a number proven on WhatsApp
 * whose 24-hour window has shut (`PROPOSED_TEMPLATES`). Each is the notice's fixed words
 * (`LANDLORD_NOTICES` in @handy-os/comms) with the link moved to a button, because Meta refuses a
 * variable at the end of a body and a link is best opened from a button. A change to the words takes
 * a new name: Meta approves the words, and the old approval must not send the new ones.
 */
export const LANDLORD_BOOKED_TEMPLATE = 'landlord_repair_booked_v1';
export const LANDLORD_BOOKED_PAID_TEMPLATE = 'landlord_booked_paid_v1';
export const LANDLORD_VISIT_DAY_TEMPLATE = 'landlord_visit_day_v1';
export const LANDLORD_FINISHED_TEMPLATE = 'landlord_repair_finished_v1';
export const LANDLORD_REMINDER_TEMPLATE = 'landlord_price_reminder_v1';
export const LANDLORD_EMERGENCY_TEMPLATE = 'landlord_emergency_v1';
export const LANDLORD_HOME_CHECK_BOOKED_TEMPLATE = 'landlord_home_check_booked_v1';
export const LANDLORD_HOME_CHECK_REPORT_TEMPLATE = 'landlord_home_check_report_v1';
export const LANDLORD_PLAN_TEMPLATES = {
  joined: 'landlord_plan_joined_v1',
  payment_failed: 'landlord_plan_payment_failed_v1',
  payment_gave_up: 'landlord_plan_payment_gave_up_v1',
  reminder: 'landlord_plan_reminder_v2',
  ended: 'landlord_plan_ended_v1',
  ended_owing: 'landlord_plan_ended_owing_v1',
  terms_change: 'landlord_plan_terms_change_v2',
} as const;

interface Copy {
  body: string;
  category: 'utility';
  variables: Readonly<Record<string, TemplateVariableKind>>;
  buttons?: readonly (TemplateUrlButton | TemplateQuickReplyButton)[];
}

const PLAN_BUTTON = [{ type: 'url', text: 'See your plan', url: '{origin}/my-homes/plan' }] as const;
const planCopy = (body: string): Copy => ({
  body,
  category: 'utility',
  variables: { '1': 'name' },
  buttons: PLAN_BUTTON,
});

export const LANDLORD_NOTICE_COPY: Readonly<Record<string, Copy>> = {
  [LANDLORD_BOOKED_TEMPLATE]: {
    body: 'Hi {{1}}, the repair your tenant reported was within your limit, so we have booked it and taken the {{2}} deposit from your saved card. See the price and the booking on the link.',
    category: 'utility',
    variables: { '1': 'name', '2': 'amount', '3': 'link' },
    buttons: [{ type: 'url', text: 'See the booking', url: '{origin}/q/{{3}}' }],
  },
  [LANDLORD_BOOKED_PAID_TEMPLATE]: {
    body: "You're booked and paid. We'll arrange the visit with your tenant.",
    category: 'utility',
    variables: {},
  },
  [LANDLORD_VISIT_DAY_TEMPLATE]: {
    body: 'The repair your tenant reported is booked for {{1}}, arriving {{2}}. We will arrange the visit with your tenant.',
    category: 'utility',
    variables: { '1': 'day', '2': 'arrival' },
  },
  [LANDLORD_FINISHED_TEMPLATE]: {
    body: 'Hi {{1}}, the repair your tenant reported is finished. Open the link to see the photos, confirm the work and pay anything left.',
    category: 'utility',
    variables: { '1': 'name', '2': 'link' },
    buttons: [{ type: 'url', text: 'See the repair', url: '{origin}/q/{{2}}' }],
  },
  [LANDLORD_REMINDER_TEMPLATE]: {
    body: 'Hi {{1}}, the price for the repair your tenant reported is still waiting for your approval. Any questions, just reply here.',
    category: 'utility',
    variables: { '1': 'name', '2': 'link' },
    buttons: [{ type: 'url', text: 'See the price', url: '{origin}/q/{{2}}' }],
  },
  [LANDLORD_EMERGENCY_TEMPLATE]: {
    body: 'Hi {{1}}, your tenant at {{2}} has reported an emergency to us. They have had safety advice and we are dealing with it.',
    category: 'utility',
    variables: { '1': 'name', '2': 'address' },
  },
  [LANDLORD_HOME_CHECK_BOOKED_TEMPLATE]: {
    body: 'Hi {{1}}, this is Handy Services. The check of {{2}} is booked for {{3}}, between {{4}}. We send any tenant written notice.',
    category: 'utility',
    variables: { '1': 'name', '2': 'address', '3': 'day', '4': 'arrival' },
  },
  [LANDLORD_HOME_CHECK_REPORT_TEMPLATE]: {
    body: 'Hi {{1}}, this is Handy Services. We have checked {{2}}. Your report with photos is on the link.',
    category: 'utility',
    variables: { '1': 'name', '2': 'address', '3': 'link' },
    buttons: [{ type: 'url', text: 'See the report', url: '{origin}/visit-report/{{3}}' }],
  },
  [LANDLORD_PLAN_TEMPLATES.joined]: planCopy(
    'Hi {{1}}, you are on the Handy Services landlord plan. Your card is saved. You can cancel within 14 days for a full refund, and see or change your plan on your homes page.',
  ),
  [LANDLORD_PLAN_TEMPLATES.payment_failed]: planCopy(
    'Hi {{1}}, the monthly payment for your landlord plan did not go through. We will try again. You can change your card on your homes page. Until it is paid we will ask you before booking any repair.',
  ),
  [LANDLORD_PLAN_TEMPLATES.payment_gave_up]: planCopy(
    'Hi {{1}}, we still could not take the monthly payment for your landlord plan. Please change your card on your homes page. Someone at Handy will be in touch.',
  ),
  [LANDLORD_PLAN_TEMPLATES.reminder]: planCopy(
    'Hi {{1}}, a reminder that you pay a month for each home on your Handy Services landlord plan: the price it joined at, and £5 more for each let room after the first in a house let room by room. You can see your payments or leave on your homes page.',
  ),
  [LANDLORD_PLAN_TEMPLATES.ended]: planCopy(
    'Hi {{1}}, your Handy Services landlord plan has ended and nothing more will be taken each month. Your plan is on your homes page.',
  ),
  [LANDLORD_PLAN_TEMPLATES.terms_change]: {
    ...planCopy(
      'Hi {{1}}, your Handy Services landlord plan has new terms from {{2}}: each home keeps the price it joined at, and a house let room by room pays £5 a month more for each let room after the first. Homes already on your plan pay no room fee. You can read them, and leave before then, on your homes page.',
    ),
    variables: { '1': 'name', '2': 'day' },
  },
  [LANDLORD_PLAN_TEMPLATES.ended_owing]: planCopy(
    'Hi {{1}}, your Handy Services landlord plan has ended, but a payment that did not go through, and any month before it ended, will still be taken from your card once the failed payment is made. Nothing is taken for after it ended. You can change your card on your homes page.',
  ),
};
