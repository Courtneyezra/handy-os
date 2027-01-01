import type { ConsentScope } from '@handy-os/contracts';

export interface OptOutMatch {
  scope: ConsentScope;
  /** The words that fired. */
  keyword: string;
  rule: 'exact' | 'phrase';
}

export function detectOptOut(text: string | null | undefined): OptOutMatch | null {
  const keyword = (text ?? '').trim().toLowerCase();
  return keyword === 'stop' || keyword === 'unsubscribe' ? { scope: 'all', keyword, rule: 'exact' } : null;
}

/**
 * A refusal of quote reminders ("NO REMINDERS", "No quote reminders", "please don't send me any more
 * reminders", "stop the reminders"; HAO-1956). It is a marketing-only opt-out apart from
 * `detectOptOut`'s stop. It is read a sentence or line at a time, so "Don't stop sending reminders"
 * and "thanks for the reminder" refuse nothing.
 */
const REMINDER = String.raw`(?:(?:quote|quotes|any|the|these|those|a|your|further|more|other|future)\s+)*reminders?`;
/** "No more reminders have come": a fact about what arrived, not a request for fewer. */
const REPORTS_NO_REMINDER = String.raw`\b(?!\s+(?:have|has|had|were|was|came|arrived|received|sent|yet|since|from|coming)\b)`;
const REFUSES_REMINDERS = new RegExp(
  [
    String.raw`(?:^|\b(?:but|and|so|just|please|thanks|thank you)\s+)no\s+(?:more\s+|further\s+)?${REMINDER}(?:\s+(?:please|thanks|thank you))?(?=\s+(?:and|but|also|plus|so)\b|$)`,
    String.raw`\b(?:stop|cancel|end)\s+(?:(?:sending|texting|messaging|emailing)\s+)?(?:me\s+)?${REMINDER}`,
    String.raw`\b(?:stop|cancel)\s+reminding\s+me`,
    String.raw`\b(?:dont|do not|never|no need to)\s+(?:send|text|message|whatsapp|email|give|bother)\s+(?:me\s+)?(?:with\s+)?${REMINDER}`,
    String.raw`\b(?:dont|do not|never)\s+remind\s+me`,
    String.raw`\bi\s+(?:dont|do not)\s+(?:want|need)\s+${REMINDER}`,
    String.raw`\bno\s+(?:more|further)\s+${REMINDER}${REPORTS_NO_REMINDER}`,
  ].join('|'),
);
const KEEPS_REMINDERS = /\b(?:dont|do not|never|not|no need to)\s+(?:stop|cancel|end)\b/;
/** Words that say nothing of their own beside a refusal: greetings, thanks and the joins between them. */
const COURTESY = new Set(
  [
    'please pls thanks thank you ta cheers hi hello hey dear regards kind best many thx re',
    'but and just ok okay',
  ]
    .join(' ')
    .split(' '),
);

/**
 * All a message may hold for this reader to count it a bare refusal, checked on the text as it came,
 * before anything is folded: plain ASCII letters, digits, spaces, ". , !" and an apostrophe between two
 * letters, with one line break allowed at the end of the body. Any other character (a quotation mark,
 * ";" or ":", a question mark of any script, anything outside ASCII) makes it something more.
 */
