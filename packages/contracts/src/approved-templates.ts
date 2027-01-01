import { CANCELLATION_PERIOD_WORDS } from './api';
import { LANDLORD_NOTICE_COPY } from './landlord-notice-templates';
import { TEAM_TEMPLATE_COPY } from './team';
/** Approved Twilio Content API text templates, verified 8 October 2026.
 * Business settings override ContentSids; sample personal values are deliberately excluded.
 */
/**
 * What a numbered variable holds. A missing name, job or time reads as a neutral word ("there",
 * "your job", "shortly"); a missing link, handyman, visit day, arrival window, list of working
 * days, amount, list of papers, count or tally of feedback refuses the send,
 * because there is no honest stand-in for any of them.
 */
export type TemplateVariableKind =
  | 'name'
  | 'job'
  | 'link'
  | 'time'
  | 'handyman'
  | 'day'
  | 'arrival'
  | 'days'
  | 'landlord'
  | 'address'
  | 'amount'
  | 'papers'
  | 'count'
  | 'feedback';

export interface ApprovedTemplate {
  id: string;
  body: string;
  category: 'utility' | 'marketing';
  variables: Readonly<Record<string, TemplateVariableKind>>;
}
export const APPROVED_TEMPLATES: Readonly<Record<string, ApprovedTemplate>> = {
  enquiry_followup_optin_v1: {
    id: 'HX0211a553e6371e9d1bfed3ab477096a0',
    body: "Hi {{1}}, it's Handy Services. You got in touch about {{2}} and we have not heard back since. If you still want it doing, reply here and we will pick it up where we left off. If not, no problem at all. Reply STOP and we will not message you again.",
    category: 'marketing',
    variables: {
      '1': 'name',
      '2': 'job',
    },
  },
  desk_owner_escalation_v1: {
    id: 'HXce1c7543d53519d0b0fe71ec54389676',
    body: 'Hi {{1}}, a customer thread has been waiting on Ben and he has not picked it up: {{2}}. It needs a look.',
    category: 'utility',
    variables: {
      '1': 'name',
      '2': 'job',
    },
  },
  desk_approver_chase_v1: {
    id: 'HX322c9997d5ac1f4608f9c5e5915ded80',
    body: 'Hi {{1}}, a customer thread is waiting on you: {{2}}. Open the desk to pick it up.',
    category: 'utility',
    variables: {
      '1': 'name',
      '2': 'job',
    },
  },
  web_enquiry_ack_no_call_v1: {
    id: 'HXaefffe1e90087c478bb49baf5aa4b1ea',
    body: 'Hi {{1}}, thanks for getting in touch. We got your message: "{{2}}". Reply here with anything else that helps and we will price it up for you.',
    category: 'utility',
    variables: {
      '1': 'name',
      '2': 'job',
    },
  },
  answer_ready_reopen_v1: {
    id: 'HXddd8effcd5aaae42aceb4df1320107ec',
    body: 'Hi {{1}}, you asked us about {{2}} and we have an answer for you. Reply to this message and we will send it straight over.',
    category: 'utility',
    variables: {
      '1': 'name',
      '2': 'job',
    },
  },
  quote_accepted_ack_v1: {
    id: 'HXb3370b4b0e19ddc537f777b48ffb5cfb',
    body: 'Hi {{1}}, thanks for accepting your quote for {{2}}. It has come through to us and everything you agreed is on the quote page. If there is anything you want to ask or add, just reply to this message.',
    category: 'utility',
    variables: {
      '1': 'name',
      '2': 'job',
    },
  },
  post_call_followup_v1: {
    id: 'HX46de2b9c0399f5bd227b0c3b9cd1f7bf',
    body: 'Hi {{1}}, good to speak just now about {{2}}. Whenever you get a chance, send over the photos we talked about and we will get your price to you. Just reply to this message.',
    category: 'utility',
    variables: {
      '1': 'name',
      '2': 'job',
    },
  },
  holding_line_v1: {
    id: 'HX1c733d68035a5fe3c15b90936f80ec8f',
    body: "Hi {{1}}, thanks for your message, we've got it. Just looking at it now, we'll come back to you shortly.",
    category: 'utility',
    variables: {
      '1': 'name',
    },
  },
  video_request: {
    id: 'HX0bb3c97f020a3128299604285563c03b',
    body: 'Hi {{1}}, thanks for getting in touch! To give you an accurate quote, could you send us a quick video of the job? Just show us the area and tell us what needs doing. Thanks!',
    category: 'utility',
    variables: {
      '1': 'name',
    },
  },
  '1_contact_generic': {
    id: 'HXdf807df29874e3249521eb735e21e1cc',
    body: 'Hi {{1}}, as discussed, please send us a video of {{2}}. This helps us see exactly what is needed to give you an accurate price.',
    category: 'utility',
    variables: {
      '1': 'name',
      '2': 'job',
    },
  },
  web_enquiry_ack_context: {
    id: 'HXaefffe1e90087c478bb49baf5aa4b1ea',
    body: 'Hi {{1}}, thanks for getting in touch. We got your message: "{{2}}". Reply here with anything else that helps and we will price it up for you.',
    category: 'utility',
    variables: {
      '1': 'name',
      '2': 'job',
    },
  },
  call_request: {
    id: 'HX58929b19efb9408623305a3310d9c617',
    body: 'Hi {{1}}, thanks for getting in touch. Is it OK if we give you a quick call to run through what you need? Or just reply here with the details and we will price it up.',
    category: 'marketing',
    variables: {
      '1': 'name',
    },
  },
  missed_call_ack: {
    id: 'HX0ae187172810e78213fcfecf536ca972',
    body: 'Hi {{1}}, sorry we missed your call. Tell us what needs doing and we will price it up for you, or we will try you again shortly.',
    category: 'marketing',
    variables: {
      '1': 'name',
    },
  },
  postcode_request: {
    id: 'HXa461f67dd49ca8fa89d2935485f42c81',
    body: 'Hi {{1}}, we are nearly ready to price your job. What is the postcode? Just so we can quote it properly and get the right person out.',
    category: 'utility',
    variables: {
      '1': 'name',
    },
  },
  quote_followup_link: {
    id: 'HX9e37d384b219ab8a865d559a4ec8eeef',
    body: 'Hi {{1}}, your quote for {{2}} is still live. Everything is on the link, itemised price and booking: {{3}}. Any questions, just reply here.',
    category: 'marketing',
    variables: {
      '1': 'name',
      '2': 'job',
      '3': 'link',
    },
  },
  missed_enquiry_revival: {
    id: 'HXeab4aed21d0a6cebbd76bb41d9cea861',
    body: 'Hi {{1}}, you messaged us about a job a while back and never heard anything back. Sorry about that. Still need it doing? Reply here and we will sort you a fixed price. Reply STOP to opt out.',
    category: 'marketing',
    variables: {
      '1': 'name',
    },
  },
  quote_ready_link: {
    id: 'HXe181e8dc98db5977824e58d7190b7af1',
    body: 'Hi {{1}}, your quote is ready. Everything is on the link, the itemised price and the booking: {{2}}. Any questions, just reply here.',
    category: 'utility',
    variables: {
      '1': 'name',
      '2': 'link',
    },
  },
  first: {
    id: 'HX7602b82f69c81dfc12cb80afb39caf68',
    body: 'Hey \ud83d\udc4b,\n\nAs discussed, please send us a quick video!\n\n- Show us everything and tell us exactly whats needed ',
    category: 'marketing',
    variables: {},
  },
};
export const APPROVED_TEMPLATE_SETTING = 'comms.approved_templates';
export const CONTENT_SID = /^HX[0-9a-f]{32}$/i;

