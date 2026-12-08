/**
 * The TwiML a bridged call speaks. Both legs are dialled with the business number as caller id.
 * Nothing is said before a phone rings or a call is joined (the founder, 23 Nov 2026): a `before` line
 * is only ever a recording notice the business has chosen to set. The one screen left is a handyman's
 * on an inbound call, which keeps his voicemail from taking the caller.
 */
/** How long the assignee's phone rings before that leg is a miss. The office rings `call.office_ring_seconds`. */
export const ASSIGNEE_RING_SECONDS = 25;
/** How long the customer's phone rings once the assignee is on the line. */
export const CUSTOMER_RING_SECONDS = 30;
/** How long a handyman has to press 1 on an inbound call before his leg is a miss. */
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
/** Who a caller is told did not take their call: the handyman's first name, or "your handyman". */
export const handymanNamed = (firstName: string | null): string => firstName ?? 'your handyman';
/**
 * What a caller hears when the handyman on their job did not take their call (the founder,
 * 24 Nov 2026). It promises what is owned: he is told she rang, and the call back is his.
 */
export const handymanMissedLine = (firstName: string | null): string =>
  `Sorry, ${handymanNamed(firstName)} couldn't take your call just now. They've been told you rang and will ring you back.`;
/** The same when he was already on another call through the system: his phone was not rung. */
export const handymanBusyLine = (firstName: string | null): string =>
  `Sorry, ${handymanNamed(firstName)} is on another call just now. They've been told you rang and will ring you back.`;
/** What the caller hears after the missed-call line, before the voicemail tone. */
export const VOICEMAIL_PROMPT = 'Please leave a short message about the job after the tone.';
/** The longest voicemail or note recorded, in seconds. */
export const VOICEMAIL_SECONDS = 120;
/**
 * What a caller hears when the office is already on a call: their call rings nobody, and Ben has it
 * to ring back (the founder, 23 Nov 2026).
 */
export const OFFICE_BUSY_LINE =
  "Sorry, we're on another call just now. We'll ring you back as soon as we're free.";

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
  /** Said on this leg before the other party is dialled: the recording notice when one is set, else nothing. */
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
  /** Fetched on the dialled party's leg as it answers, before the two are joined. Null, they are joined at once. */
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
 * The screen on a handyman's inbound leg: the line, then one key. Only a press of 1 reaches
 * `actionUrl`; silence, as from his voicemail, hangs his leg up and the call is a miss. The office
 * has no screen: its answer is the acceptance.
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
 * is recorded and reported exactly as a handset is.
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
 * What a handyman hears on an inbound call before he accepts it: the business, the job by its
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
 * What a caller hears outside call hours, before the voicemail tone: when they will be rung back,
 * the day named truly when it is not the next morning (the captain, 26 Oct 2026: "We're closed now,
 * we'll ring you back from 8am").
 */
export function closedLine(opening: CallOpening): string {
  return `We're closed now, we'll ring you back${openingWords(opening)}.`;
}

/**
 * The same once the missed-call message has gone: the ring back is for a caller who does not answer
 * it (the captain's "text first", 5 Dec 2026), so it is promised only as that.
 */
export function closedAndTextedLine(opening: CallOpening): string {
  return `We're closed now. ${TEXTED_LINE} If we don't hear from you, we'll ring you back${openingWords(opening)}.`;
}

type CallOpening = { hour: number; weekday: number | null };

function openingWords(opening: CallOpening): string {
  const hour = opening.hour % 12 || 12;
  const clock = `${hour}${opening.hour < 12 ? 'am' : 'pm'}`;
  const day = opening.weekday === null ? '' : ` on ${WEEKDAYS[opening.weekday]}`;
  return `${day} from ${clock}`;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
