/**
 * The deterministic matchers the router and the guards read beside a model's reading: a booked date
 * asked to move, a question about dates, help to book, a change of details, a question about the
 * area we cover, and a question about an invoice. Each is a belt under a reading, never the reading.
 *
 * Lifted from handyservices-app, where each sat beside the tools of the lane it routes to
 * (`server/comms-v2/scheduling/scheduling-tools.ts`, `service/service-tools.ts`,
 * `service/customer-record.ts`). Those lanes are not built here yet; the router needs their matchers
 * from the first turn, so they live with the lexicon until the lanes do.
 */
import { haggles, RE_FIGURE } from './lexicon';

// ---------------------------------------------------------------- date_change, the belt

/**
 * A request to move, change or push a date. Only `move` takes a bare it, that or this; every other
 * verb needs a date, day, booking, appointment, visit or slot as its object, and only the verbs of
 * movement take the job itself: "move the job" is a date, while "change the job" is the work they
 * want done. The belt under the router's date_change exception.
 */
export const RE_DATE_CHANGE =
  /\b(?:(?:move\s+(?:it|that|this)|(?:move|shift|push|bring)\s+(?:the (?:date|day|booking|appointment|visit|job|slot)|my (?:date|day|booking|appointment|visit|slot))|(?:change|swap|switch|put)\s+(?:the (?:date|day|booking|appointment|visit|slot)|my (?:date|day|booking|appointment|visit|slot)))\b|(?:re-?schedule|re-?arrange|re-?book|postpone|push (?:it |that )?back|bring (?:it |that )?forward|different (?:day|date|time)|another (?:day|date|time)|a (?:later|earlier|different) (?:day|date|time|slot))\b|\b(?:can|could) (?:we|you|i) (?:do|make) (?:it|that) (?:a )?(?:different|another|later|earlier)\b)/i;

export function dateChangeMatch(text: string): string | null {
  const m = RE_DATE_CHANGE.exec(text);
  return m ? m[0] : null;
}

/**
 * A customer calling a booked job off: "I need to cancel", "call it off", "we no longer need it doing".
 * Not a date change ("cancel Tuesday and do Thursday" is one, read by `dateChangeMatch` first).
 */
