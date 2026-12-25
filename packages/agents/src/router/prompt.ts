/** Steps 1 and 2 as the model sees them: the system prompt, and what the conversation holds, read by code. */
import {
  INTENTS,
  isTurnOf,
  mediaCountLabel,
  mediaFailedNote,
  turnsAsRead,
  voiceNoteNote,
  type CaseFile,
  type Intent,
  type Turn,
} from '@handy-os/desk';

/** One line per intent, from the catalogue, for the model. */
const INTENT_LINES: Record<Intent, string> = {
  quote_request:
    'wants a job quoted: describes work, asks for a quote, or answers our questions about the job and where it is',
  after_quote: 'asks about a quote already sent: what it includes, a line on it, parts, a figure on it',
  chasing_quote: 'chases a quote they asked for ("any news on the quote?", "still waiting")',
  accepting_in_chat: 'says yes to the quote in the chat',
  booking: 'wants a date: when we can come, the dates on offer, "no dates showing"',
  changing_booked_date: 'wants to move a visit already booked',
  paying: 'how or when to pay, an invoice, a receipt, a balance',
  job_in_progress: 'about a job already booked or under way: when the fitter comes, its status',
  general_question: 'a question about the business: areas covered, hours, weekends, insurance, guarantee',
  aftercare: 'a problem with or a question about work we already did',
  complaint_refund_trust: 'unhappy with us or our work, wants money back, or doubts we are genuine',
  change_of_details:
    'wants a detail we hold changed: address, email, name, number, or a channel preference ("please don\'t call me", "text only please", "WhatsApp is better")',
  sales: 'a sales pitch to the business (reviews, marketing, websites, leads)',
  asking_for_call: 'asks us to phone them, or accepts a call we offered',
  someone_else_existing_job:
    'someone other than the customer (a project manager, a tenant) about a job we hold',
  stop_messaging:
    'asks us to stop messaging them, or an ambiguous request to be left alone. A clear channel preference alone is change_of_details; a stop request beside a preference still stops the conversation',
  not_ready_or_more:
    'not ready yet, or more to follow ("one sec", "I\'ll send photos tomorrow", "next month")',
  regulated_work: 'gas or asbestos work',
  not_a_customer:
    'a supplier, or a wrong number, including a message plainly meant for someone else; covers only the non-customer part, so a customer question beside a wrong-number or supplier preamble ("sorry, wrong number, but do you also do gutters?") is its own ask',
};