/** Proposed utility copy. It has no default SID and cannot send until approval is configured. */
export const HANDYMAN_NOTICE_COPY = {
  body: 'Handy Services job update: {{1}}\nJob: {{2}}\nArea: {{3}}\nOpen the job in your app: {{4}}\nView the details in your Handy Services app.',
  category: 'utility',
  variables: { '1': 'job', '2': 'job', '3': 'job', '4': 'link' },
} as const;

/**
 * The proposed utility copy of a handyman's alert to a paid job on the Feed that he can claim
 * (customer picks; `PROPOSED_TEMPLATES`). Sent by `system.handyman_notice`.
 */
export const PICKS_JOB_ALERT_TEMPLATE = 'picks_job_alert_v1';

/** The proposed utility copy of the quote wait's one update, for a shut window (`PROPOSED_TEMPLATES`). */
export const QUOTE_WAIT_UPDATE_TEMPLATE = 'quote_wait_update_v1';

/** The proposed utility copy for a customer whose call did not reach their handyman (`PROPOSED_TEMPLATES`). */
export const HANDYMAN_MISSED_CALL_TEMPLATE = 'handyman_missed_call_v1';
/** A missed inbound call's utility copy: v2 in Ben's voice until v3, in the business's "we", is approved. */
export const MISSED_CALL_TEMPLATE_V2 = 'missed_call_utility_v2';
export const MISSED_CALL_TEMPLATE_V3 = 'missed_call_utility_v3';
/** The proposed utility copy for a customer who did not answer Ben's call (`PROPOSED_TEMPLATES`). */
export const BEN_MISSED_YOU_TEMPLATE = 'ben_missed_you_v3';
/** The proposed utility copy of a handyman's sign-in invitation (`PROPOSED_TEMPLATES`). */
export const HANDYMAN_INVITATION_TEMPLATE = 'handyman_invitation_v1';

/** The proposed utility copy of a new tenant's welcome (`PROPOSED_TEMPLATES`). */
export const TENANT_WELCOME_TEMPLATE = 'tenant_welcome_v1';

/** The proposed utility copy of a tenant's repair price to the landlord, for a shut window (`PROPOSED_TEMPLATES`). */
export const LANDLORD_PRICE_TEMPLATE = 'landlord_repair_price_v1';

/**
 * A landlord's private link: fixed copy, by text, or on WhatsApp in an open window when they ask.
 * {{1}} their first name, {{2}} the link.
 */
export const LANDLORD_LINK_WORDS =
  'Hi {{1}}, this is Handy Services. Add your homes and tenants here: {{2}}\nThe link works for 30 days.';

/**
 * The replies to a landlord's join message, sent in the WhatsApp window it opened. {{1}} their first
 * name, {{2}} the link.
 */