const PLAIN = /^(?:[A-Za-z0-9 .,!]|(?<=[A-Za-z])'(?=[A-Za-z]))*$/;

const segmentsOf = (text: string): string[] =>
  text
    .split(/[.!]+/)
    .map((segment) => segment.toLowerCase().replace(/'/g, '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);

const refuses = (segment: string) => REFUSES_REMINDERS.test(segment) && !KEEPS_REMINDERS.test(segment);
const courtesy = (segment: string) => segment.split(' ').every((word) => COURTESY.has(word));
/** A refusing segment with nothing else said in it: "please no more reminders", never "stop reminders and delete my data". */
const refusesAlone = (segment: string) =>
  refuses(segment) &&
  courtesy(segment.replace(REFUSES_REMINDERS, ' ').replace(/\s+/g, ' ').trim() || 'please');

/**
 * Whether the message is nothing but a refusal of reminders and courtesies. Nothing is written from
 * it: every message, a bare "NO REMINDERS" included, is read by the communication model, and only that
 * reading records a refusal (the engineering call at the HAO-1956 review's last stop; rule A14). Every
 * message it accepts is labelled a refusal in that reading's own set
 * (`tools/v1/reminder-refusal-fixtures.json`), which also counts many it turns away: here a question is
 * never a bare refusal ("Can you stop the reminders", and "No reminders?", told apart only by its mark),
 * and neither is a refusal beside any character outside its plain set. An email's subject is read with
 * its body, so "NO REMINDERS" under "Re: Your quote" or "Delete my data" is something more.
 */
export function isStandaloneReminderRefusal(message: {
  subject?: string | null;
  body: string | null | undefined;
}): boolean {
  const texts = [message.subject ?? '', (message.body ?? '').replace(/\r?\n$/, '')];
  if (!texts.every((text) => PLAIN.test(text))) return false;
  const segments = texts.flatMap(segmentsOf);
  return (
    segments.some(refusesAlone) && segments.every((segment) => refusesAlone(segment) || courtesy(segment))
  );
}

/**
 * A stop put off or made conditional ("Can you stop with the messages for now, I'll be in touch when
 * I've decided"): never a sure stop, whatever a model reads, so it is asked about once (ruling 277;
 * the captain's Q16 b). The live runs of 26 and 27 Oct 2026 confirmed it as a stop.
 */
export function qualifiedStop(text: string | null | undefined): boolean {
  return /\b(?:for now|for the (?:moment|time being)|for a (?:bit|while)|until i(?:'ve| have)? |(?:i'll|i will) (?:be in touch|get back to you|let you know)|when i(?:'ve| have)? decided|when i'm ready)/i.test(
    (text ?? '').replace(/[\u2018\u2019]/g, "'"),
  );
}

/** A message's words, lower case, without punctuation or emoji. */
const wordsOf = (text: string | null | undefined) =>
  (text ?? '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ')
    .split(/[\s,.!]+/)
    .filter(Boolean);

const YES = new Set(['yes', 'yeah', 'yep', 'yup', 'yea', 'aye', 'sure']);
const BESIDE_YES = new Set([
  'ok',
  'okay',
  'oh',
  'please',
  'do',
  'i',
  'thanks',
  'thank',
  'you',
  'ta',
  'cheers',
]);

/**
 * A yes word with nothing beside it but "please", "ok" or thanks ("Yes", "Yes please", "Ok yes",
 * "Yeah thanks 👍"), or just "please do": a message that says nothing else, so no reading of how the
 * customer wants to be contacted is needed.
 */
export function isBareYes(text: string | null | undefined): boolean {
  const words = wordsOf(text);
  if (words.join(' ') === 'please do') return true;
  return words.some((word) => YES.has(word)) && words.every((word) => YES.has(word) || BESIDE_YES.has(word));
}

const CONSENT_WORDS = new Set(
  'yes yeah yep yup sure aye ok okay please do i you we us thanks thank ta cheers for confirming and so want to would like very much keep going carry on continue hearing from go ahead sorry apologies again the confusion that was a mistake my phone meant it is fine about your job patience'.split(
    ' ',
  ),
);

const CARRY_ON = /\b(?:keep going|carry on|continue|keep hearing|go ahead)\b/;

/** The whole message is consent words and says yes or to carry on: "Sorry, that was a mistake, yes". */
function onlyConsentWords(text: string): boolean {
  const words = wordsOf(text);
  if (text.includes('?') || !words.every((word) => CONSENT_WORDS.has(word))) return false;
  return (
    words.join(' ') === 'please do' ||
    words.some((word) => YES.has(word) || word === 'ok' || word === 'okay') ||
    CARRY_ON.test(words.join(' '))
  );
}

/**
 * Words that take the stop back, which are no refusal though they carry "stop", "not" or "never": "I
 * didn't mean to send stop", "that stop was a mistake", "my son sent stop", "ignore the stop", "I meant
 * to type stop by any time". Each names the stop that was sent (or "that"), so "I didn't want to keep
 * going" and "I want you to stop" are left as the refusals they are.
 */
const TAKES_STOP_BACK = new RegExp(
  [
    String.raw`\b(?:did ?n'?t|did not|never|was ?n'?t|was not|not)\s+(?:(?:actually|really|even)\s+)?(?:mean|meant|meaning|intend|intended|intending|supposed|trying)\s+(?:for\s+)?(?:you\s+)?(?:to\s+)?(?:(?:say|send|sending|type|typing|write|writing|text|put|press|hit|do)\s+)?(?:(?:that|the|a|any|it|this)\s+)?(?:(?:word|message|text)\s+)?(?:["']?stop["']?(?:\s+(?:message|text))?|that|it|this)\b`,
    // Not wanting the stop names it outright: "I don't want it" is a refusal.
    String.raw`\b(?:did ?n'?t|did not|do ?n'?t|do not|dont|never|not)\s+(?:(?:actually|really|even)\s+)?(?:want|wanted|wanting|wish|wished)\s+(?:for\s+)?(?:you\s+)?(?:to\s+)?(?:(?:say|send|sending|type|typing|write|writing|text|put|press|hit)\s+)?(?:(?:that|the|a|any)\s+)?["']?stop["']?(?:\s+(?:message|text))?\b`,
    String.raw`\b(?:ignore|disregard|forget|scrap|sorry (?:about|for)|apologies for|apologise for)\s+(?:(?:that|the|my|this)\s+)?(?:last\s+)?["']?stop["']?(?:\s+(?:message|text))?\b`,
    String.raw`\b["']?stop["']?\s+(?:message\s+|text\s+)?(?:was|is)\s+(?:sent\s+)?(?:a|an|by|in|my)\s+(?:complete\s+|total\s+|honest\s+|silly\s+)?(?:mistake|accident|error|typo|slip)\b`,
    String.raw`\b(?:sent|typed|wrote|pressed|hit|put|texted)\s+(?:(?:that|the|a)\s+)?["']?stop["']?(?:\s+(?:by|in)\s+(?:mistake|accident|error))?\b`,
    String.raw`\b(?:accidentally|mistakenly)\s+(?:sent|typed|wrote|pressed|hit|put|said|texted)\s+(?:(?:that|the|a)\s+)?["']?stop["']?\b`,
    String.raw`\b["']?stop by\b(?:\s+any ?time)?["']?`,
  ].join('|'),
  'g',
);

/** Words with "no", "not", "but" or "if" in them that refuse and qualify nothing: "no worries", "if that's ok". */
const QUALIFIES_NOTHING =
  /\b(?:no (?:worries|problem|problems|bother|rush|trouble)|not (?:a problem|to worry)|why not|sorry but|if (?:possible|that(?:'s| is) (?:ok|okay|alright|all right|fine|possible)|you (?:don't|do not|wouldn't) mind))\b/g;

/**
 * Words that refuse, stop, put a condition on the yes or put it off: any of them and the reply is not
 * a clear yes, whatever else it says ("Yes I meant to stop", "Yes but not now", "Yes, if you can do it
 * cheaply", "Yes, from next month", "Yes, when I get home", "Yeah maybe later").
 */
const NOT_A_YES = new RegExp(
  [
    // A refusal.
    String.raw`\b(?:no|nope|nah|not|never|cannot|neither|nor|nothing|nobody|\w+n't|dont|wont|cant|didnt|doesnt|isnt|wouldnt|shouldnt)\b`,
    // A stop.
    String.raw`\b(?:stop(?:s|ped|ping)?|unsubscribe|opt(?:ing|ed)? out|remove me|leave me|block(?:ed|ing)?|delete|cancel(?:led|ling)?|enough|spam|quiet|pause|hold off|wait)\b`,
    // A condition.
    String.raw`\b(?:if|unless|provided|providing|but|except|depends|depending|although|though|however|as long as|so long as|on condition)\b`,
    // A doubt.
    String.raw`\b(?:maybe|perhaps|possibly|probably|might|not sure|unsure|i guess|i suppose|dunno)\b`,
    // Put off to a time.
    String.raw`\b(?:later|tomorrow|tonight|eventually|whenever|until|till|after|once|when (?:i|i'm|i've|i'll|we|we're|we've|we'll|my|our|the)|next (?:week|month|year|time)|another (?:time|day)|some other time|at some point|in (?:the )?future|for (?:now|the moment|the time being|a bit|a while)|from (?:next|the|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow)|(?:on|by|from|until|till) (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|in (?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|a few|a couple of|\d+) (?:minutes?|hours?|days?|weeks?|months?|years?|bit|while))\b`,
  ].join('|'),
);

/** A sentence that opens with a yes: "Yes, please, I would very much like to keep going with the TV". */
const OPENS_WITH_YES =
  /^(?:(?:oh|ah|um|erm|er|well|so|hi|hello|hey|sorry|apologies|and)\s+)*(?:yes|yeah|yep|yup|yea|aye|sure|absolutely|definitely|certainly|of course|please do)\b/;

/** A wish to carry on, said outright. */
const WISH_TO_CARRY_ON =
  /\b(?:keep going|carry on|continue|keep hearing|go ahead|keep (?:me|us) (?:posted|updated|informed|in the loop)|(?:keep|stay) in touch|keep (?:messaging|texting|them coming)|still (?:want|need|interested|keen)|(?:would|'d) still (?:like|love|want)|still (?:would|'d) (?:like|love))\b/;

/**
 * A clear yes to the stop's one question ("Do you want to keep hearing from us about your job? Reply
 * YES if so."), read in code (ruling 277). Either the whole message is consent words, or it says yes
 * outright among other words: a sentence of it that is no question opens with a yes or says they want
 * to carry on, and nothing in the message refuses, stops, puts a condition on the yes, doubts it or
 * puts it off (`NOT_A_YES`). Words taking the stop back ("I didn't mean to send stop") are no refusal.
 *
 * The first reading alone lost three live sweeps to a wordy yes (27 Oct, 30 Oct and 5 Nov 2026:
 * "Yes, please, I would very much like to keep going with getting the TV on the wall" kept the stop,
 * and the customer was never written to again). A question in another sentence does not unsay the
 * yes: "Yes." then "What was the price?" as two messages always lifted the stop.
 */
export function isClearYes(text: string | null | undefined): boolean {
  const said = (text ?? '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"');
  if (/\b(?:whether|decide|deciding|thinking about|considering|wondering|should we)\b/.test(said)) {
    return false;
  }
  for (const removal of said.matchAll(/\b(?:remove|delete|erase|wipe|take|drop|unsubscribe|opt\s+out)\b/g)) {
    const following = (said.slice(removal.index + removal[0].length).match(/\b[a-z]+\b/g) ?? []).slice(0, 6);
    if (removal[0] === 'take' && !following.includes('off')) continue;
    if (
      following.some((word) => /^(?:list|database)$/.test(word)) ||
      /^(?:me|us)$/.test(following[0] ?? '') ||
      following.some(
        (word, i) =>
          /^(?:me|us|my|our|this|the)$/.test(word) &&
          /^(?:number|phone|mobile|details|data|information|info|contact|name|email|record)$/.test(
            following[i + 1] ?? '',
          ),
      )
    )
      return false;
  }
  const rest = said.replace(TAKES_STOP_BACK, (match: string, offset: number) => {
    if (
      /^(?:sent|typed|wrote|pressed|hit|put|texted)\b/.test(match) &&
      !/\b(?:mistake|accident|error)\b/.test(match) &&
      !/\bmy (?:son|daughter|child|kid|husband|wife|partner)\s+$/.test(said.slice(0, offset))
    ) {
      return match;
    }
    return ' ';
  });
  const contactBlock = String.raw`block(?:ed|ing)?\s+(?:you|us|me|my number|this number|the number|your number|these messages)\b`;
  const refusals = new RegExp(NOT_A_YES.source.replace(String.raw`block(?:ed|ing)?`, contactBlock), 'g');
  const qualifications = [...rest.matchAll(QUALIFIES_NOTHING)];
  for (const refusal of rest.matchAll(refusals)) {
    if (
      qualifications.some(
        (qualification) =>
          refusal.index >= qualification.index &&
          refusal.index + refusal[0].length <= qualification.index + qualification[0].length,
      )
    ) {
      continue;
    }
    if (
      refusal[0] === 'not' &&
      /^\s+block\b/.test(rest.slice(refusal.index + refusal[0].length)) &&
      !new RegExp(`^\\s+${contactBlock}`).test(rest.slice(refusal.index + refusal[0].length))
    ) {
      continue;
    }
    return false;
  }
  if (!CARRY_ON.test(rest) && onlyConsentWords(rest)) return true;
  // Each sentence with its closing mark, so a questioning "Yes?" is told from a yes.
  const sentences = rest.match(/[^.!?;\n]+[.!?;\n]*/g) ?? [];
  return sentences.some((sentence) => {
    if (/\?\s*$/.test(sentence)) return false;
    const words = wordsOf(sentence).join(' ');
    const carryOn = String.raw`(?:carry on|continue|keep going|keep hearing|go ahead|keep in touch|keep (?:me|us) (?:posted|updated|informed|in the loop)|stay in touch)`;
    const adverbs = String.raw`(?:(?:still|really|very much)\s+){0,3}`;
    return (
      OPENS_WITH_YES.test(words) ||
      (WISH_TO_CARRY_ON.test(words) && new RegExp(`^${carryOn}\\b`).test(words)) ||
      new RegExp(
        `\\b(?:please\\s+|i(?:'d| would)?\\s+(?:do\\s+)?${adverbs}(?:want to|like to|wish to|am happy to|am keen to)\\s+)${adverbs}${carryOn}\\b`,
      ).test(words) ||
      /\bi(?:'d| would)\s+still like to hear\b/.test(words)
    );
  });
}

const THANKS = new Set([
  'ok',
  'okay',
  'k',
  'kk',
  'thanks',
  'thank',
  'you',
  'thx',
  'ty',
  'ta',
  'cheers',
  'fine',
  'noted',
  'cool',
]);

/**
 * Whether a message only acknowledges ("Thanks", "Ok", "👍"). After a stop that is not the customer
 * writing again as if they did not mean it, so it is not asked the stop's question (ruling 277).
 */
export function isBareAcknowledgement(text: string | null | undefined): boolean {
  if (!(text ?? '').trim()) return false;
  return wordsOf(text).every((word) => THANKS.has(word));
}

/**
 * The reply the offer to refuse quote reminders asks for, and nothing else: "NO REMINDERS" in any case,
 * with at most a full stop or an exclamation mark after it (HAO-2015). It is recorded as the refusal
 * with no model asked, since the offer's own words (`REMINDER_OPT_OUT_LINE`) name it; anything more,
 * "No reminders?" included, is read like any other message. An email counts only with no subject or
 * as a reply ("Re: ...") to one of ours, `replyTo`: a subject of its own may say something more.
 */
export function isBareReminderRefusal(
  message: { subject?: string | null; body: string | null | undefined },
  replyTo: readonly (string | null)[] = [],
): boolean {
  if (!/^\s*no reminders[.!]?\s*$/i.test(message.body ?? '')) return false;
  const subject = (message.subject ?? '').trim();
  if (!subject) return true;
  const unprefixed = (text: string) =>
    text
      .replace(/^(?:\s*re\s*:)+/i, '')
      .trim()
      .toLowerCase();
  const theirs = unprefixed(subject);
  return (
    theirs !== subject.toLowerCase() && replyTo.some((ours) => !!ours?.trim() && unprefixed(ours) === theirs)
  );
}