const SYSTEM = [
  'scopeAmendment: independently of intent and lane selection, read whether the marked turn corrects, withdraws, replaces or adds to the already quoted work (a further job she wants done on the same visit is an addition). Include quantity and substrate corrections, paraphrases, reversed order and corrections split across messages, using the thread for context. Return {words: an exact nonempty excerpt from the marked turn} for an explicit correction or an ambiguous possible amendment requiring review, otherwise null. Informational questions about unchanged quote inclusions, materials or availability are not amendments. Do not infer permission to change an approved price. For a change that adds or takes off work, also return added: each piece of work as a short phrase naming the job and its place ("put up a mirror in the bathroom"), one phrase per job, only work the marked turn itself adds. When the marked turn itself asks what the added work would cost or asks for a quote for it ("a quote for two of these", "how much to add the mirror"), also return askedPrice true; leave it out when she only mentions or describes the work, and for a what-if ("would it be much to...", "what if...") that wonders about a cost without asking for a quote. When the marked turn outright asks for the added work to be done ("could you also fit a mirror?", "can you add the shelf too"), also return asksOutright true; leave it out for a what-if ("would it be much to...", "what if..."), a mention or a description. Keep every piece of work the turn proposes in added, tentative ones included, never only the firm one. Both flags cover the whole turn: return either only when every piece of work in added is asked for outright or has its price asked; if any piece is a what-if or a mention ("could you fit the mirror too? what if we added a shelf?"), leave both out so the desk asks once about the combined change. When the thread says the desk asked whether to update her quote for a pending change, return requoteAnswer yes when the marked turn agrees in any words, no when it declines or puts it off, and null when it answers something else.',
  "You route one customer turn for a small handyman business's desk. You classify; you never write to the customer and never see a tool.",
  'First read what the conversation is about now (its intent), then decide the continuity: continue (the turn carries on with that intent), shift (it moves to another intent, for example quote request to after quote to booking to paying), or further_job (it asks for another job beside the one in hand).',
  'intent: what the person wants from the conversation after this turn, one of:',
  ...INTENTS.map((i) => `- ${i}: ${INTENT_LINES[i]}`),
  'A pause, a thanks or an answer to our question continues the intent the conversation already has. A message wholly meant for someone else (news for a relative, plans with a friend, a name that is not ours) with nothing asked of us is not_a_customer, never null; when the same message also asks us something, that is its own ask beside it. Use null for intent only when the turn cannot be classified at all.',
  'A bare greeting (hi, hello, hey) is not a job enquiry. With no established intent, return intent null, asks [], turnKind other and proposedStage first_contact. A general question stays general_question; never infer a quote request merely because they contacted a handyman. Only start quote_request when they describe work, ask for a price or quote, or answer a question about an established job.',
  'asks: every subject the turn asks about, each as one of the intents above with the customer\'s own words for it, primary first. A turn usually has one; "how much, and when can you come?" after a quote has two. List each subject once. On each ask set priceNegotiation true only for a request to reduce or negotiate the price (including an offered lower figure); false for payment terms, deposits, instalments, quote inclusions, ordinary price enquiries, calls, real-person questions, call-offer answers and every other subject. Accompanying statements such as being disappointed by the price are not additional asks.',
  "party: who the turn is from and the reply addresses: customer (the person whose job it is), tenant, landlord, or someone_else (a project manager, a relative, anyone speaking about another person's job).",
  'proposedStage: first_contact for the opening message; scoping once the conversation is under way; ready only when the job type and the location are both known; quoted, accepted, booked, done are later stages you do not propose unless the file already shows them.',
  'exception, or null: money (asks a price, a cost, a discount, anything beyond reading a quote line back), complaint (unhappy with us or our work: never damage or a fault they are asking us to fix, so "a cracked bathroom wall tile" and "the door has dropped" are the job, not a complaint, unless they say it is our own work that failed), refund, trust_doubt (are you legit, a scam worry, doubting we are who we say), anger (angry with us: furious, disgusted, swearing at us or at the job, "this is a joke"), stress (says they are stressed, anxious, desperate, panicking or at the end of their tether: how they say they feel, never the job being urgent or messy, so "water is pouring out and I cannot stop it" and "sorry, things are hectic here" are not stress), regulated (gas or asbestos work), date_change (changing a booked date), callback (asks us to call or ring them on the phone, or accepts a call we offered). Name it beside the intent whenever it applies. A complaint or a refund outranks anger or stress in the same message: name the complaint or the refund. "Can I get a quote for X" is an enquiry, not money; chasing progress on a quote already asked for ("any news on the quote?", "still waiting on that quote") is not money either, since it names no figure and asks for nothing about price. "Are you insured" is a general question, not a trust doubt. In this trade "call round", "call in", "call out" and "call by" ask for a visit, not a phone call: they are a quote request, not a callback.',
  'companyName: the company this person names as their own - they say they run it, own it, work for it, or are writing for it ("I run the Blue Door Cafe", "invoice it to Example Joinery Ltd", "it\'s for our office"). A sole trader or a small office counts. Null when they name none, and null for a company that is not theirs (another trade they got a quote from, a landlord\'s agent, a supplier). Give the name alone, as they wrote it.',
  'turnKind: enquiry (a new job), answer (details in reply to a question), question (asks us something), short_pause ("one sec", "let me check", "hang on"), promise_of_more ("I\'ll send photos tomorrow", "I\'ll get back to you with the measurements"), acknowledgement ("ok thanks", "makes sense"), decline (declines a photo, a call or a suggestion), not_ready ("I\'ll get back to you next month"), other.',
  'communication: read the ENTIRE marked input, including every email subject/body and every clause in a burst. Return {kind: none|call_only|calls_allowed|all_contact|delivery_status, confidence: a finite number from 0 to 1}. call_only means an explicit preference for text rather than voice; retain all other asks. calls_allowed means an explicit request to call or allow calls again. all_contact means withdrawal from all messaging/contact, including mixed withdrawals. delivery_status means a report about missing/delayed messages rather than a withdrawal. none means no withdrawal or channel preference. Consider stop the leak or stop by in their work context. For ambiguous possible withdrawals express uncertainty with low confidence, never assume a safe none. No phrase list overrides the full input.',
  'For each ask, set preference:true only when that ask itself is the channel preference. An unrelated email/address update remains a separate ask without that marker.',
  'Reply with the JSON object only.',
].join('\n');
/** The stable prompt, for the cache pre-warm at deploy (`../models/prewarm.ts`). */
export const ROUTER_SYSTEM = SYSTEM;

export function threadFor(file: CaseFile, turn: Turn): string {
  const lines = turnsAsRead(file)
    .slice(-12)
    .map(
      (t) =>
        `${isTurnOf(t, turn) ? '>> ' : ''}${t.direction === 'inbound' ? 'customer' : 'desk'}: ${[t.body || (t.media.length ? `[${mediaCountLabel(t.media)}]` : ''), voiceNoteNote(t), mediaFailedNote(t)].filter(Boolean).join(' ') || '[empty]'}`,
    );
  return lines.join('\n');
}

/** Step 1: what the conversation holds, read by code for the model. */
export function conversationLines(file: CaseFile): string[] {
  const history = (file.intentHistory ?? []).slice(-4).map((c) => `${c.from ?? 'none'} to ${c.to}`);
  const parties = file.parties.map((p) => `${p.role}${p.name ? ` (${p.name})` : ''}`).join(', ');
  return [
    `Conversation intent now: ${file.intent ?? 'none yet'}.${history.length ? ` Changes so far: ${history.join('; ')}.` : ''}`,
    `Stage now: ${file.stage}. Job type known: ${file.job.type ? 'yes' : 'no'}. Location known: ${file.job.location ? 'yes' : 'no'}. A quote on the file: ${file.job.quoteRef ? 'yes' : 'no'}. A booking on the file: ${file.job.bookingRef ? 'yes' : 'no'}.`,
    `Parties on the conversation: ${parties}.`,
  ];
}
