/**
 * The TwiML a bridged call speaks. Both legs are dialled with the business number as caller id.
 * A recorded call says the notice before the parties are joined; the whisper is for the assignee
 * only, and it is said before the customer is connected.
 */
import { knownName } from '@handy-os/contracts';

/** How long the assignee's or the office's phone rings before that leg is a miss. */
export const ASSIGNEE_RING_SECONDS = 25;
/** How long the customer's phone rings once the assignee is on the line. */
export const CUSTOMER_RING_SECONDS = 30;
/** How long the assignee has to press 1 on an inbound call before his leg is a miss. */
export const SCREEN_SECONDS = 8;

/** What the assignee hears when the customer does not answer. */
export const NO_ANSWER_LINE = 'No answer.';
/** What the assignee hears when the customer may no longer be connected. */
export const REFUSED_LINE = 'Sorry, this customer cannot be connected now.';
/**
 * What a caller hears after the missed-call line once the message has gone (WhatsApp, or a text): an
 * invitation to reply, since the reply is scoped at once, at any hour.
 */
export const TEXTED_LINE =
  "We've just sent you a message. Reply with what needs doing and a photo, and we'll start on your price straight away.";
/** What the customer hears when nobody answered and a message was sent (WhatsApp, or a text). */
export const MISSED_AND_TEXTED_LINE = `Sorry we missed you. ${TEXTED_LINE}`;
/** What the customer hears when nobody answered and no text could be sent. */
export const MISSED_LINE = 'Sorry we missed you.';
/** What the caller hears after the missed-call line, before the voicemail tone. */
export const VOICEMAIL_PROMPT = 'Please leave a short message about the job after the tone.';
/** The longest voicemail or note recorded, in seconds. */
export const VOICEMAIL_SECONDS = 120;
/**
 * How long Ben has to press 1 once his whisper has been said before his leg is a miss. Twilio counts
 * a Gather's timeout from the end of its nested speech, and a key pressed during the speech ends it.
 */
export const BEN_SCREEN_SECONDS = 8;