export const LANDLORD_JOINED_WORDS =
  'Hi {{1}}, your number is confirmed. The page you started on carries on by itself. Your private page is also here: {{2}}\nThe link works for 30 days.';
export const LANDLORD_JOIN_LATE_WORDS =
  'That code no longer works. Go back to the page and press Send again for a new one.';

/**
 * The texts about a home visit: fixed copy, by text only. The notice is the tenant's written notice
 * of a visit. {{1}} the first name, {{2}} the home, {{3}} the day, {{4}} the hours or the link.
 */
export const HOME_VISIT_NOTICE_WORDS =
  'Hi {{1}}, this is Handy Services. We will visit {{2}} on {{3}}, between {{4}}, to check the home for your landlord. We film the rooms, never the people. If that does not suit, reply to this message.';
export const HOME_VISIT_OFF_WORDS =
  'Hi {{1}}, this is Handy Services. Our visit to {{2}} on {{3}} is off. We will write again with any new day.';
export const HOME_VISIT_BOOKED_WORDS =
  'Hi {{1}}, this is Handy Services. The check of {{2}} is booked for {{3}}, between {{4}}. We send any tenant written notice.';
export const HOME_VISIT_REPORT_WORDS =
  'Hi {{1}}, this is Handy Services. We have checked {{2}}. Your report with photos: {{3}}';
/**
 * A tenant's word that the visit is running late. {{2}} the handyman, {{3}} how late, and {{4}} the
 * new arrival time.
 */
export const HOME_VISIT_LATE_WORDS =
  'Hi {{1}}, {{2}} is running about {{3}} late today. Your new arrival time for the home check is {{4}}. Sorry for the wait.';
export const HOME_VISIT_LATE_NO_FIT_WORDS =
  'Hi {{1}}, {{2}} is running about {{3}} late today and may not be able to fit the home check in. Handy will be in touch about it.';

/**
 * A customer's word that Handy has cancelled their job before its work started: fixed copy, by text
 * only. {{1}} the job ("your booking for Fix the tap", or "the visit for Fix the tap" to a tenant),
 * then its booked day when it had one, then what the refund gives back (the quote page's Handy
 * Guarantee): everything the payer paid, or the rest of it once earlier refunds gave some back. With
 * nothing left to give back, the money is not mentioned. A tenant, who never pays, is never sent the
 * refund's words.
 */
export const JOB_CANCELLED_WORDS = {
  booked: "We're sorry: we have had to cancel {{1}} on {{2}}.",
  unbooked: "We're sorry: we have had to cancel {{1}}.",
  bookedRefund:
    "We're sorry: we have had to cancel {{1}} on {{2}}. As the Handy Guarantee promises, we are refunding everything you paid, {{3}}, to the card you paid with. It can take 5 to 10 working days to reach you.",
  unbookedRefund:
    "We're sorry: we have had to cancel {{1}}. As the Handy Guarantee promises, we are refunding everything you paid, {{2}}, to the card you paid with. It can take 5 to 10 working days to reach you.",
  bookedRefundRest:
    "We're sorry: we have had to cancel {{1}} on {{2}}. As the Handy Guarantee promises, we are refunding the rest of what you paid, {{3}}, to the card you paid with. It can take 5 to 10 working days to reach you.",
  unbookedRefundRest:
    "We're sorry: we have had to cancel {{1}}. As the Handy Guarantee promises, we are refunding the rest of what you paid, {{2}}, to the card you paid with. It can take 5 to 10 working days to reach you.",
} as const;

/**
 * What a tenant is told of a request they asked their landlord for: that the landlord has put it on
 * the next home visit, and that it is done. Fixed copy, by text only. {{1}} the first name and {{2}}
 * what they asked for, in their words.
 */
export const HOME_WISH_PLANNED_WORDS =
  'Hi {{1}}, this is Handy Services. Your landlord has put "{{2}}" on the next home visit. We will do it then if it fits, and write when it is done.';
export const HOME_WISH_DONE_WORDS =
  'Hi {{1}}, this is Handy Services. "{{2}}" was done on the home visit. Thank you for telling us.';

/** The proposed utility copy of the quote-ready message, for a shut window (`PROPOSED_TEMPLATES`). */
export const QUOTE_READY_TEMPLATE = 'quote_ready_picks_v3';

/** Retired: the copy of a handyman's price arriving (`PROPOSED_TEMPLATES`). */
export const PRICE_ARRIVED_TEMPLATE = 'handyman_price_arrived_v1';
/** The call-aware video ask after a call that named the job, carrying it (`PROPOSED_TEMPLATES`). */
export const VIDEO_REQUEST_JOB_TEMPLATE = 'video_request_call_v1';
/**
 * The proposed utility copy of the follow-up to a call about a quote, and to any other call that
 * needs one, for a shut window (`PROPOSED_TEMPLATES`). Inside the window the AI writes the words.
 */
export const POST_CALL_QUOTE_TEMPLATE = 'post_call_quote_v1';
export const POST_CALL_GENERAL_TEMPLATE = 'post_call_general_v1';
/**
 * The proposed utility copy of what Ben asked a customer for on a call he did not confirm the job
 * on (`PROPOSED_TEMPLATES`). The approved post-call lines promise a price, which is Handy's to
 * promise only once the job is taken.
 */
