/**
 * A customer's own opt-in to marketing, written in a chat. Only words that ask for Handy's offers,
 * deals, newsletter or marketing outright count (rule O6): "send me your offers", "sign me up for the
 * newsletter". A bare "yes" answers whatever was asked before it and no line of ours asks this
 * question, so it is no consent; nor is a request for an update on their own job, a limit to one
 * channel or one kind of message, a question, a refusal, a condition, or words quoted from an earlier
 * message in an email.
 */
const normal = (text: string) => text.toLowerCase().replace(/[‘’]/g, "'");

/**
 * What the sender wrote, without the earlier message an email reply quotes below it: lines starting
 * with ">" and everything from the "On … wrote:" or "Original Message" line down.
 */
export function ownWords(text: string | null | undefined): string {
  const lines: string[] = [];
  for (const line of (text ?? '').split(/\r?\n/)) {
    if (/^\s*(?:on\b.{0,200}\bwrote:?|-{2,}\s*original message\s*-{2,}|from:\s.+)\s*$/i.test(line)) break;
    if (!/^\s*>/.test(line)) lines.push(line);
  }
  return lines.join('\n').trim();
}

/** What they ask for, as marketing: not "updates" or "news" about their own job. */
const THING = String.raw`(?:(?:special |latest |exclusive |seasonal )?(?:offers?|deals?|discounts?|promotions?|promos?|vouchers?)|(?:the |your |a )?newsletters?|(?:your |any |the )?marketing(?: (?:messages?|emails?|texts?))?)`;

/** The wish to receive it, said outright, with the marketing thing as its object. */
const OPT_IN = new RegExp(
  [
    String.raw`\b(?:send|text|message|email|whatsapp) me (?:all |any |some |more )?(?:of )?(?:your |handy(?: services)?'?s? |the )?${THING}\b`,
    String.raw`\b(?:sign|add|put) me (?:up )?(?:for|to|on) (?:your |the |handy(?: services)?'?s? )?(?:mailing list|${THING})\b`,
    String.raw`\b(?:i'?d|i would|i) (?:like|love|want) to (?:hear about|get|receive) (?:your |the |any )?${THING}\b`,
    String.raw`\b(?:i )?(?:opt|subscribe) (?:me )?in(?:to)? (?:to )?(?:your |the )?${THING}\b`,
  ].join('|'),
);

/** Any refusal, stop, doubt, condition, limit or putting off: the message is then no clear opt-in. */
const NOT_A_YES =
  /\b(?:no|nope|nah|not|never|cannot|nothing|nobody|\w+n't|dont|wont|cant|stop(?:s|ped|ping)?|unsubscribe|opt(?:ing|ed)? out|remove me|spam|if|unless|but|except|only|just|depends|maybe|perhaps|might|unsure|later|tomorrow|eventually|until|when|next (?:week|month|year)|for now|too many|about my|about the|about our|my (?:booking|quote|job|visit|order))\b/;

/** Whether the customer's own words clearly opt in to receiving marketing from us. */
export function detectMarketingYes(text: string | null | undefined): boolean {
  const said = normal(ownWords(text));
  if (!said || said.length > 400 || said.includes('?')) return false;
  return OPT_IN.test(said) && !NOT_A_YES.test(said);
}