/** Text made safe inside XML. */
export function xmlEscape(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export const HANGUP_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>';
const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response/>';

export function sayTwiml(voice: string, text: string): string {
  return spokenTwiml(voice, [text]);
}

/** One or more sentences, said in order. No sentence is an empty document. */
export function spokenTwiml(voice: string, lines: readonly string[]): string {
  const said = lines
    .filter((line) => line.trim())
    .map((line) => `<Say voice="${xmlEscape(voice)}">${xmlEscape(line)}</Say>`)
    .join('');
  if (!said) return emptyTwiml();
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${said}</Response>`;
}

export function sayThenHangup(voice: string, text: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="${xmlEscape(voice)}">${xmlEscape(text)}</Say><Hangup/></Response>`;
}

/** An empty document: the called party is connected without being spoken to. */
export function emptyTwiml(): string {
  return EMPTY_TWIML;
}

export interface DialTwiml {
  voice: string;
  /** Said on this leg before the other party is dialled. */
  before: readonly string[];
  /** The business number. Shown on the dialled leg. */
  callerId: string;
  timeoutSeconds: number;
  /** Where Twilio posts when this dial ends. */
  actionUrl: string;
  /** Record both tracks once the dialled party answers, and where to report the recording. */
  recordingStatusUrl: string | null;
  /** Who is dialled: a phone number, or the office's SIP address (`sip:...`), dialled as `<Sip>`. */
  to: string;
  /** Fetched on the dialled party's leg before the two are joined. The notice, or the whisper. */
  numberUrl: string | null;
  /** Where Twilio posts when the dialled party answers. */
  statusCallbackUrl: string | null;
  /**
   * Where Twilio posts its answering-machine reading of the dialled party. Set, detection runs on
   * that leg. On a `<Dial>` noun it is always asynchronous: the party is connected at once and the
   * reading arrives in the background, so nobody answers to silence.
   */
  amdStatusCallbackUrl?: string | null;
}

/**
 * The screen on the assignee's inbound leg: the line, then one key. Only a press of 1 reaches
 * `actionUrl`; silence, as from a voicemail, hangs his leg up and the call is a miss.
 */
export function screenTwiml(
  voice: string,
  line: string | readonly string[],
  actionUrl: string,
  seconds = SCREEN_SECONDS,
): string {
  const said = (typeof line === 'string' ? [line] : line)
    .filter((text) => text.trim())
    .map((text) => `<Say voice="${xmlEscape(voice)}">${xmlEscape(text)}</Say>`)
    .join('');
  // A key pressed while the line is still being said interrupts it (barge-in), so a callee who knows
  // the drill need not wait for the end.
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Response>` +
    `<Gather input="dtmf" numDigits="1" timeout="${seconds}" bargeIn="true" action="${xmlEscape(actionUrl)}" method="POST">` +
    `${said}</Gather><Hangup/></Response>`
  );
}

/**
 * Ben's screen on a call the system places for him (a call-now, a booked callback): the short whisper,
 * which already ends "Press 1.", and nothing else, so he can accept within a couple of seconds of
 * answering (the founder, 19 Nov 2026). The recording notice is said on his leg once he has pressed 1,
 * before the customer is dialled (`customerDial`). Only a press of 1 connects the customer; silence or
 * his voicemail hangs up and is a miss. His leg is placed without answering-machine detection: the
 * press is the proof of a person.
 */
export function benCallScreenTwiml(voice: string, whisper: string, actionUrl: string): string {
  return screenTwiml(voice, [whisper], actionUrl, BEN_SCREEN_SECONDS);
}

/**
 * Ben's screen on an inbound call (PRD requirement 6; TECHNICAL-DECISIONS 11): who is calling, the
 * job and the area, the recording notice when the call is recorded, then one key. Only a press of 1
 * connects him; silence or his voicemail hangs up and is a miss.
 */
export function benScreenTwiml(
  voice: string,
  whisper: string,
  notice: string | null,
  actionUrl: string,
): string {
  return screenTwiml(voice, [whisper, notice ?? '', 'Press 1 to connect.'], actionUrl, BEN_SCREEN_SECONDS);
}

/**
 * Say a line, then record a message: a caller's voicemail, or Ben's note when the customer did not
 * answer. The recording takes the call's recording path (`recordingStatusUrl`) to its transcript.
 */
export function voicemailTwiml(input: {
  voice: string;
  prompt: string;
  actionUrl: string;
  recordingStatusUrl: string;
}): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Response>` +
    `<Say voice="${xmlEscape(input.voice)}">${xmlEscape(input.prompt)}</Say>` +
    `<Record maxLength="${VOICEMAIL_SECONDS}" timeout="5" playBeep="true" trim="trim-silence" action="${xmlEscape(input.actionUrl)}" method="POST" recordingStatusCallback="${xmlEscape(input.recordingStatusUrl)}" recordingStatusCallbackEvent="completed" recordingStatusCallbackMethod="POST"/>` +
    `<Hangup/></Response>`
  );
}

/**
 * Dial one party from the business number, saying `before` on the leg already open. A `sip:` target
 * is dialled as `<Sip>`, which takes the same `url` and status callback as `<Number>`, so a softphone
 * is screened, recorded and reported exactly as a handset is.
 */