export const POST_CALL_BENS_ASK_TEMPLATE = 'post_call_bens_ask_v1';
/** The proposed utility copy of a booking's confirmation, with its day (`PROPOSED_TEMPLATES`). */
export const BOOKING_CONFIRMATION_TEMPLATE = 'booking_confirmation_v1';
/** The proposed utility copy of the reminder the day before a visit (`PROPOSED_TEMPLATES`). */
export const BOOKING_REMINDER_TEMPLATE = 'booking_reminder_v1';
export const VISIT_RUNNING_LATE_TEMPLATE = 'visit_running_late_v1';
/** The proposed utility copy asking a customer to answer a change to their booked job (`PROPOSED_TEMPLATES`). */
export const EXTRA_WORK_ASK_TEMPLATE = 'extra_work_ask_v1';
/** The proposed utility copy of a paid customer's link to pick their day (`PROPOSED_TEMPLATES`). */
export const PICK_DAY_TEMPLATE = 'pick_day_ask_v1';

/** The proposed utility copy of the alarm to the owner and Ben that the model credit is low (`PROPOSED_TEMPLATES`). */
export const CREDIT_ALARM_TEMPLATE = 'credit_alarm_v2';
/** The proposed utility copy of the alarm that a prepaid Twilio or Deepgram balance is low (`PROPOSED_TEMPLATES`). */
export const SERVICE_BALANCE_ALARM_TEMPLATE = 'service_balance_alarm_v1';

/**
 * The proposed utility copy of the weekly question to a handyman about his usual working days
 * (`PROPOSED_TEMPLATES`), with its one-tap Yes. Sent by `system.handyman_notice`.
 */
export const WEEK_CONFIRM_TEMPLATE = 'week_confirm_v1';

/**
 * The proposed utility copy asking a customer for the early-start yes when the handyman has
 * arrived and none is on record (`PROPOSED_TEMPLATES`): {{1}} her first name, {{2}} his. Its own
 * template, apart from the booking confirmation's, so Meta files it as the service message it is.
 */
export const EARLY_START_DOOR_TEMPLATE = 'early_start_door_v1';

/** The quick-reply button's words on the door ask: the words the customer's yes is given in. */
export const EARLY_START_YES_BUTTON = 'Yes, start as booked';

/** How long the handyman waits at the door for the yes before the desk is told (minutes). */
export const EARLY_START_DOOR_WAIT_MINUTES = 15;

/** A button that sends its own words back as the person's reply. */
export interface TemplateQuickReplyButton {
  type: 'quick_reply';
  text: string;
  /** What the provider reports as the button pressed. */
  id: string;
}

/**
 * A button on a template: a URL button whose address ends in one of the template's numbered
 * variables. The address up to the variable is fixed when the template is submitted to Meta.
 */
export interface TemplateUrlButton {
  type: 'url';
  text: string;
  /** The address as submitted, with the business's public site origin written `{origin}`. */
  url: string;
}

/**
 * The proposed marketing copy of the day-3 reminder to a customer who has a quote link and has not
 * booked (`PROPOSED_TEMPLATES`), sent by `system.lead_followup`.
 */
export const QUOTE_REMINDER_TEMPLATE = 'quote_reminder_day3_v1';

