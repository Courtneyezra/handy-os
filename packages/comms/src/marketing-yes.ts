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

/**
 * The wish to receive it, said outright by the sender as the whole of what they wrote: an opening
 * greeting or "yes" and a closing thanks are allowed, nothing else. A channel-naming verb ("email me")
 * is no match, because consent here is not limited to one channel, and a wish the ledger cannot
 * represent as given is not recorded as given.
 */
const OPT_IN = new RegExp(
  '^' +
    String.raw`(?:(?:hi|hello|hey|yes|yeah|yep|ok|okay|sure|please|thanks|thank you)[\s,.!-]*)*` +
    '(?:' +
    [
      String.raw`(?:send|add) me (?:all |any |some |more )?(?:of )?(?:your |handy(?: services)?'?s? |the )?${THING}`,
      String.raw`(?:sign|add|put) me (?:up )?(?:for|to|on) (?:your |the |handy(?: services)?'?s? )?(?:mailing list|${THING})`,
      String.raw`(?:i'?d|i would|i) (?:like|love|want) to (?:hear about|get|receive) (?:your |the |any )?${THING}`,
      String.raw`(?:i )?(?:opt|subscribe) (?:me )?in(?:to)? (?:to )?(?:your |the )?${THING}`,
    ].join('|') +
    ')' +
    String.raw`[\s,.!-]*(?:please|thanks|thank you|cheers)?[\s.!]*$`,
);

/** Quotation marks mean somebody else's words, as in a pasted advert: not the sender's own wish. */
const REPORTED = /["“”«»]/;

/** Any refusal, stop, doubt, condition, limit or putting off: the message is then no clear opt-in. */
const NOT_A_YES =
  /\b(?:no|nope|nah|not|never|cannot|nothing|nobody|\w+n't|dont|wont|cant|stop(?:s|ped|ping)?|unsubscribe|opt(?:ing|ed)? out|remove me|spam|if|unless|but|except|only|just|depends|maybe|perhaps|might|unsure|later|tomorrow|eventually|until|when|next (?:week|month|year)|for now|too many|about my|about the|about our|my (?:booking|quote|job|visit|order))\b/;

/** Whether the customer's own words clearly opt in to receiving marketing from us. */
export function detectMarketingYes(text: string | null | undefined): boolean {
  const said = normal(ownWords(text));
  if (!said || said.length > 400 || said.includes('?')) return false;
  return OPT_IN.test(said) && !NOT_A_YES.test(said) && !REPORTED.test(said);
}
