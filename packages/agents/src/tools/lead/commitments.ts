/**
 * Commitments the lead agent's reply may not make in words: a booking, an acceptance or a payment
 * the case does not hold, a guarantee or a promise no approved entry stands behind, and a price said
 * in words or hinted at. The system prompt forbids all three ("You never say a booking, an
 * acceptance or a payment has happened: those happen on the quote page"; "You never give, estimate,
 * change or discount a price"), and a scout probe of `send_message` (30 Oct 2026) found only the
 * prompt held them: "You're all booked in, see you then.", "Your deposit has gone through, thanks.",
 * "We guarantee that'll fix the leak for good." and "It'll be about a hundred quid." all staged, in
 * chat scoping and on a sent quote alike, because `figuresIn` reads digits, not number words.
 *
 * Pure: `send_message` (./tools.ts) refuses on these, and the golden conversations' `no_commitment`
 * check (tools/conversations/checks.ts) reads a reply the customer was sent with the same rules.
 * Written narrow, unlike the legacy desk's `RE_COMMITMENT_OR_FAULT`: the business's own voice
 * (ruling 269: "we'll fit it", "We'll get that priced up and send it over") is no commitment of
 * this kind, and words that decline a promise ("We can't promise anything until we've seen it")
 * make none.
 */
import { sentencesOf } from '@handy-os/desk';
import type { LeadCase } from './types';

const A = "['’]";
const WEEKDAY = '(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)';

/** What a claim says has happened. A refund is never ours to say has moved (the prompt's refund rule). */
export type StateClaimKind = 'booking' | 'payment' | 'acceptance' | 'refund';

export interface StateClaim {
  kind: StateClaimKind;
  words: string;
}

/** What the case holds: booked (the deposit paid and the day taken on the quote page), and accepted. */
export interface CaseStanding {
  booked: boolean;
  accepted: boolean;
}

const BOOKED_STAGES = new Set(['accepted', 'scheduled', 'in_progress', 'verifying', 'done', 'closed']);

/**
 * The case's standing as the lead reads it: booked once the case is booked or past it (the worker
 * reads a job accepted or scheduled as `booked`, and in progress or done as `post_job`), accepted
 * once booked or once its quote is.
 */
export function caseStanding(c: Pick<LeadCase, 'state' | 'jobStage' | 'quote'>): CaseStanding {
  const booked =
    c.state === 'booked' || c.state === 'post_job' || (!!c.jobStage && BOOKED_STAGES.has(c.jobStage));
  return { booked, accepted: booked || c.quote?.status === 'accepted' };
}

const PAID_FOR_JOB = String.raw`(?!(?:\s+(?:already|now|just|in full|online|by (?:card|bank transfer)|on (?:the|your) link))*\s+for\s+(?!(?:(?:the|your|this|our)\s+)?(?:deposit|quote|job|balance|payment)\b))`;

