/**
 * A clear yes to marketing, said in a chat. Only words that ask for offers, news or updates outright
 * count: a bare "yes" answers whatever was asked before it, and no line of ours asks this question yet,
 * so it is never read as marketing consent. Anything that refuses, stops, doubts, puts a condition on
 * it, puts it off or asks a question is no clear yes, and the person is not asked again.
 */
const normal = (text: string) => text.toLowerCase().replace(/[‘’]/g, "'");

/** What they ask us to send: offers, deals, news, updates. */
const MARKETING_THING =
  /\b(?:offers?|deals?|discounts?|promotions?|promos?|vouchers?|newsletters?|marketing|news|updates)\b/;

/** The wish to receive it, said outright. */
const WISH_TO_RECEIVE =
  /\b(?:send me|text me|message me|email me|whatsapp me|keep me (?:posted|updated|informed|in the loop)|sign me up|add me|put me on|count me in|(?:i'?d|i would) (?:like|love) to (?:hear|get|receive|know)|i want to (?:hear|get|receive|know)|(?:i'?m|i am) (?:happy|keen|interested) to (?:hear|get|receive))\b/;

/** Any refusal, stop, doubt, condition or putting off: the message is then no clear yes. */
const NOT_A_YES =
  /\b(?:no|nope|nah|not|never|cannot|nothing|nobody|\w+n't|dont|wont|cant|stop(?:s|ped|ping)?|unsubscribe|opt(?:ing|ed)? out|remove me|spam|if|unless|but|except|depends|maybe|perhaps|might|unsure|later|tomorrow|eventually|until|when|next (?:week|month|year)|for now|too many)\b/;

/** Whether the message clearly says yes to receiving marketing from us. */
export function detectMarketingYes(text: string | null | undefined): boolean {
  const said = normal(text ?? '');
  if (!said || said.length > 400 || said.includes('?')) return false;
  return MARKETING_THING.test(said) && WISH_TO_RECEIVE.test(said) && !NOT_A_YES.test(said);
}