/**
 * Copy proposed for approval, utility unless its entry says marketing: what the call-first flow needs (WORK-PACKAGES.md WP2), and the
 * handyman's ask for photos. Like the handyman notice, each sends only once the business configures
 * its approved ContentSid in `comms.approved_templates` as `{ "approved": true, "id": "HX..." }`;
 * until then it resolves to nothing, and the missed-call flow raises a desk exception without
 * sending legacy copy, as the photo ask is held for Ben.
 *
 *   missed_call_utility_v3   a missed inbound call in the "we" voice, no promise to ring; sends once approved, in place of v2
 *   missed_call_utility_v2   a missed inbound call, named as a call (PRD requirement 4), in Ben's first person; sends until v3 is approved
 *   ben_missed_you_v3        Ben rang a lead and they did not answer, in his first person (ruling 89):
 *                            a reply or photos, never a time for a call, which the desk no longer books
 *   ben_missed_you_v2        retired: it asked them to name a time for a call
 *   handyman_missed_call_v1  the customer rang the handyman on their job and did not reach him
 *   quote_photos_request_v1  the handyman asks for photos or a video of a job he is quoting without them
 *   handyman_assigned_v1     the customer is told the first name of the handyman taking their job (ruling 276)
 *   handyman_invitation_v1   a new handyman's link to sign in to the app, sent when Ben adds him; also
 *                            the fixed copy the same invitation goes as by text
 *   quote_wait_update_v1     the one update to a customer still waiting for a handyman's price
 *   quote_ready_picks_v3     the customer's quote with an instant price is ready, in service words:
 *                            Meta filed the copy that offered the price as marketing (4 Dec 2026)
 *   handyman_price_arrived_v1 retired: nothing sends it, since no handyman prices a job
 *   video_request_call_v1    the video ask after a call that named the job, carrying it (replaces
 *                            the never-submitted video_request_job_v1)
 *   post_call_quote_v1       the follow-up to a call about a quote, for a shut window
 *   post_call_general_v1     the follow-up to any other call, for a shut window
 *   booking_confirmation_v1  the customer is booked: who is coming, the day and the arrival window
 *   booking_reminder_v1      the same, the evening before each booked day
 *   extra_work_ask_v1        a change or extra work on the booked job waits for the customer's answer
 *   pick_day_ask_v1          a paid customer with no day, whom Ben's own words cannot reach, picks one
 *   quote_reminder_day3_v1   marketing: the day-3 reminder of a quote nobody has booked
 *   early_start_door_v1      the handyman is at the door and the customer has not yet asked us to start
 *                            inside their 14 days: the one ask, with a Yes button
 *   week_confirm_v1          the weekly question to a handyman about his usual days, with a Yes button
 *   tenant_welcome_v1        a new tenant's welcome, saying their landlord sees their repair messages;
 *                            until it is approved the welcome waits, and nothing else is sent
 *   landlord_repair_price_v1 a tenant's repair price is ready for the landlord, naming the home and
 *                            the tenant's days; until it is configured the quote-ready copy goes
 *   credit_alarm_v2          the owner and Ben are told the OpenRouter credit is low, worded as an
 *                            account alert; until it is configured the alarm reaches only someone
 *                            whose window is open
 *   service_balance_alarm_v1 the owner and Ben are told the Twilio or Deepgram balance is low, worded as
 *                            an account alert like credit_alarm_v2
 *   credit_alarm_v1          retired: Meta filed it as marketing and would not deliver it (7 Dec 2026)
 *   team_paperwork_ask_v1    the team skill asks a handyman for an insurance certificate or Gas Safe
 *                            card that is missing or ending (`TEAM_TEMPLATE_COPY`)
 *   team_feedback_v1         the team skill tells a handyman his counts from his last 90 days
 *
 * Each utility line is sent only while the customer's WhatsApp window is shut: inside it, the same
 * meaning goes as free text (the call bridge: the captain, 23 Oct 2026; the photo ask: the handyman's
 * quick reply). The two booking messages and the ask about a change to a job also go by text, in the
 * same words, until their template is configured. The marketing reminder is only ever a template.
 */
export const PROPOSED_TEMPLATES: Readonly<
  Record<
    string,
    {
      body: string;
      category: 'utility' | 'marketing';
      variables: Readonly<Record<string, TemplateVariableKind>>;
      buttons?: readonly (TemplateUrlButton | TemplateQuickReplyButton)[];
    }
  >