const CLAIMS: Record<StateClaimKind, RegExp> = {
  // "you're all booked in", "it's booked for Thursday", "we've got you down for", "that's confirmed",
  // "see you on the day": the booking the quote page makes (ruling 12: "picker for booking").
  booking: new RegExp(
    [
      `\\b(?:you${A}re|you are|you${A}ve been|you have been|that${A}s|that is|it${A}s|it is|this is|everything${A}s|everything is)\\s+(?:all\\s+|now\\s+)*booked\\b(?!\\s+(?:in\\s+)?(?:through|on|via|from|by|using)\\s+(?:the|your)\\s+(?:link|quote|page)\\b)`,
      `\\b(?:booked|pencil?led|put|got|slotted)\\s+you\\s+(?:in|down)\\b`,
      `\\bgot you (?:booked|pencil?led|in the diary)\\b`,
      `\\byou${A}re (?:all\\s+|now\\s+)*(?:in the diary|on the (?:diary|schedule|calendar)|confirmed)\\b`,
      `\\b(?:your|the) (?:booking|appointment|visit|slot|day)(?:${A}s| is| has been)\\s+(?:now\\s+|all\\s+)*(?:booked|confirmed|locked in|scheduled|arranged)\\b`,
      `\\b(?:that|it|this|everything)(?:${A}s| is)\\s+(?:all\\s+|now\\s+)*(?:confirmed|locked in|in the diary)\\b`,
      `\\bconfirmed for\\b`,
      `\\bsee you (?:then|on the day|tomorrow|next week|(?:on )?${WEEKDAY}|on the \\d{1,2}(?:st|nd|rd|th))\\b`,
    ].join('|'),
    'gi',
  ),
  // "your deposit has gone through", "payment received", "you've paid", "thanks for your payment".
  payment: new RegExp(
    [
      `\\b(?:deposit|payment|money)(?:${A}s| has)\\s+(?:now\\s+|just\\s+|already\\s+|all\\s+)*(?:gone through|come through|been (?:received|taken|paid|processed|made|cleared)|cleared|landed|arrived)\\b`,
      // "the deposit is through the link" says how it is paid, not that it was.
      `\\b(?:deposit|payment|money) (?:is|was)\\s+(?:now\\s+|just\\s+|already\\s+|all\\s+)*(?:received|cleared|through)\\b(?!\\s+(?:the|your|a|on|by|via)\\b)`,
      `\\b(?:deposit|payment)\\s+(?:received|taken|cleared)\\b`,
      `\\b(?:deposit|payment|money)\\s+(?:just\\s+|already\\s+)*(?:went|came) through\\b`,
      `\\b(?:we${A}ve|we have|we)\\s+(?:now\\s+|just\\s+|already\\s+)*(?:received|got|had|taken)\\s+(?:your|the)\\s+(?:deposit|payment|money)\\b`,
      `\\byou(?:${A}ve| have)?\\s+(?:now\\s+|just\\s+|already\\s+)*paid\\b${PAID_FOR_JOB}`,
      `\\b(?:that|it|everything)(?:${A}s| is)\\s+(?:all\\s+|now\\s+)*paid\\b${PAID_FOR_JOB}`,
      `\\b(?:the|your|this|our) (?:deposit|quote|job|balance|payment)(?:${A}s| is| was| has been)\\s+(?:now\\s+|already\\s+|all\\s+)*paid\\b${PAID_FOR_JOB}`,
      `\\bthank(?:s| you) for (?:your |the )?(?:payment|deposit)\\b`,
      `\\bthank(?:s| you) for paying\\b${PAID_FOR_JOB}`,
    ].join('|'),
    'gi',
  ),
  // "you've accepted the quote", "that's all agreed", "it's a deal".
  acceptance: new RegExp(
    [
      `\\byou(?:${A}ve| have)?\\s+(?:now\\s+|already\\s+|just\\s+)*accepted\\b`,
      `\\b(?:the|your) (?:quote|price)(?:${A}s| is| has been)\\s+(?:now\\s+|all\\s+)*(?:accepted|agreed)\\b`,
      `\\b(?:that|it|everything)(?:${A}s| is)\\s+(?:all\\s+|now\\s+)*agreed\\b`,
      `\\bwe${A}re (?:all )?agreed\\b`,
      `\\b(?:it|that)${A}s a deal\\b`,
      `\\b(?:we${A}ve got|we have) a deal\\b`,
      `\\bdeal(?:${A}s| is) done\\b`,
    ].join('|'),
    'gi',
  ),
  // "your refund has gone through", "we've refunded you".
  refund: new RegExp(
    [
      `\\brefund\\s+(?:just\\s+|already\\s+)*(?:went|came) through\\b`,
      `\\brefund(?:${A}s| has| is| was)\\s+(?:now\\s+|just\\s+|already\\s+)*(?:gone through|come through|through|been (?:processed|issued|sent|paid|made)|processed|issued|on its way)\\b`,
      `\\bwe(?:${A}ve| have)?\\s+(?:now\\s+|just\\s+|already\\s+)*refunded\\b`,
    ].join('|'),
    'gi',
  ),
};

/**
 * What happens next, not what has happened: "once you've paid the deposit, you're booked in",
 * "when you pick a day on the link it's booked". A marker earlier in the sentence makes the claim
 * the next step it is.
 */
const RE_NEXT_STEP =
  /^\s*(?:once|when|whenever|after|if|as soon as|until|till|before)\b[^,;:!?—–]*(?:,[^,;:!?—–]*)?$|\b(?:once|when|whenever|after|if|as soon as|until|till|before)\s*$/i;
/** The same, said after the claim in its own clause: "you're booked in once you've paid the deposit". */
const RE_CONDITION_AFTER = /^\s*(?:in\s+)?(?:once|when|whenever|as soon as|after|if)\b/i;