export function dialTwiml(dial: DialTwiml): string {
  const said = dial.before
    .filter((line) => line.trim())
    .map((line) => `<Say voice="${xmlEscape(dial.voice)}">${xmlEscape(line)}</Say>`)
    .join('');
  const record = dial.recordingStatusUrl
    ? ` record="record-from-answer-dual" recordingStatusCallback="${xmlEscape(dial.recordingStatusUrl)}" recordingStatusCallbackEvent="completed" recordingStatusCallbackMethod="POST"`
    : '';
  const numberUrl = dial.numberUrl ? ` url="${xmlEscape(dial.numberUrl)}" method="POST"` : '';
  const status = dial.statusCallbackUrl
    ? ` statusCallback="${xmlEscape(dial.statusCallbackUrl)}" statusCallbackEvent="answered" statusCallbackMethod="POST"`
    : '';
  const amd = dial.amdStatusCallbackUrl
    ? ` machineDetection="Enable" amdStatusCallback="${xmlEscape(dial.amdStatusCallbackUrl)}" amdStatusCallbackMethod="POST"`
    : '';
  const noun = dial.to.startsWith('sip:') ? 'Sip' : 'Number';
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Response>${said}` +
    `<Dial callerId="${xmlEscape(dial.callerId)}" timeout="${dial.timeoutSeconds}" ringTone="uk" action="${xmlEscape(dial.actionUrl)}" method="POST"${record}>` +
    `<${noun}${numberUrl}${status}${amd}>${xmlEscape(dial.to)}</${noun}>` +
    `</Dial></Response>`
  );
}

/**
 * The short whisper the assignee hears: the business, who is calling, and the job. A name the
 * record does not hold is left out. No phone number is spoken.
 */
export function bridgeWhisper(input: {
  businessName: string;
  customerName: string | null;
  jobTitle: string | null;
}): string {
  const name = spokenName(input.customerName);
  const job = input.jobTitle?.trim().slice(0, 60) || null;
  const who = job ? `${name}, ${job}` : name;
  return `${input.businessName} call. ${who}. Connecting you now.`;
}

/**
 * What Ben hears before he accepts a call to a customer, kept as short as it can be said (the founder,
 * 19 Nov 2026: "Handy call: Georgina, bed assembly, Clifton. Press 1."): the business, the customer's
 * first name, the job and where it is, then the key. A name the record does not hold is said as "a
 * customer"; a job or an area it does not hold is left out. No phone number is spoken.
 */
export function benWhisper(input: {
  businessName: string;
  customerName: string | null;
  jobTitle: string | null;
  area: string | null;
}): string {
  const title = input.jobTitle?.trim().slice(0, 60);
  // An enquiry's job is titled "New enquiry" until it is scoped.
  const job = title && !/^new enquiry$/i.test(title) ? title : 'new enquiry';
  const area = input.area?.trim().slice(0, 60);
  const named = spokenName(input.customerName);
  const who = named === 'A customer' ? 'a customer' : (named.split(/\s+/)[0] ?? named);
  return `${input.businessName} call: ${[who, job, area].filter(Boolean).join(', ')}. Press 1.`;
}

/**
 * What the assignee hears on an inbound call before he accepts it: the business, the job by its
 * title, and where it is, so a handyman with several jobs knows which one. No phone number is spoken.
 */
export function bridgeScreen(input: {
  businessName: string;
  area: string | null;
  jobTitle: string | null;
}): string {
  const title = input.jobTitle?.trim().slice(0, 60);
  const job = title && /^new enquiry$/i.test(title) ? 'a new enquiry' : title;
  const area = input.area?.trim().slice(0, 60);
  const about = job && area ? `${job} in ${area}` : job || area || 'a job';
  return `${input.businessName} call about ${about}, press 1 to accept.`;
}

/**
 * What Ben hears when a customer rings in, before he accepts it (PRD requirement 6): the business,
 * who is calling, the job and its area when there is one. His phone shows the business number, so
 * this is how he knows who it is. A withheld caller is said so. No phone number is spoken.
 */
export function benInboundWhisper(input: {
  businessName: string;
  customerName: string | null;
  withheld: boolean;
  jobTitle: string | null;
  area: string | null;
}): string {
  const title = input.jobTitle?.trim().slice(0, 60);
  const job = title ? (/^new enquiry$/i.test(title) ? 'a new enquiry' : title) : null;
  const area = input.area?.trim().slice(0, 60);
  const named = spokenName(input.customerName);
  const who = input.withheld ? 'a withheld number' : named === 'A customer' ? 'a customer' : named;
  return `${input.businessName} call from ${who}${job ? `, about ${job}` : ''}${area ? `, in ${area}` : ''}.`;
}

/**
 * What a caller hears outside call hours, before the voicemail tone: when they will be rung back,
 * the day named truly when it is not the next morning (the captain, 26 Oct 2026: "We're closed now,
 * we'll ring you back from 8am").
 */
export function closedLine(opening: { hour: number; weekday: number | null }): string {
  const hour = opening.hour % 12 || 12;
  const clock = `${hour}${opening.hour < 12 ? 'am' : 'pm'}`;
  const day = opening.weekday === null ? '' : ` on ${WEEKDAYS[opening.weekday]}`;
  return `We're closed now, we'll ring you back${day} from ${clock}.`;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * A display name that is safe to speak. A blank, a placeholder such as "Unknown", a number, or a name too long to be one
 * is spoken as "A customer". A phone number is never spoken.
 */
function spokenName(name: string | null): string {
  const known = knownName(name);
  if (!known || known.length > 40) return 'A customer';
  return known;
}