export const RE_CANCELLATION =
  /^\s*(?:sorry[, ]+)?(?:please\s+)?(?:please cancel\b|(?:(?:can|could|would) (?:you|we|i) (?:please )?)?cancel (?:the|my|this|our) (?:[a-z]+ )?(?:job|booking|visit|appointment)\b|(?:(?:i|we) )?(?:need|want|have|would like) to cancel\b|(?:(?:we|i)(?:'ll| will) have to )?call (?:it|the (?:job|booking|visit)) off\b|(?:(?:we|i) )?(?:no longer|don'?t|do not) need (?:it|the (?:job|work|visit)|you)(?: (?:doing|done|to come|coming))?(?: any ?more)?(?=[\s.,!?]|$))/i;

function bookingRequest(text: string): { match: string; change: boolean } | null {
  const request = text.replace(/\u2019/g, "'");
  const change =
    /\b(?:if|unless|as long as|provided|re-?book|move|another day|instead)\b/i.test(request) ||
    !!dateChangeMatch(request);
  for (const clause of request.split(/[.!?,;\n]+|\band\b/i)) {
    const verb = /\b(?:cancel|call)\b/i.exec(clause);
    if (verb && /\b(?:don'?t|do not|not|never|no need to)\b/i.test(clause.slice(0, verb.index))) continue;
    if (!change && /\b(?:whether|policy|terms|fees?|charges?|costs?)\b/i.test(clause)) continue;
    const m = RE_CANCELLATION.exec(clause);
    if (m) return { match: m[0], change };
  }
  return null;
}

export function cancellationMatch(text: string): string | null {
  const request = bookingRequest(text);
  return request && !request.change ? request.match : null;
}

export function bookingChangeMatch(text: string): string | null {
  const request = bookingRequest(text);
  return request?.change ? request.match : null;
}

/** A question about dates or timing, so the scheduling specialist runs even when the router missed the subject. */
export const RE_DATE_QUESTION =
  /\b(?:when (?:can|could|will|would|are|do|is|were) (?:you|ben|someone|we|it|the)|how (?:soon|quickly)|how long (?:until|before)|what (?:dates?|days?)|which (?:dates?|days?)|any (?:dates?|days?|availability|slots?)|lead[- ]?time|what (?:day|date) (?:is|are|was|were)|what time (?:are|will|is|would|do) (?:you|ben|someone|they|he|the) (?:arriv\w*|coming|get(?:ting)? here|be here|turn(?:ing)? up))\b/i;

/** Only a question counts: a question mark, or an opening question word. A statement about their own availability is scoping. */
export function dateQuestionMatch(text: string): string | null {
  if (!/\?/.test(text) && !/^\s*(?:when|how soon|what dates?|which dates?)\b/i.test(text)) return null;
  const m = RE_DATE_QUESTION.exec(text);
  return m ? m[0] : null;
}

// ---------------------------------------------------------------- booking help

/**
 * A request for help to book: they cannot book on our picker, or it shows them no dates, or they ask
 * how to, or ask us to book it for them; never a statement about their own diary. While
 * the thread's picker shows no dates it is a callback (answer 172, "Treat booking help as a callback
 * while booking is broken"); with dates showing it is answered with the picker link. The belt under the
 * model's `booking_help` ask.
 */
export const RE_BOOKING_HELP =
  /\b(?:help (?:me |us )?(?:to )?book|(?:can'?t|cannot|can not|couldn'?t|unable to|not able to) (?:seem to )?book (?:it|on|through|online|a date|any dates?|the (?:job|visit|date|work))|(?:won'?t|doesn'?t) let me book|how (?:do|can|would) (?:i|we) book|(?:can|could|would) you book (?:it|me|us|that|this)|book (?:it|me|us) in for (?:me|us)|trouble booking|problem booking|no dates (?:on|in|showing)|(?:is(?:n'?t| not)|not) showing (?:me )?(?:any )?dates|(?:don'?t|can'?t|cannot) see any dates|(?:picker|calendar|booking page) (?:is(?:n'?t| not) working|won'?t|doesn'?t|shows? no))\b/i;

export function bookingHelpMatch(text: string): string | null {
  const m = RE_BOOKING_HELP.exec(text.replace(/\u2019/g, "'"));
  return m ? m[0] : null;
}

// ---------------------------------------------------------------- a change of details

/**
 * A plain match for a customer asking to change a detail on their record: name, phone, email or
 * address. The desk runs the Service specialist on such a turn even when the router did not list
 * service, so a change of details is never answered by a path that cannot record it or hold it for Ben.
 */
export const RE_CHANGE_OF_DETAILS =
  /\b(?:change|update|amend|correct)\s+(?:my|our)\s+(?:(?:e-?mail|home|postal)\s+)?(?:address|e-?mail|(?:phone |mobile |contact )?number|name|details)\b|\bmy\s+new\s+(?:(?:e-?mail|home|postal)\s+)?(?:address|e-?mail|(?:phone |mobile )?number)\b|\b(?:i|we)(?:'ve| have)\s+moved\s+(?:house|home|address|to\s+\w)/i;

export function asksToChangeDetails(text: string): boolean {
  return RE_CHANGE_OF_DETAILS.test(text);
}

/**
 * A plain match for a customer asking whether we cover their area: "do you cover Nottingham",
 * "which areas do you cover", "whereabouts do you cover", "how far do you travel". The desk runs
 * the Service specialist on such a turn even when the router did not list service, so the
 * areas-covered answer in the knowledge base is read; it raises no hold and does not stop Scoping running on the job half of a mixed turn.
 * It only adds to the router's reading. A carve-out in the router prompt (option A) can go on top
 * once the comms-v2 router has an eval to catch drift; it should not replace this.
 *
 * "cover" is a trap in this trade ("cover the hole", "does that cover the cost"), so a verb that
 * names a place is trusted only when a place follows it: a postcode, "my area", a capitalised word,
 * or a lone lowercase word that ends the question. Every new phrase wants a negative test beside it.
 * "where"/"whereabouts" is the same trap the other way round ("whereabouts are you?" asks when we
 * are coming, "whereabouts do you want the old radiator left?" asks about the job), so it counts
 * only in front of a verb about where we work: "whereabouts do you cover", "where do you cover",
 * "whereabouts are you based", "whereabouts can you come out to".
 */
const RE_AREA_PHRASE =
  /\b(?:which|what)\s+(?:areas?|parts?|towns?|places?|postcodes?)\s+(?:do|does|can|will)\s+(?:you|u|ya)\b|\bareas?\s+(?:do\s+)?(?:you|u)\s+(?:cover|serve|work)\b|\bareas?\s+covered\b|\b(?:in|within|inside|outside|out\s+of|part\s+of)\s+your\s+(?:local\s+|service\s+|coverage\s+|working\s+)?(?:area|patch|radius|range)\b(?!\s+of\b)|\bhow\s+far\s+(?:out\s+)?(?:do|will|would|can|could)\s+(?:you|u)\s+(?:(?:guys|lot)\s+)?(?:travel|go|come|cover)\b|\btoo\s+far\s+(?:out\s+)?(?:for|from)\s+(?:you|u)\b|\bwhere(?:abouts)?\s+(?:are\s+you|r\s+u)\s+based\b|\bwhere(?:abouts)?\s+(?:do|does|can|could|will|would)\s+(?:you|u|ya)\s+(?:(?:guys|lot)\s+)?(?:cover|serve|service|work|travel|operate|(?:come|go)\s+out)\b|\byour\s+(?:area|patch|coverage|radius)\s+(?:includes?|covers?|reach(?:es)?|stretch(?:es)?|extends?)\b|\b(?:somewhere|anywhere)\s+(?:you|u)\s+(?:(?:guys|lot)\s+)?(?:cover|serve)\b|\bare\s+(?:you|u)\s+(?:local\s+to|based\s+(?:in|near|around))\b|\b(?:you|u)\s+(?:(?:guys|lot)\s+)?(?:cover|serve|come|travel|go)\s+(?:out\s+)?(?:that|this)\s+far\b(?!\s+as\b)/i;
const RE_PLACE_VERB =
  /\b(?:(?:do|does|d'you)\s+(?:(?:you|u|ya)\s+(?:(?:guys|lot|still)\s+)?)?(?:cover|serve|service|work\s+(?:in|around|near)|operate\s+(?:in|around|near)|(?:go|come|travel)\s+(?:out\s+)?(?:to|as\s+far\s+as))|(?:are|r)\s+(?:you|u)\s+(?:(?:guys|lot|still)\s+)?(?:covering|anywhere\s+near)|(?:do|can|could|will|would)\s+(?:you|u)\s+(?:(?:guys|lot)\s+)?do\s+(?:jobs?|work)\s+(?:in|around|near)|(?:can|could|will|would)\s+(?:you|u)\s+(?:(?:guys|lot)\s+)?(?:be\s+able\s+to\s+)?(?:come|travel|go|get)\s+(?:out\s+)?(?:to|as\s+far\s+as)|are\s+(?:you|u)\s+able\s+to\s+(?:cover|(?:come|travel|go|get)\s+(?:out\s+)?(?:to|as\s+far\s+as)))\s+(?:all\s+of\s+|the\s+whole\s+of\s+|most\s+of\s+|out\s+towards?\s+|(?:north|south|east|west|central)\s+)?((?:the\s+)?[a-z][\w'-]*)([^\n]{0,12})/gi;
const RE_POSTCODE = /^[a-z]{1,2}\d[a-z\d]?$/i;
const RE_AREA_NOUN = /^(?:my|our|your|this|that|the)$/i;
const RE_AREA_NOUN_AFTER = /^\s+(?:local\s+)?(?:area|town|village|city|postcode|neighbourhood|part\s+of)\b/i;
// A lone lowercase word is a place only when the question ends on it ("do you cover beeston?", "do you cover beeston too?").
const RE_ENDS_QUESTION =
  /^\s*(?:[?.!,;]|$|(?:and|or|area|please|at\s+all)\b|(?:as\s+well|too|also)\s*(?:[?.!,;]|$))/i;
/** Words that follow "cover" or "come to" and are not places: money, pronouns, visits, days and months, and the jobs themselves. */
const NOT_A_PLACE = new Set([
  'a',
  'an',
  'it',
  'its',
  'these',
  'those',
  'them',
  'me',
  'us',
  'mine',
  'ours',
  'yours',
  'all',
  'any',
  'anything',
  'everything',
  'both',
  'some',
  'up',
  'over',
  'out',
  'fix',
  'do',
  'see',
  'look',
  'have',
  'quote',
  'give',
  'assess',
  'check',
  'help',
  'measure',
  'price',
  'estimate',
  'inspect',
  'survey',
  'view',
  'value',
  'sort',
  'monday',
  'mondays',
  'tuesday',
  'tuesdays',
  'wednesday',
  'wednesdays',
  'thursday',
  'thursdays',
  'friday',
  'fridays',
  'saturday',
  'saturdays',
  'sunday',
  'sundays',
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
  'christmas',
  'easter',
  'cost',
  'costs',
  'price',
  'prices',
  'parts',
  'materials',
  'labour',
  'labor',
  'fee',
  'fees',
  'charge',
  'charges',
  'callout',
  'call-out',
  'vat',
  'insurance',
  'damage',
  'damages',
  'expenses',
  'travel',
  'finished',
  'done',
  'ready',
  'bathrooms',
  'kitchens',
  'gardens',
  'lofts',
  'houses',
  'flats',
  'offices',
  'plumbing',
  'electrics',
  'electrical',
  'leaks',
  'leak',
  'roofing',
  'roofs',
  'painting',
  'decorating',
  'tiling',
  'carpentry',
  'gardening',
  'flooring',
  'plastering',
  'repairs',
  'jobs',
  'work',
  'emergencies',
  'emergency',
  'weekends',
  'evenings',
  'nights',
  'holidays',
  'gas',
  'boilers',
  'asbestos',
]);

/** Added to the lookup on a coverage question, so the areas-covered row is a candidate whatever words the customer used. Every lane that reads the knowledge base widens it the same way. */
export const AREA_QUERY = 'which areas do you cover';

export function asksAboutOurArea(text: string): boolean {
  if (RE_AREA_PHRASE.test(text)) return true;
  for (const m of Array.from(text.matchAll(RE_PLACE_VERB))) {
    const after = m[2] ?? '';
    // "the NG7 area", "the Beeston area": a place only with the article in front of it.
    const withThe = /^the\s+/i.test(m[1]!);
    const place = m[1]!.replace(/^the\s+/i, '');
    if (RE_POSTCODE.test(place)) return true;
    if (RE_AREA_NOUN.test(place)) {
      if (RE_AREA_NOUN_AFTER.test(after)) return true;
      continue;
    }
    if (NOT_A_PLACE.has(place.toLowerCase())) continue;
    if (withThe) {
      if (/^[A-Z]/.test(place) && RE_AREA_NOUN_AFTER.test(after)) return true;
      continue;
    }
    if (/^[A-Z]/.test(place) || RE_ENDS_QUESTION.test(after)) return true;
  }
  return false;
}

// ---------------------------------------------------------------- the invoice or receipt question

/**
 * A plain match for a question about an invoice, a receipt or a payment on the customer's own
 * record. The desk runs the Service specialist on such a turn for a customer the CRM knows, and a
 * money question of this shape is Service's to answer from the invoice row (desk/router.ts).
 */
export const RE_INVOICE_QUESTION =
  /\b(?:invoices?|receipts?|balance|owe|owing|outstanding|paid|payments?)\b/i;
/**
 * Money words an invoice row cannot answer: a price for work (the words the money belt fires on for
 * a new price), a price to agree, a refund, a dispute. A turn carrying any of them stays Ben's, even
 * when it also asks about an invoice, since answering the invoice half would clear the hold on the rest.
 */
export const RE_NOT_A_RECORD_READ =
  /\b(?:discount\w*|cheap\w*|expensive|deals?|refund\w*|knock\w*|reduc\w*|lower|less|wrong|overcharg\w*|dispute\w*|negotia\w*|budget|instal\w*|plan|quotes?|quoted|cost\w*|pric\w*|charg\w*|estimat\w*|ballpark|rates?|fees?|rough(?:ly)?)\b|\bhow much (?:would|will|to|for|is it|does it|do you)\b/i;

export function asksAboutInvoice(text: string): boolean {
  return RE_INVOICE_QUESTION.test(text);
}

/**
 * A money question the invoice row may answer: it asks about an invoice or payment and nothing an
 * invoice cannot settle. A haggle or terms of payment (desk/lexicon.ts) and a figure the customer
 * names are Ben's.
 */
export function invoiceMoneyQuestion(text: string): boolean {
  return (
    RE_INVOICE_QUESTION.test(text) &&
    !RE_NOT_A_RECORD_READ.test(text) &&
    !haggles(text) &&
    !RE_FIGURE.test(text)
  );
}