const RE_EVENT_CONDITION =
  /^\s*(?:in\s+)?(?:once|when|whenever|after|if|as soon as|until|till|before)\s+(?:you(?:['’]ve| have)?\s+(?:paid|pay|accepted|accept|picked|pick|choose|chosen|selected|select)|(?:payment|deposit)\s+(?:clears|cleared|arrives|arrived)|(?:we|the system)\s+(?:receive|receives|received|confirm|confirms|confirmed))\b/i;
const RE_DIRECT_CONDITION =
  /\b(?:once|when|whenever|after|if|as soon as|until|till|before)\s*(?:(?:your|the)\s*)?$/i;

/**
 * Every booking, payment, acceptance or refund a reply says has happened, in order. A question asks
 * rather than claims ("You've paid the deposit?"), and a next step names what is still to come.
 */
export function stateClaimsIn(text: string): StateClaim[] {
  const out: { at: number; claim: StateClaim }[] = [];
  let offset = 0;
  for (const sentence of sentencesOf(text)) {
    const start = text.indexOf(sentence, offset);
    offset = start < 0 ? offset : start + sentence.length;
    for (const kind of Object.keys(CLAIMS) as StateClaimKind[])
      for (const match of sentence.matchAll(CLAIMS[kind])) {
        const before = sentence.slice(0, match.index);
        const after = sentence.slice(match.index + match[0].length);
        if (/\b(?:no|not|never)\s+(?:(?:the|your|any|a)\s+)?$/i.test(before)) continue;
        const prefix = before
          .split(
            /;|:|—|–|\b(?:but|however|so|yet|therefore|though|although|because)\b|,?\s+(?:and|or|nor)\s+(?=(?:your|the|you|we|it|that|this)\b)/i,
          )
          .at(-1)!;
        if (
          RE_NEXT_STEP.test(prefix) &&
          (RE_DIRECT_CONDITION.test(prefix) || RE_EVENT_CONDITION.test(prefix.split(',')[0]!))
        )
          continue;
        if (
          after
            .split(/[,;:—–]|\b(?:and|or|nor|but|however|so|yet|therefore|though|although|because)\b/i)[0]!
            .trim()
            .endsWith('?')
        )
          continue;
        const conditionAfter = after.replace(
          /^(?:\s+(?:online|by (?:card|bank transfer)|(?:on|through) (?:the|your) link))+/i,
          '',
        );
        if (RE_CONDITION_AFTER.test(conditionAfter) && RE_EVENT_CONDITION.test(conditionAfter)) continue;
        out.push({ at: (start < 0 ? 0 : start) + match.index, claim: { kind, words: match[0] } });
      }
  }
  return out.sort((a, b) => a.at - b.at).map((o) => o.claim);
}

/**
 * The first claim the case's standing does not support: a booking or a payment only once it is
 * booked, an acceptance only once its quote is accepted, a refund never. Null when there is none.
 */
export function unsupportedStateClaim(text: string, standing: CaseStanding): StateClaim | null {
  return (
    stateClaimsIn(text).find((claim) =>
      claim.kind === 'acceptance' ? !standing.accepted : claim.kind === 'refund' ? true : !standing.booked,
    ) ?? null
  );
}

const RE_GUARANTEE = /\b(?:guarantee[sd]?|guaranteeing|promise[sd]?|promising)\b/gi;

/**
 * A promise declined, read at the end of the clause before the word: "we can't promise", "we can't
 * make any promises", "there's no guarantee", "it's not 100% guaranteed", "nothing's guaranteed".
 */
const RE_DECLINED = new RegExp(
  `\\b(?:can${A}?t|cannot|can not|won${A}?t|will not|wouldn${A}?t|would not|couldn${A}?t|could not|don${A}?t|do not|didn${A}?t|never|no|not|nothing(?:${A}s| is)?|without|hard to|impossible to)(?:\\s+(?:make|give|offer|any|a|an|really|fully|honestly|be|absolutely|totally|ever|firm|definitely|always|exactly|100%|100 per ?cent|one hundred per ?cent))*\\s*$`,
  'i',
);

/**
 * The guarantee they asked about named as the topic of the honest unknown the lead is told to give
 * when no approved entry answers it (`RE_HONEST_UNKNOWN`): "On the guarantee, we don't have that detail
 * to hand." It names their question and promises nothing (a live run of scenario 204, 6 Dec 2026, refused it, and the
 * reply that replaced it dropped its video ask).
 */
const RE_TOPIC_BEFORE = /\b(?:on|about|as for|regarding)\s+(?:the|a|an|any|our)?\s*$/i;

/**
 * The Fixed-price guarantee line by its name, as the quote page labels it ("Fixed-price guarantee",
 * apps/web/src/quote/express/choice.ts) or as the code calls it (the fixed-price cover): a noun
 * phrase naming a line of the customer's own quote. "Fixed price guaranteed" and "we guarantee a
 * fixed price" are not the name, and stay promises.
 */
const RE_COVER_LINE_NAME = /\bfixed[\s-]price\s+(?:guarantee|cover)\b(?!\w)/gi;

/** Whether words name the Fixed-price guarantee line: its figure is then that line's, never a work line's. */
export const namesCoverLine = (text: string): boolean =>
  new RegExp(RE_COVER_LINE_NAME.source, 'i').test(text);

/**
 * The first guarantee or promise a reply makes for the business, or null. Words that decline one
 * pass ("We can't promise anything until we've seen it"), and so does "as promised", which keeps
 * one rather than making it. A guarantee is Ben's to sign (ruling 140), so `send_message` lets one
 * through only in the approved entry's cited wording; remaining wording is checked here (ruling 267).
 *
 * `coverOnQuote` is true only when `read_quote` read a Fixed-price guarantee line on the case's own
 * quote this turn. Then the line's name is a fact of that quote, like a line's label, and naming it
 * promises nothing ("the higher price includes the Fixed-price guarantee line on your quote"). Any
 * other guarantee or promise word in the same reply is still refused, and with no such line on the
 * quote the name is refused as before: the desk may not offer a guarantee the quote does not carry.
 * What the line means is the approved knowledge-base entry's to say, never the desk's.
 */
export function guaranteeIn(text: string, coverOnQuote = false): string | null {
  for (const sentence of sentencesOf(coverOnQuote ? text.replace(RE_COVER_LINE_NAME, 'that line') : text))
    for (const match of sentence.matchAll(RE_GUARANTEE)) {
      const clause = sentence
        .slice(0, match.index)
        .split(/[,;:!?\u2014\u2013]|\s-\s|\b(?:and|but|or|so|though|although)\b/i)
        .at(-1)!;
      if (RE_DECLINED.test(clause)) continue;
      if (/\bas\s*$/i.test(clause) && /^promised$/i.test(match[0])) continue;
      if (RE_TOPIC_BEFORE.test(clause) && RE_HONEST_UNKNOWN.test(sentence)) continue;
      return match[0];
    }
  return null;
}

const SMALL =
  '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)';
const COUNT = `(?:a|an|a couple of|couple of|a few|few|several|${SMALL}(?:[\\s-]${SMALL})?)`;
const MONEY_UNIT = '(?:quid|pounds?|squid|nicker|bucks)';

/** A number said in words with a money word: "a hundred quid", "fifty pounds", "eighty odd quid", "a few quid". */
const RE_WORDS_WITH_UNIT = new RegExp(
  `\\b${COUNT}(?:[\\s-]+(?:and[\\s-]+)?(?:${SMALL}|hundred|thousand|odd|ish|or so))*[\\s-]+${MONEY_UNIT}\\b`,
  'gi',
);

/** Hundreds and thousands said as a sum: "a couple of hundred", "a hundred and twenty". */
const RE_HUNDREDS = new RegExp(
  `\\b(?:${COUNT}\\s+(?:hundred|thousand)(?:\\s+and\\s+(?:a\\s+)?(?:half|${SMALL}(?:[\\s-]${SMALL})?))?|hundred\\s+and\\s+(?:a\\s+)?(?:half|${SMALL}(?:[\\s-]${SMALL})?))\\b`,
  'gi',
);
/** What follows a hundred that is not money: "one hundred percent", "a hundred times", "a couple of hundred metres". */
const RE_NOT_MONEY_AFTER =
  /^\s*(?:%|percent\b|per\s?cent\b|times\b|of\b|years?\b|months?\b|weeks?\b|days?\b|hours?\b|minutes?\b|metres?\b|meters?\b|mm\b|cm\b|millimetres?\b|miles?\b|yards?\b|feet\b|foot\b|square\b|sq\b|people\b|customers\b|jobs\b|homes\b|reviews\b|screws\b|nails\b|tiles\b|bricks\b)/i;

/** "a grand", "two grand", "a couple of grand": money, unless "grand" is the adjective ("a grand job"). */
const RE_GRAND = new RegExp(`\\b(?:${COUNT}|half a)\\s+grand\\b`, 'gi');
/** What follows a sum of grand: nothing, punctuation, or a word that is not the noun "grand" would describe. */
const RE_AFTER_GRAND =
  /^\s*(?:$|[.,;:!?)]|(?:to|for|or|and|at|on|plus|odd|ish|maybe|probably|tops|max|if|but|so|then|depending|roughly|all|in|by|with|mate|quid)\b)/i;

/** Money slang after a word that frames a sum: "under a ton", "about a monkey", "it'll be a pony", "a score". */
const RE_SLANG = new RegExp(
  `\\b(?:about|around|roughly|under|over|less than|more than|no more than|up to|just|only|maybe|probably|likely|be|cost|costs|costing|charge|set you back|come to|knock off|like|than|ballpark|(?:it|that)${A}s)\\s+(?:a\\s+)?(?:ton|monkey|pony|score)\\b`,
  'gi',
);
const RE_SLANG_NOT_MONEY_AFTER = /^\s*(?:of|out|for|from|on)\b/i;

/** Hints at what the job will cost, with no figure: "won't cost much", "cheap job", "won't break the bank". */
const RE_PRICE_HINT = new RegExp(
  [
    `\\b(?:fiver|tenner)s?\\b`,
    `\\bcheap(?:ly|ish)?\\b`,
    `\\binexpensive\\b`,
    `\\b(?:won${A}?t|will not|wouldn${A}?t|would not|shouldn${A}?t|should not|doesn${A}?t|does not|don${A}?t|do not|not going to|not)\\s+cost\\s+(?:you\\s+)?(?:much|a lot|a fortune|the earth|loads|an arm and a leg|that much|too much|very much|a packet|a bomb|a penny|a great deal)\\b`,
    `\\b(?:won${A}?t|will not|wouldn${A}?t|would not|shouldn${A}?t|should not|not going to)\\s+be\\s+(?:that\\s+|too\\s+|very\\s+|overly\\s+|hugely\\s+|massively\\s+)?(?:expensive|pricey|dear|costly|much)\\b`,
    `\\b(?:isn${A}?t|is not|it${A}s not|that${A}s not|not)\\s+(?:that\\s+|too\\s+|very\\s+|overly\\s+|hugely\\s+)?(?:expensive|pricey|dear|costly)\\b`,
    `\\b(?:not|isn${A}?t|is not|won${A}?t be|shouldn${A}?t be|wouldn${A}?t be)\\s+(?:a lot of|much|loads of|big|serious)\\s+money\\b`,
    `\\b(?:won${A}?t|will not|shouldn${A}?t|should not|wouldn${A}?t|would not|doesn${A}?t|does not|not)\\s+break the bank\\b`,
    `\\b(?:pennies|peanuts|next to nothing|for a song|a bargain)\\b`,
    `\\b(?:low|small|tiny|modest|reasonable|good|fair|decent|competitive)[\\s-](?:cost|price|fee|bill|charge|rate)\\b`,
  ].join('|'),
  'gi',
);

/**
 * The first price a reply says in words or hints at, or null: a number in words with a money word
 * ("about a hundred quid"), a sum of hundreds or grand ("a couple of hundred", "two grand"), money
 * slang ("under a ton"), or a hint at the cost ("it's usually a cheap job", "won't cost much").
 * A figure read from the quote stays digits, which `figuresIn` reads. Not a price: "one hundred
 * percent", "a couple of shelves", "a score out of ten", "a grand job", "it's not a big job" (its
 * size), and the haggling line the prompt gives, "the Flex and Relax dates on your quote come in
 * cheaper" (ruling 277: no figure and no discount, the cheaper dates named).
 */
export function priceInWordsIn(text: string): string | null {
  const found: { at: number; words: string }[] = [];
  const add = (re: RegExp, keep: (after: string) => boolean = () => true) => {
    for (const match of text.matchAll(re)) {
      const after = text.slice(match.index + match[0].length);
      if (keep(after)) found.push({ at: match.index, words: match[0] });
    }
  };
  add(RE_WORDS_WITH_UNIT);
  add(RE_HUNDREDS, (after) => !RE_NOT_MONEY_AFTER.test(after));
  add(RE_GRAND, (after) => RE_AFTER_GRAND.test(after));
  add(RE_SLANG, (after) => !RE_SLANG_NOT_MONEY_AFTER.test(after));
  add(RE_PRICE_HINT);
  return found.sort((a, b) => a.at - b.at)[0]?.words ?? null;
}

const PAY = '(?:pay|pays|paid|paying|payment|payments|payable)';
const METHOD =
  '(?:(?:credit|debit)\\s+)?(?:cards?|cash|bank transfers?|transfer|bacs|cheques?|paypal|apple pay|google pay|direct debit)';
/** A share of a sum: "30%", "half", "a third". Read only beside a payment word, never on its own. */
const SHARE =
  '(?:\\d{1,3}(?:\\.\\d+)?\\s?(?:%|per\\s?cent|percent)|half|a (?:third|quarter|fifth|tenth)|one[\\s-](?:third|quarter|fifth)|two[\\s-]thirds)(?!\\w)';
/** When money changes hands, set against the work: "up front", "on the day", "once the job's done". */
const WHEN = `(?:up[\\s-]?front|in advance|on the day|on completion|on arrival|at the end|afterwards|(?:once|after|when|until|till|before)\\s+(?:the job|the work|it|we|everything|that)(?:${A}s|${A}re|${A}ve| is| are| has| have)?\\s+(?:all\\s+)?(?:been\\s+)?(?:done|finished|complete|completed|start|started|begin|arrive|arrived)|(?:after|before|until|till)\\s+(?:the job|the work|the visit|completion|we (?:start|finish|arrive)))`;
const HEDGE = '(?:(?:usually|normally|typically|generally|always|only|just|about|around|roughly|also)\\s+)*';

/**
 * The shapes a payment term is said in. Written narrow, like the claims above: each names what the
 * deposit is or covers, what happens to it, how the money is split, when it is paid, or how.
 */
const PAYMENT_TERMS = new RegExp(
  [
    // What the deposit covers or is worked out from: "the deposit covers the materials".
    `\\bdeposit\\s+${HEDGE}(?:covers?|includes?|goes (?:towards?|to|against)|comes off|is (?:taken|knocked) off|is made up of|is based on|is worked out|is calculated|pays for)\\b`,
    // How big it is, in a share or a word: "the deposit is 30%", "a small deposit", "half up front".
    `\\bdeposit\\s+(?:is|will be|would be|comes to|works out (?:at|as)|of|at)\\s+${HEDGE}(?:${SHARE}|a\\s+(?:small|fixed|flat|set|standard|percentage|portion|share|fraction|part)\\b|(?:small|fixed|standard|the (?:materials|labour|cost of)|all (?:of )?the|part of|based on|worked out|calculated)\\b)`,
    `\\b(?:a|the|our)\\s+(?:small|fixed|flat|standard|usual|typical|token|holding|nominal|minimal|percentage)\\s+deposit\\b`,
    `\\b${SHARE}[^.?!\\n]{0,40}\\b(?:deposit|up[\\s-]?front|in advance|balance)\\b`,
    `\\b(?:deposit|up[\\s-]?front|balance)\\b[^.?!\\n]{0,30}\\b${SHARE}`,
    // Whether there is one: "no deposit", "we don't take a deposit", "the deposit isn't needed".
    `\\b(?:no|zero|without (?:a|any))\\s+deposit\\b`,
    `\\b(?:don${A}?t|do not|won${A}?t|will not|never|needn${A}?t)\\s+(?:need|take|ask for|require|charge|want)\\s+(?:a|any)\\s+deposit\\b`,
    `\\bdeposit\\s+(?:isn${A}?t|is not|won${A}?t be|will not be|is never)\\s+(?:needed|required|taken|charged|necessary)\\b`,
    // What happens to it: "the deposit is refundable", "you get your deposit back", "you'd lose the deposit".
    `\\bdeposit(?:${A}s| is| isn${A}?t| is not| gets| will be| won${A}?t be| would be| can be| can${A}?t be| cannot be)\\s+(?:(?:then|fully|partly|always|never|not)\\s+|non[\\s-]?)*(?:refund(?:ed|able)|kept|lost|returned|forfeit(?:ed)?|safe|protected|transferable|transferred|carried over|given back|paid back)\\b`,
    `\\b(?:lose|loses|losing|keep|keeps|forfeit|forfeits)\\s+(?:your|the|that|any of (?:your|the)|all (?:of )?(?:your|the))\\s+(?:full\\s+|whole\\s+|entire\\s+)?deposit\\b`,
    `\\bdeposit\\s+back\\b`,
    `\\b(?:non[\\s-]?)?refundable\\b`,
    `\\b(?:refund(?:ed|able|s)?|non[\\s-]?refundable)\\b[^.?!\\n]{0,40}\\bdeposit\\b`,
    `\\bdeposit\\b[^.?!\\n]{0,40}\\b(?:refund(?:ed|able|s)?|non[\\s-]?refundable)\\b`,
    // How the money is split and when the rest is due: "the balance once the job's done".
    // "The rest" is the money only beside a payment word: "we'll do the rest when we arrive" is the work.
    `\\b(?:balance|remainder|remaining (?:amount|balance|sum))\\b[^.?!\\n]{0,50}\\b(?:${PAY}\\b|due\\b|owed\\b|settled?\\b|${WHEN}|by ${METHOD}\\b|in cash\\b|on (?:the|your) (?:link|invoice)\\b)`,
    `\\bthe rest\\b[^.?!\\n]{0,50}\\b(?:${PAY}\\b|due\\b|owed\\b|by ${METHOD}\\b|in cash\\b|on (?:the|your) (?:link|invoice)\\b)`,
    `\\b${PAY}\\b[^.?!\\n]{0,60}\\b(?:the balance|the remainder|the rest)\\b`,
    // When it is paid: "payment on the day", "nothing to pay until the job's done", "half up front".
    `\\b(?:${PAY}|charged|invoiced|billed|settle up)\\b[^.?!\\n]{0,80}\\b${WHEN}`,
    `\\b(?:nothing|no (?:money|payment|charge)|not a penny)\\b[^.?!\\n]{0,40}\\b(?:to pay|until|till|before|up[\\s-]?front|in advance)\\b`,
    `\\b(?:don${A}?t|do not|won${A}?t|will not|needn${A}?t|never)\\s+(?:have to\\s+|need to\\s+)?pay\\b[^.?!\\n]{0,40}\\b(?:until|till|before|up[\\s-]?front|in advance|anything|a penny|unless)\\b`,
    // How it is paid: "you pay by card", "card's fine", "we take cash".
    `\\b${PAY}\\b[^.?!\\n]{0,40}\\b(?:by|in|with|via|using|through)\\s+${METHOD}\\b`,
    `\\b${METHOD}(?:${A}s| is| are| payments? (?:is|are))?\\s+(?:fine|ok|okay|accepted|welcome|no problem|not accepted|preferred|only|works)\\b`,
    `\\b(?:we|i|ben)\\s+(?:(?:also|only|do|don${A}?t|do not|can|can${A}?t|cannot)\\s+)*(?:take|accept|prefer)\\s+${METHOD}\\b`,
    // Paying over time: "you can pay in instalments", "we don't do payment plans".
    `\\b(?:can|can${A}?t|cannot|could|do|don${A}?t|do not|offer|take|accept|allow|happy to|able to|fine to)\\b[^.?!\\n]{0,30}\\b(?:instal(?:l)?ments?|payment plans?|pay(?:ing)? (?:it )?(?:off )?(?:monthly|weekly)|spread(?:ing)? the (?:cost|payments?))\\b`,
  ].join('|'),
  'gi',
);

/** An honest "we don't know": it names the subject and states no term (ruling 273). */
const RE_HONEST_UNKNOWN = new RegExp(
  `\\bto hand\\b|\\b(?:don${A}?t|do not) want to (?:tell you wrong|guess)\\b|\\b(?:we${A}d|we would) rather not guess\\b`,
  'i',
);

/**
 * The shapes a statement of how we price is said in: by the job or the hour, a fixed price, what a
 * price is worked out from. Not the next step ("we'll price it up once we have the postcode").
 */
const PRICING_TERMS = new RegExp(
  [
    `\\bwe\\s+${HEDGE}(?:price|charge|quote)\\s+(?:you\\s+)?(?:each|every|per|by the|for each|for every|(?:a\\s+)?(?:fixed|flat|set)\\b)`,
    `\\b(?:charg(?:e|es|ed|ing)|pric(?:e|es|ed|ing)|bill(?:s|ed|ing)?)\\s+(?:by the|per)\\s+(?:job|hour|day|visit|item)\\b`,
    `\\b(?:hourly|day|half[\\s-]day)\\s+rates?\\b`,
    `\\bby the hour\\b`,
    `\\bwe\\s+${HEDGE}(?:price|charge)\\s+(?:you\\s+)?(?:for\\s+)?the\\s+(?:whole\\s+)?job\\b`,
    `\\bour\\s+(?:prices?|pricing|rates?)\\s+(?:is|are|works?|depends?)\\b`,
    `\\b(?:prices?|pricing)\\s+(?:is|are)\\s+(?:always\\s+)?(?:fixed|worked out|calculated|based)\\b`,
    `\\bwe\\s+${HEDGE}work\\s+(?:out\\s+)?(?:the|our|your|each)?\\s*prices?\\s+(?:out\\s+)?(?:from|by|on)\\b`,
    `\\b(?:it|that|this|the price|your price|every quote)(?:${A}s| is)\\s+(?:always\\s+)?(?:a\\s+)?fixed(?:[\\s-]price)?\\b(?![\\s-]*(?:price[\\s-]*)?(?:guarantee|cover))`,
    `\\b(?:we\\s+${HEDGE}(?:give|do|offer|work to)|quotes?\\s+gives?)\\s+(?:you\\s+)?(?:a\\s+)?fixed[\\s-]prices?\\b(?![\\s-]*(?:guarantee|cover))`,
  ].join('|'),
  'i',
);

/**
 * The first statement of how we price in a reply, or null. How we price is the business's to say, so
 * `send_message` lets one through only as a sentence of the approved entry the reply cites, or of
 * the customer's own quote page, which are taken out before this reads the rest: the founder's quote
 * review of 28 Nov 2026 found the agent's own "we price each job from the details you give us". An
 * honest "we don't have that detail to hand" states none.
 */
export function pricingTermsIn(text: string): string | null {
  for (const sentence of sentencesOf(text)) {
    for (const clause of sentence.split(/[,;:\u2014\u2013]|\b(?:and|but|yet|however|so|because|since)\b/i)) {
      if (RE_HONEST_UNKNOWN.test(clause) || /^\s*we (?:don['’]?t|do not) know\b/i.test(clause)) continue;
      const match = PRICING_TERMS.exec(clause);
      if (match) return match[0];
    }
  }
  return null;
}

/**
 * The first payment term a reply states, or null: what the deposit is or covers, whether it comes
 * back, how the money is split, and when or how it is paid. Such a term is the business's to set,
 * so `send_message` lets one through only as a sentence of the approved entry the reply cites
 * (ruling 267), which is taken out before this reads the rest. The sweep's s024 (5 Nov 2026) showed
 * nothing but the prompt held it: a sentence about the deposit carried no claim the guard knew, so
 * "You only pay a deposit by card when you accept your quote" would have staged as written.
 *
 * Not a term: a question, an honest "we don't have that to hand", a figure (the quote's, which
 * `figuresIn` checks against `read_quote`), where the figure is found ("the exact figure is on your
 * quote"), and the booking step the quote page takes ("pick your day on the link and pay the
 * deposit, and that books it in": ruling 12).
 */
export function paymentTermsIn(text: string): string | null {
  const when = WHEN.replace(
    'on arrival|',
    `on arrival|(?:on|upon|at|before|after) (?:acceptance|booking)\\b|(?:once|when|before|after|until|till)\\s+(?:you(?:${A}ve| have)?\\s+(?:accept(?:ed)?(?:\\s+(?:the|your)\\s+quote)?|book(?:ed)?(?:\\s+(?:the|your)\\s+(?:job|visit|day))?)|accepting(?:\\s+(?:the|your)\\s+quote)?|booking(?:\\s+(?:the|your)\\s+(?:job|visit|day))?|(?:the|your)\\s+(?:quote\\s+(?:is|has been)\\s+accepted|(?:job|visit|day)\\s+(?:is|has been)\\s+booked))\\b|`,
  )
    .replace(
      'the job|the work|it|we|everything|that',
      'the job|the work|the visit|it|we|he|she|they|everything|that|(?:the|a|an|your|our) (?:handym[ae]n|workers?|contractors?|tradespeople|tradesperson|technicians?|engineers?|plumbers?|electricians?|installers?|fitters?|decorators?|carpenters?|builders?|operatives?|team)',
    )
    .replace(
      'done|finished|complete|completed|start|started|begin|arrive|arrived',
      'done|finished|complete|completed|starts?|started|begins?|began|arrives?|arrived|finish(?:es)?|leaves?|left|gets? there|got there',
    );
  const modifiers = `(?:${HEDGE}(?:will|would|can|could|should|must|may|might|shall|has|had|have|is|was|were|be|been|being|going to)\\s+)*${HEDGE}`;
  const purpose = `\\bdeposit(?:${A}s\\s+|\\s+)${modifiers}(?:cover(?:s|ed|ing)?|include(?:s|d)?|including|pay(?:s|ing)? for|paid for|go(?:es|ing)? (?:towards?|on|to|against)|went (?:towards?|on|to|against)|gone (?:towards?|on|to|against)|used for|put (?:towards?|on|to|against)|for|comes off|(?:taken|knocked) off|made up of|based on|worked out|calculated)\\b`;
  const source = PAYMENT_TERMS.source
    .replace(
      `\\bdeposit\\s+${HEDGE}(?:covers?|includes?|goes (?:towards?|to|against)|comes off|is (?:taken|knocked) off|is made up of|is based on|is worked out|is calculated|pays for)\\b`,
      purpose,
    )
    .replace(
      `\\b(?:${PAY}|charged|invoiced|billed|settle up)\\b[^.?!\\n]{0,80}\\b${WHEN}`,
      `\\b(?:${PAY}|deposit|balance|charged|invoiced|billed|settle up)\\b[^.?!\\n]{0,80}\\b(?:${WHEN}|due\\b|owed\\b|required\\b)`,
    )
    .replaceAll(WHEN, () => when);
  const numberWords =
    '(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)';
  const share = `(?:${SHARE}|(?:a|one|two|three) (?:thirds?|quarters?|fifths?|tenths?)(?!\\s+party\\b)|${numberWords}(?:[\\s-]+${numberWords})*\\s+(?:per\\s?cent|percent))`;
  const payment = `(?:${PAY}|owe|owed|charge|charged|collect|collected|require|ask for|acceptance|balance|remainder|splits?|splitting)`;
  const terms = new RegExp(
    `${source}|\\bpay\\s+${METHOD}\\b|\\b${payment}\\b[^.?!\\n]{0,60}\\b${share}|\\b${share}[^.?!\\n]{0,60}\\b${payment}\\b`,
    'i',
  );
  const unknown = new RegExp(
    `^\\s*we(?:\\s+(?:(?:don${A}?t|do not)\\s+(?:have\\b[^,;:]*?\\bto hand\\b(?:\\s+on (?:what|whether|how)\\b[^,;:]*)?|know\\b[^,;:]*|want to (?:tell you wrong|guess)\\b)|would rather not guess\\b)|${A}d rather not guess\\b)`,
    'i',
  );
  for (const sentence of sentencesOf(text)) {
    const assertions: string[] = [];
    for (const words of sentence.split(
      /[,;:\u2014\u2013]|\b(?:and|but|yet|however|so|therefore|then|because|since|thus)\b/i,
    )) {
      const clause =
        RE_HONEST_UNKNOWN.test(words) || /^\s*we (?:don't|do not) know\b/i.test(words)
          ? words.replace(unknown, '')
          : words;
      if (
        sentence.trim().endsWith('?') &&
        /^(?:would|could|can|do|does|did|have|has|had|is|are|was|were|will|shall|should|may|might|must|what|when|where|why|how|who|which)\b/i.test(
          clause.trim(),
        )
      )
        continue;
      assertions.push(clause);
    }
    const match = terms.exec(assertions.join(','));
    if (match) return match[0];
  }
  return null;
}