> = {
  ...LANDLORD_NOTICE_COPY,
  ...TEAM_TEMPLATE_COPY,
  [POST_CALL_QUOTE_TEMPLATE]: {
    body: 'Hi {{1}}, thanks for calling about {{2}}. If there is anything else you want to ask or change, reply to this message and we will pick it up from there.',
    category: 'utility',
    variables: { '1': 'name', '2': 'job' },
  },
  [POST_CALL_GENERAL_TEMPLATE]: {
    body: 'Hi {{1}}, good to speak just now about {{2}}. If there is anything else you need, reply to this message and we will pick it up from there.',
    category: 'utility',
    variables: { '1': 'name', '2': 'job' },
  },
  [POST_CALL_BENS_ASK_TEMPLATE]: {
    body: 'Hi {{1}}, good to speak just now about {{2}}. Whenever you can, reply to this message with the photos or video we talked about and we will take a look.',
    category: 'utility',
    variables: { '1': 'name', '2': 'job' },
  },
  /**
   * The handyman has arrived and the customer has not yet asked us to start inside their 14 days:
   * {{1}} her first name, {{2}} his. The only ask at the door; the 14-day words are those of the
   * quote page and the confirmation. Inside the window the same words go as free text, and by text
   * they end as they do here: "Reply YES". Submitted to Meta through Twilio by the crew.
   */
  [EARLY_START_DOOR_TEMPLATE]: {
    body: `Hi {{1}}, {{2}} has arrived for your booking. ${CANCELLATION_PERIOD_WORDS} Your visit falls inside those 14 days. Reply YES to ask us to start now.`,
    category: 'utility',
    variables: { '1': 'name', '2': 'handyman' },
    buttons: [{ type: 'quick_reply', text: EARLY_START_YES_BUTTON, id: 'early_start_door' }],
  },
  [WEEK_CONFIRM_TEMPLATE]: {
    body: 'Hi {{1}}, are these still your usual working days? {{2}}. Tap Yes and customers can keep booking them. If any date is different, mark it at {{3}} first, then tap Yes.',
    category: 'utility',
    variables: { '1': 'name', '2': 'days', '3': 'link' },
    buttons: [{ type: 'quick_reply', text: 'Yes', id: 'week_confirm' }],
  },
  handy_handyman_notice: HANDYMAN_NOTICE_COPY,
  /**
   * A job on the Feed for him: {{1}} is the alert's line (a paid job up to claim on its day, or the
   * same reposted urgent), {{2}} the job's title, {{3}} the area (town and
   * outward postcode only), {{4}} the link that opens the job's post on the Feed. Never a price.
   * Inside his 24-hour window the same words go as free text. The founder submits it to Meta.
   */
  [PICKS_JOB_ALERT_TEMPLATE]: {
    body: 'Handy Services: {{1}}\nJob: {{2}}\nArea: {{3}}\nSee it on the Feed: {{4}}\nOpen the Feed in your Handy Services app for the details.',
    category: 'utility',
    variables: { '1': 'job', '2': 'job', '3': 'job', '4': 'link' },
  },
  /**
   * The customer rang the handyman on their job and did not reach him: he did not take the call, or
   * was on another (the founder, 24 Nov 2026). {{1}} is his first name, or "your handyman". It
   * promises only what is owned: he is told she rang (`customer_rang`) and the call back is his.
   * Inside the window the same words go as free text.
   */
  [HANDYMAN_MISSED_CALL_TEMPLATE]: {
    body: "Sorry, {{1}} couldn't take your call just now. They've been told you rang and will ring you back.",
    category: 'utility',
    variables: { '1': 'handyman' },
  },
  /**
   * The same call in the business's "we" voice, with no promise to ring back and no timing word
   * (rulebook X7). It replaces `missed_call_utility_v2` once Meta approves it and its id is in
   * `comms.approved_templates`; until then v2 keeps sending.
   */
  missed_call_utility_v3: {
    body: "Hi {{1}}, it's Handy Services. Sorry we missed your call just now. Reply here with what needs doing and we'll take it from there.",
    category: 'utility',
    variables: { '1': 'name' },
  },
  missed_call_utility_v2: {
    body: "Hi {{1}}, it's Ben from Handy Services. Sorry I missed your call just now. Reply here with what needs doing, or leave it with me and I'll ring you back.",
    category: 'utility',
    variables: { '1': 'name' },
  },
  /**
   * The handyman's "Ask for photos" on a quote he is checking, once the customer's WhatsApp window
   * has shut. Inside the window the same ask goes as his fixed quick reply.
   */
  quote_photos_request_v1: {
    body: "Hi {{1}}, we're pricing up {{2}} for you. Could you send us a few photos or a short video of it? Just reply to this message. If you send a video, talk us through what needs doing.",
    category: 'utility',
    variables: { '1': 'name', '2': 'job' },
  },
  /**
   * A handyman has taken the customer's job, by accepting it or by Ben placing it with him: his first
   * name, in the business's "we" voice (rulings 269 and 276). "Shortly", never "on this number": his
   * texts and calls come from the job's masked number, his WhatsApp from the business's (firstmate's
   * call for the captain, 26 Oct 2026). Inside the window the same words go as free text.
   */
  handyman_assigned_v1: {
    body: "Good news, {{1}}'s taking your job and will be in touch shortly.",
    category: 'utility',
    variables: { '1': 'handyman' },
  },
  /**
   * The one update to a customer who was told their price was on its way and has not had it yet
   * (`QUOTE_WAIT_UPDATE_LINE`). Inside the window the fixed line goes as free text; this is the same
   * meaning for a window that has shut, which is rare: the wait message answers their own message.
   */
  [QUOTE_WAIT_UPDATE_TEMPLATE]: {
    body: "Hi {{1}}, we're still working on your price for {{2}}. It's nearly there, and we'll send it over as soon as it's ready.",
    category: 'utility',
    variables: { '1': 'name', '2': 'job' },
  },
  /**
   * Ben has added a handyman: his first name and the link that signs him in to the app. The link
   * runs out after seven days (`INVITE_LIFETIME_DAYS`); Ben sends a new one after that.
   */
  [HANDYMAN_INVITATION_TEMPLATE]: {
    body: 'Hi {{1}}, Handy Services has invited you to take jobs as one of our handymen. Sign in on your phone with this link: {{2}}\nThe link works for 7 days.',
    category: 'utility',
    variables: { '1': 'name', '2': 'link' },
  },
  /**
   * The customer's quote is ready, sold at Handy's instant price (customer picks), for a window that
   * has shut. {{1}} her first name, {{2}} the job's title; the button's {{3}} is the quote link's
   * token. Never a price, never a handyman's timing (the founder, 23 Nov 2026). Inside the window the
   * longer free text goes instead (`quoteReadyWords` in @handy-os/quoting). A change to these words
   * takes a new name: Meta approves the words, and the old approval must not send the new ones.
   */
  [QUOTE_READY_TEMPLATE]: {
    body: 'Hi {{1}}, your quote for {{2}} is ready. Everything is on the link, the itemised price and the booking. Any questions, just reply here.',
    category: 'utility',
    variables: { '1': 'name', '2': 'job', '3': 'link' },
    buttons: [{ type: 'url', text: 'See your quote', url: '{origin}/q/{{3}}' }],
  },
  /**
   * Retired: it told the customer a handyman had sent a price. Nothing sends it; the copy Meta
   * approved is kept so that a message on record still reads.
   */
  [PRICE_ARRIVED_TEMPLATE]: {
    body: 'Hi {{1}}, {{2}} has sent his price for your job.',
    category: 'utility',
    variables: { '1': 'name', '2': 'handyman', '3': 'link' },
    buttons: [{ type: 'url', text: 'Compare prices', url: '{origin}/q/{{3}}' }],
  },
  /**
   * A tenant a landlord or Ben has just added: {{1}} their first name, {{2}} the landlord's or
   * manager's name, {{3}} the home. It says that the landlord sees their repair messages, which
   * they must be told. Nothing sends it unless `comms.approved_templates` names it.
   */
  [TENANT_WELCOME_TEMPLATE]: {
    body: 'Hi {{1}}, this is Handy Services. {{2}} has asked us to look after repairs at {{3}}. When something needs fixing, message or call us on this number. Your landlord can see your repair messages.',
    category: 'utility',
    variables: { '1': 'name', '2': 'landlord', '3': 'address' },
  },
  /**
   * A tenant's repair price is ready for the landlord who pays for it, for a window that has shut.
   * {{1}} their first name, {{2}} the home, {{3}} the job's title, {{4}} the days the tenant is in;
   * the button's {{5}} is the quote link's token. Never a figure. Inside the window the longer fixed
   * words go instead (`landlordQuoteWords` in @handy-os/quoting). Until it is configured, the
   * quote-ready copy goes with the home as its job. Approved by Meta as utility on 5 Dec 2026.
   */
  [LANDLORD_PRICE_TEMPLATE]: {
    body: 'Hi {{1}}, this is Handy Services. Your tenant at {{2}} has reported a repair, and the price for {{3}} is ready. You can approve it and pay the deposit on the link. Your tenant is in on {{4}}. Any questions, just reply here.',
    category: 'utility',
    variables: { '1': 'name', '2': 'address', '3': 'job', '4': 'days', '5': 'link' },
    buttons: [{ type: 'url', text: 'See the price', url: '{origin}/q/{{5}}' }],
  },
  /**
   * The video ask after a call that named the job (the founder, 26 Nov 2026: the generic
   * `video_request`, "could you send us a quick video of the job?", went after calls where the
   * customer had described it). It carries on from the call, not a fresh start (HAO-651).
   * {{1}} her first name, {{2}} the call's job as the customer's own thing ("your leaking tap").
   * Submitted to Meta as utility; until it is approved and configured, the call bridge sends
   * `video_request` as before. "The call just now", never "as discussed" (ruling 173).
   */
  [VIDEO_REQUEST_JOB_TEMPLATE]: {
    body: 'Hi {{1}}, thanks for the call just now about {{2}}. So we can price it without a visit, could you send us a quick video of it? Talk us through what needs doing as you film.',
    category: 'utility',
    variables: { '1': 'name', '2': 'job' },
  },
  /**
   * A change or extra work on the booked job waits for the customer's answer, for a window that has
   * shut. {{1}} their first name, {{2}} the handyman's; the button's {{3}} is the quote link's token.
   * Never a price: the video, the price and the answer are on the link. Inside the window, and by
   * text, the longer words naming the change and the new total go instead.
   */
  [EXTRA_WORK_ASK_TEMPLATE]: {
    body: 'Hi {{1}}, {{2}} has suggested a change to your booked job. Nothing changes until you say yes. The details and your answer are on the link. Any questions, just reply here.',
    category: 'utility',
    variables: { '1': 'name', '2': 'handyman', '3': 'link' },
    buttons: [{ type: 'url', text: 'See the change', url: '{origin}/q/{{3}}' }],
  },
  /**
   * A paid job has no day, and neither Ben's own words nor an email can reach the customer. Ben
   * presses it from their chat. {{1}} their first name, {{2}} the job's title; the button's {{3}} is
   * the quote link's token, whose page offers the days. No price and no fee is named, and no promise
   * of a day. Approved by Meta as utility on 5 Dec 2026.
   */
  [PICK_DAY_TEMPLATE]: {
    body: 'Hi {{1}}, we have your payment for {{2}}, but it has no day booked yet, sorry. Pick the day that suits you on your job page. Any questions, just reply here.',
    category: 'utility',
    variables: { '1': 'name', '2': 'job', '3': 'link' },
    buttons: [{ type: 'url', text: 'Pick your day', url: '{origin}/q/{{3}}' }],
  },
  /**
   * Day 3 after a quote link, with no booking and no reply. {{1}} her first name, {{2}} the quote
   * link. It promises no price, since the price's hold may have lapsed and the link offers the page's
   * refresh. Marketing, so it carries the way to stop. Approved by Meta as marketing on 1 Dec 2026;
   * the body is the approved text, with a space (not a line break) before "Any questions".
   */
  [QUOTE_REMINDER_TEMPLATE]: {
    body: "Hi {{1}}, if you still need your job doing, your quote is on this link: {{2}} Any questions, just reply here. Reply STOP and we won't message you again.",
    category: 'marketing',
    variables: { '1': 'name', '2': 'link' },
  },
  /**
   * The customer did not answer Ben's call, or a call they asked for could not be connected, for a
   * window that has shut: {{1}} their first name, {{2}} the job's title. It asks for no time to ring,
   * since the desk books none (the captain unticked callbacks, 5 Dec 2026); the chat carries on.
   * Inside the window the desk's own words go as free text. Approved by Meta as utility on 5 Dec 2026.
   */
  [BEN_MISSED_YOU_TEMPLATE]: {
    body: "Hi {{1}}, it's Ben from Handy Services. I tried to give you a ring just now about {{2}}. Reply here with what needs doing, or send me a few photos or a quick video of the job and I'll get it priced up.",
    category: 'utility',
    variables: { '1': 'name', '2': 'job' },
  },
  /**
   * Retired: it asked the customer to name a time for a call. Nothing sends it; it stays a purpose so
   * that a setting still naming its approval is accepted.
   */
  ben_missed_you_v2: {
    body: "Hi {{1}}, it's Ben from Handy Services. I tried to give you a ring just now about {{2}}. Reply here with a time that suits for a call, or send me a few photos or a quick video of the job and I'll get it priced up.",
    category: 'utility',
    variables: { '1': 'name', '2': 'job' },
  },
  /**
   * The customer is booked: {{1}} her first name, {{2}} the handyman's first name, {{3}} the first
   * booked day, {{4}} what she was told of the time: the part of the day she picked, the two hours she
   * paid for, or "sometime during the day" when she picked none. Inside her window, and by text, the
   * same words go. Meta has approved it as utility (read in the business's Twilio account,
   * 1 Dec 2026).
   */
  [BOOKING_CONFIRMATION_TEMPLATE]: {
    body: "Hi {{1}}, you're booked with {{2}} on {{3}}, arriving {{4}}. We'll message you when he sets off.",
    category: 'utility',
    variables: { '1': 'name', '2': 'handyman', '3': 'day', '4': 'arrival' },
  },
  /**
   * The evening before a booked day, with the confirmation's four slots. "Tomorrow" is why it is
   * only ever sent on the day before. Meta has approved it as utility (read in the business's
   * Twilio account, 1 Dec 2026).
   */
  [BOOKING_REMINDER_TEMPLATE]: {
    body: "Hi {{1}}, a reminder that you're booked with {{2}} tomorrow, {{3}}, arriving {{4}}. We'll message you when he sets off.",
    category: 'utility',
    variables: { '1': 'name', '2': 'handyman', '3': 'day', '4': 'arrival' },
  },
  /**
   * The handyman is running late today: {{1}} the customer's first name, {{2}} the handyman's first
   * name, {{3}} how late, {{4}} the arrival window moved by it. Inside the window, and by text, the
   * same words go. Needs Meta's approval: not submitted.
   */
  [VISIT_RUNNING_LATE_TEMPLATE]: {
    body: 'Hi {{1}}, {{2}} is running about {{3}} late today. Your new arrival time is {{4}}. Sorry for the wait.',
    category: 'utility',
    variables: { '1': 'name', '2': 'handyman', '3': 'time', '4': 'arrival' },
  },
  /**
   * The OpenRouter credit is low (ruling 198): {{1}} what is left, in dollars as `$8.69`. Sent to the
   * owner and Ben by `system.credit_alarm`, and only on WhatsApp (the captain, 6 Dec 2026: no text
   * message). Until it is configured the same words go as free text, and only inside a window.
   * Worded after Meta's own account-alert examples, with no link: Meta filed `credit_alarm_v1`, which
   * carried a top-up link, as marketing, then refused to deliver it to the owner (Twilio 63049,
   * 7 Dec 2026). A marketing template can be held back from a number at any time, so an alarm needs
   * utility words. Approved by Meta as utility on 7 Dec 2026. The gate's marketing consent and
   * opt-outs are a customer's, and the ruling wants the alarm unconditional.
   */
  [CREDIT_ALARM_TEMPLATE]: {
    body: "Account alert: Handy's OpenRouter balance is {{1}}. Top up the account to avoid disruption. Handy's AI stops replying to customers when the balance runs out.",
    category: 'utility',
    variables: { '1': 'amount' },
  },
  /**
   * A prepaid service other than OpenRouter is low: {{1}} the service's name (Twilio, Deepgram), {{2}}
   * what is left with its currency sign as `$8.69` or `£4.20`. Sent by `system.service_balance_alarm`,
   * on WhatsApp only. Worded like `credit_alarm_v2`, as an account alert with no link, so Meta files
   * it as utility. Submitted through Twilio's content API by the crew; approved by Meta as utility on
   * 8 Dec 2026.
   */
  [SERVICE_BALANCE_ALARM_TEMPLATE]: {
    body: "Account alert: Handy's {{1}} balance is {{2}}. Top up the account to avoid disruption to Handy's service.",
    category: 'utility',
    variables: { '1': 'amount', '2': 'amount' },
  },
  /**
   * Retired: Meta filed it as marketing and would not deliver it. Nothing sends it; it stays a
   * purpose so that a setting still naming its approval is accepted.
   */
  credit_alarm_v1: {
    body: "Handy's OpenRouter credit is down to {{1}}. When it runs out, Handy's AI stops. Top up: https://openrouter.ai/settings/credits",
    category: 'marketing',
    variables: { '1': 'amount' },
  },
};

/**
 * The instant price's quote-ready copy as a text message. The WhatsApp template carries the link on
 * its button and a text has no buttons, so the button's words are written out with the link ({{3}},
 * the whole address) after them: the words alone, with nothing to open, never go by text.
 */
export const QUOTE_READY_SMS_BODY = `${PROPOSED_TEMPLATES[QUOTE_READY_TEMPLATE]!.body} ${
  PROPOSED_TEMPLATES[QUOTE_READY_TEMPLATE]!.buttons![0]!.text
}: {{3}}`;
