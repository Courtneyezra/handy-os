/**
 * The desk's deterministic matchers, shared by the router's belts, the guards and the Scoping
 * tools. No model. Written from the contracts and the checklist, not imported from the old desk:
 * the old desk is being replaced and these must outlive it.
 */

import { UNSURE_STOP_QUESTION } from '@handy-os/contracts';

/**
 * Only gas and asbestos are out of scope (answer 169, "Remove artex; only gas and asbestos"; the page's
 * `§mcp` Scoping "Regulated check" row). Plumbing, everyday electrics and artex are ours; roofing at height and
 * structural alteration are not (ruling 286), but have no fixed line, so the lead turns them down in its own words.
 * A combi and a pilot light are gas appliances in everyday words ("my combi keeps losing pressure"), but not a combi oven,
 * microwave or drill; a boiler's or combi's cupboard, casing or box is joinery, and so is a gas fire's surround,
 * mantel or hearth. A flue is gas only beside a gas word, which is matched on its own, so a wood burner's or a
 * chimney's flue is ours.
 */
export const RE_REGULATED =
  /\b(?!gas[\s-]?fire[\s-]+(?:surround|mantel\w*|hearth)\b)(?:gas(?:\s|-)?(?:boiler|hob|cooker|fire|meter|pipe|leak|safe|engineer|supply|work|appliance|heater)|boilers?\b(?![^.?!]*\b(?:cupboard|casing|box)\b)|(?<!\b(?:cupboard|casing|box)\s+(?:\w+\s+){0,3})combis?\b(?!\s+(?:ovens?|microwaves?|drills?))(?![^.?!]*\b(?:cupboard|casing|box)\b)|pilot\s+lights?|gas\b|asbestos|corgi)\b/i;

/**
 * What a clause says just before a regulated word when it denies it: "it's not a gas or boiler
 * problem", "nothing to do with the boiler". Such a mention is not a statement of gas work,
 * so the match leaves it to the model's reading (the sweep's s030); "I can't get the boiler to light"
 * still states it. A bare "not the" mid-clause denies too ("just the valve not the boiler", "its not
 * gas btw": the sweep's s038, typed without an apostrophe), and so does "I didn't mean gas" (s030's
 * second turn in the batch-4 live re-play, 29 Oct 2026).
 */
const RE_REGULATED_DENIED =
  /(?:^\s*not|\bnot(?=\s+(?:the|an?|any|anything|my|our)\s)|\bnothing to do with|\b(?:it|this|that)(?:['’]?s not| is not| isn['’]?t)|\b(?:the|this|that|my|our) (?:job|work|problem|issue) (?:is not|isn['’]?t)|\b(?:didn['’]?t|did not|don['’]?t|do not) mean|\bwasn['’]?t (?:talking|on) about|\bnever (?:said|meant|mentioned))\s+(?:(?:an?|any|anything|the|my|our|really|actually|even)\s+)*(?:[\w'’-]+\s+(?:or|nor)\s+(?:an?\s+|any\s+|anything\s+|the\s+)?)*$/i;

/**
 * What follows a regulated word when the customer says it is fine: "the boiler's fine and the heating
 * works", "the boiler is working fine". A boiler said to be fine is no gas work to turn down (the
 * batch-4 live re-play, 29 Oct 2026: s030's dripping radiator valve got the gas line on it). One said
 * to be fine but for something ("the boiler's fine but keeps losing pressure") is still the boiler's.
 */
const RE_REGULATED_FINE =
  /^(?![^.!?;\n]*\b(?:but|except|apart from|although|though|until|only|when|intermittently|sometimes|mostly|on and off|not always|needs?|servic\w*|repair\w*|leak\w*|keeps?|losing pressure)\b)(?:(?:\s*['’]s|\s+(?:is|are|was|seems|looks|has been))\s+(?:(?:absolutely|totally|perfectly|completely|all|still|definitely|actually|working|running)\s+)*(?:fine|ok|okay|alright|all right|good|grand|perfect|working)|\s+(?:still\s+)?works)(?=\s*(?:$|[.!?;,\n]|and\s+(?:the|my|our)\s))/i;

/**
 * A message that only asks where the gas meter, the gas shut-off or valve, or the boiler is asks about the home's
 * file, not for gas work (the captain's words on the home file: "Location of services for water gas etc").
 * Greetings and thanks may surround the question; any other sentence, a fault, a smell or a job beside it,
 * keeps the message regulated exactly as it is without this rule (rulings 169 and 254).
 */
const WHERE_SERVICE = '(?:gas|water|electric(?:ity)?)';
const WHERE_PLACE = [
  '(?:(?:gas|combi)\\s+)?boilers?',
  'gas[\\s-]?meter',
  '(?:(?:main|mains)\\s+)?gas\\s+(?:(?:supply|main)\\s+)?(?:shut[\\s-]?off|shutoff|isolat\\w+|valve|tap)(?:\\s+(?:valve|tap))?',
  'gas\\s+mains?',
  '(?:water\\s+)?stop\\s*(?:cock|tap|valve)',
  '(?:water|electric(?:ity)?)\\s+(?:meter|shut[\\s-]?off|isolat\\w+)',
  `${WHERE_SERVICE}(?:\\s*(?:,|and|&)\\s*${WHERE_SERVICE})*\\s+meters`,
  'fuse\\s*box',
  'consumer\\s+unit',
].join('|');
const WHERE_THE = '(?:(?:the|my|our|your)\\s+)?';
const WHERE_ONE = `${WHERE_THE}(?:${WHERE_PLACE})`;
const WHERE_PLACES = `${WHERE_ONE}(?:\\s*(?:,|and|&)\\s*${WHERE_ONE})*`;
const WHERE_AT =
  '(?:\\s+(?:located|situated))?(?:\\s+in\\s+(?:my|the|our|this)\\s+(?:flat|house|home|property|apartment))?';
const WHERE_ASK = `(?:where(?:['’]?s|\\s+(?:is|are|can i find|do i find|would i find|do we find))\\s+${WHERE_PLACES}${WHERE_AT}|where\\s+(?:would|should)\\s+${WHERE_PLACES}\\s+be${WHERE_AT}|where\\s+${WHERE_PLACES}\\s+(?:is|are)${WHERE_AT})`;
const WHERE_GREET =
  "(?:hi|hello|hey|hiya|good\\s+(?:morning|afternoon|evening)|dear)(?:\\s+there)?(?:\\s+[a-z][a-z'’-]*)?";
const WHERE_LEAD = `(?:(?:${WHERE_GREET}|and|also|so|just|sorry|please|quick question|can you tell me|could you tell me|do you know|i need to know|i was wondering)[\\s,!.:-]*){0,4}`;
const WHERE_TAIL =
  "(?:[\\s,.?!-]*(?:(?:i\\s+)?(?:can['’]?t|cannot|can\\s+not)\\s+find\\s+(?:it|them)|(?:thanks|thank you|many thanks|thx|cheers|(?:kind |best )?regards)(?:\\s*[,!.]*\\s*\\n\\s*[a-z][a-z'’-]*)?|please)){0,3}[\\s.?!]*";
const RE_ONLY_WHERE = new RegExp(`^\\s*(?:${WHERE_LEAD}${WHERE_ASK}${WHERE_TAIL}){1,4}$`, 'i');
// The pattern backtracks, so a long message is never read as a lone where question.
const WHERE_MAX_CHARS = 400;

// A gas safety record is a paper on a let home, so asking when it runs out or to see it asks for no
// gas work. A check, a service, and a record to be booked or renewed are work, and stay.
const RE_GAS_PAPER = /\b(?:gas(?:\s+safety)?\s+(?:record|certificate|cert|paper(?:work)?)s?|cp12)\b/gi;
const RE_ASKS_AFTER_PAPER =
  /\b(?:run(?:s|ning)?\s+out|expir\w*|due|in\s+date|valid|on\s+file|see|copy|send\s+me|download|where)\b/i;
const RE_ASKS_FOR_PAPER_WORK = /\b(?:book|arrange|renew|need(?:s|ed)?|organise|sort)\b/i;

// Where a landlord's boiler or gas meter is, and what make it is, are facts for their home's record.
// A fault, a smell or work wanted in the same sentence keeps it gas work.
const RE_STATES_APPLIANCE =
  /\b(?:(?:[Gg]as\s+)?(?:[Bb]oiler|[Cc]ombi)|[Gg]as\s+(?:meter|shut[\s-]?off|valve|tap))(?=\s*(?:(?:is|are|['’]s)\s+(?:an?\s+[A-Z]|(?:in|under|behind|beside|by|next to|inside|above|below)\s)|(?:make|model)\s+is\b))/g;
const RE_WANTS_WORK =
  /\b(?:book|arrange|need\w*|organise|sort|renew|servic\w*|repair\w*|fix\w*|replac\w*|install\w*|fit\w*|check\w*|mov(?:e|ing)|broken?|fault\w*|leak\w*|drip\w*|smell\w*|nois\w*|bang\w*|stopped|losing|pressure|heating|hot water|cold|not|no|won['’]?t|isn['’]?t|can['’]?t)\b/i;
// "Here's the gas certificate" sends a paper; it asks for no work.
const RE_SENDS_PAPER = /\b(?:attach(?:ed|ing)|here(?:['’]?s| is| are)|sending|i['’]?ve sent)\b/i;

/**
 * A landlord's words with what is about their record taken out: asking after or sending a gas record,
 * and saying where a boiler or gas meter is or what make it is.
 */
export function withoutGasRecordAsk(text: string): string {
  return text.replace(/[^.!?\n]+/g, (sentence) => {
    if (RE_ASKS_FOR_PAPER_WORK.test(sentence)) return sentence;
    const paper =
      RE_ASKS_AFTER_PAPER.test(sentence) || RE_SENDS_PAPER.test(sentence)
        ? sentence.replace(RE_GAS_PAPER, 'record')
        : sentence;
    return RE_WANTS_WORK.test(paper) ? paper : paper.replace(RE_STATES_APPLIANCE, 'appliance');
  });
}

/** The first regulated word the text states, a denied mention or one said to be fine aside. */
export function regulatedMatch(text: string): string | null {
  if (text.length <= WHERE_MAX_CHARS && RE_ONLY_WHERE.test(text)) return null;
  for (const m of text.matchAll(new RegExp(RE_REGULATED.source, 'gi'))) {
    const clause = text
      .slice(0, m.index)
      .split(/[.!?;,\n]|\b(?:but|and|however|just)\b/i)
      .at(-1)!;
    const after = text.slice(m.index + m[0].length);
    // "not the boiler or anything gas related", "its not gas btw just the valve", "not a gas or boiler
    // thing" (s030's second turn in the batch-4 live re-play): the denial ends there.
    // A hedge after the denial still ends it: "not the boiler or gas as far as I can tell" (the sweep's
    // s030 in batch 5's live re-play, 30 Oct 2026).
    const denialEnds =
      /^(?:\s*(?:$|[.!?;,\n])|(?:\s+|-)related\b|\s+(?:or|nor|work|problem|problems|issue|issues|thing|things|stuff|matter|side|fault|job|btw|just|though)\b|\s+(?:as far as (?:i|we) (?:can tell|can see|know)|from what (?:i|we) can (?:tell|see)|by the look(?:s)? of (?:it|things)|i (?:think|reckon|don['’]?t think)|to be honest|tbh)\b)/i.test(
        after,
      );
    if (RE_REGULATED_FINE.test(after)) continue;
    if (!RE_REGULATED_DENIED.test(clause) || !denialEnds) return m[0];
  }
  return null;
}

const RE_TURNS_DOWN =
  /^(?:we (?:don['’]?t|do not|can['’]?t|cannot|won['’]?t|will not) (?:do|take on|carry out|touch|work on|handle) (?:the |your |that )?(?:gas work|gas hob(?: disconnection)?|boiler)(?: as it['’]s gas work)?|(?:the |your |that )(?:gas hob(?: disconnection)?|boiler) (?:isn['’]?t|is not) (?:something|one|a job|work) (?:we take on|for us))$/i;
const RE_GAS_ENGINEER_REFERRAL =
  /^(?:(?:you(?:['’]d| would| will)?|that one(?: would)?) (?:need|needs)|(?:the |your |that )?(?:gas hob(?: disconnection)?|boiler) needs) (?:a |an )?(?:(?:gas safe|registered|qualified|proper)\s+)*(?:gas )?engineer(?: for (?:that one|(?:the |your |that )?(?:gas hob(?: disconnection)?|boiler)))?$/i;

/**
 * A sentence of our own turning gas work down ("The gas hob disconnection isn't something we take on, so
 * that one would need a Gas Safe engineer."): beside Ben's gas line it says the same thing twice (the
 * batch-4 live re-play, 29 Oct 2026: golden 120's first reply turned the gas down in both). A sentence
 * that goes on to other work ("..., but we can do the shelf") is not one: it says more than the line.
 */
export function turnsDownGasWork(sentence: string): boolean {
  return (
    (!!regulatedMatch(sentence) || /\bgas safe\b/i.test(sentence)) &&
    sentence
      .trim()
      .replace(/[.!]$/, '')
      .split(/,?\s+so\s+/i)
      .every((clause) => RE_TURNS_DOWN.test(clause) || RE_GAS_ENGINEER_REFERRAL.test(clause))
  );
}

/**
 * The customer says in so many words that it is not gas ("not the boiler or anything gas", "it's not
 * a gas problem"): every regulated word in the text is denied and none is stated. The router's own
 * reading of regulated work then gives way too, so the desk never tells them twice that we don't do
 * gas work on a radiator valve (the sweep's s030).
 */
export function regulatedDenied(text: string): boolean {
  return regulatedMatch(text) === null && new RegExp(RE_REGULATED.source, 'i').test(text);
}

/**
 * The regulated work that is not gas: asbestos, and nothing else (answer 169). Every match here is a
 * regulated match too. The gas fixed line would name the wrong work and send them to the wrong trade,
 * and no line is approved for this yet, so the desk holds it and sends nothing
 * (service/hold-reasons.ts).
 */
export const RE_REGULATED_NOT_GAS = /\basbestos\b/i;

export function regulatedNotGasMatch(text: string): string | null {
  const m = RE_REGULATED_NOT_GAS.exec(text);
  return m ? m[0] : null;
}

/**
 * Tree work the desk does not price (docs/desk-rulebook.md, rule K9): a request to fell, remove, prune or
 * reduce a tree, to grind a stump, for a tree surgeon, or to cut a hedge that cannot be reached from
 * the ground. The match follows the work asked for: a tree named only as a place ("the fence by the
 * tree"), a hedge trimmed within reach and a hedge of some height with no sign it is out of reach are
 * garden work and priced as ever.
 */
const TREE_NOUN =
  '(?:trees?|conifers?|leylandii|oaks?|ash(?:es)?|sycamores?|willows?|birch(?:es)?|poplars?|beech(?:es)?|elms?|limes?|cedars?|pines?|firs?|chestnuts?|cherry\\s+trees?|apple\\s+trees?)';
const TREE_ACT =
  '(?:fell(?:ed|ing)?|remov(?:e|ed|ing|al)|cut(?:ting)?\\s+down|tak(?:e|en|ing)\\s+down|chop(?:ped|ping)?\\s+down|dismantl\\w*|lopp(?:ed|ing)?|prun(?:e|ed|ing)|topp(?:ed|ing)?|top)';
const NOT_A_QUALIFIER =
  '(?!(?:by|near|next|beside|behind|under|from|to|in|on|at|with|of|and|around|against|over|the|a|an)\\b)';
const TALL_METRES =
  '(?:(?:[3-9]|[1-9]\\d)(?:\\.\\d+)?\\s?(?:m|metres?|meters?)|(?:1\\d|[2-9]\\d)\\s?(?:ft|feet|foot))';
export const RE_TREE_WORK = new RegExp(
  [
    // A tree surgeon, tree surgery, or tree removal, felling and the like by name.
    '\\btree[\\s-]+(?:surgeon|surgery|removal|felling|service|cutting|lopping)s?\\b',
    // "take down the old oak", "remove two dead trees": the act, then the tree itself (not a place beside it).
    `\\b${TREE_ACT}\\s+(?:(?:a|an|the|my|our|this|that|these|those|some|two|three|\\d+)\\s+)?(?:${NOT_A_QUALIFIER}[\\w-]+\\s+){0,2}${TREE_NOUN}\\b`,
    // The trunk of a named tree is the tree: "remove the trunk of my oak".
    `\\b${TREE_ACT}\\s+(?:(?:the|my|our|this|that)\\s+)?trunks?\\s+of\\s+(?:(?:the|a|an|my|our|this|that)\\s+)?(?:${NOT_A_QUALIFIER}[\\w-]+\\s+){0,2}${TREE_NOUN}\\b`,
    // "an old conifer needs felling", "the tree has to be removed".
    `\\b${TREE_NOUN}\\s+(?:${NOT_A_QUALIFIER}[\\w-]+\\s+){0,3}${TREE_ACT}\\b`,
    '\\bstumps?\\s+(?:grind\\w*|removal)\\b',
    '\\bgrind\\w*\\s+(?:out\\s+)?(?:a\\s+|the\\s+|my\\s+|this\\s+)?(?:[\\w-]+\\s+)?stumps?\\b',
    '\\bcrown\\s+(?:reduc\\w*|lift\\w*|thin\\w*)\\b',
    // Branches or a crown cut back on a named tree: "cut back the branches of my oak".
    `\\b(?:cut(?:ting)?\\s+back|trim(?:ming)?|reduc\\w*|thin(?:ning)?|shorten\\w*|lower(?:ing)?)\\s+(?:(?:the|some|my|our|these|those|all)\\s+)?(?:branches|limbs|boughs|canopy|crown)\\b[^.?!]{0,40}\\b${TREE_NOUN}\\b`,
    `\\b${TREE_NOUN}(?:'s)?\\s+(?:branches|limbs|boughs|canopy|crown)\\b[^.?!]{0,30}\\b(?:cut|trim\\w*|reduc\\w*|shorten\\w*|overhang\\w*|taking\\s+down)`,
    // A hedge out of reach: it says so (a ladder, a cherry picker, scaffolding), or gives its height as 3 m / 10 ft or
    // more. Only a measure tied to height counts: "12 ft along the drive" or "12 ft long" is a length.
    '\\bhedges?\\b[^.?!]{0,60}\\b(?:ladder|cherry\\s+picker|scaffold\\w*|out\\s+of\\s+reach|beyond\\s+reach|too\\s+high\\s+to\\s+reach)\\b',
    `\\bhedges?\\b[^.?!]{0,40}\\b${TALL_METRES}\\s+(?:high|tall)\\b`,
    `\\bhedges?\\b[^.?!]{0,40}\\bheight\\s+(?:of|is)\\s+(?:about\\s+|around\\s+)?${TALL_METRES}`,
    `\\b${TALL_METRES}\\s+(?:high|tall)\\b[^.?!]{0,20}\\bhedges?\\b`,
    `\\b${TALL_METRES}\\s+hedges?\\b`,
    // Said in words rather than a height: "too tall for us to reach", "we can't reach the top".
    "\\bhedges?\\b[^.?!]{0,60}\\b(?:too\\s+(?:tall|high|big|overgrown)\\b[^.?!]{0,25}\\b(?:reach|cut|trim)|(?:can\\s*not|can\\s*'?t|cannot|unable\\s+to|couldn\\s*'?t)\\s+reach)",
    // Said as the reach itself: "not within reach", "unreachable".
    "\\bhedges?\\b[^.?!]{0,60}\\b(?:(?:not|isn'?t|aren'?t)\\s+(?:within|in)\\s+(?:easy\\s+)?reach|not\\s+(?:easily\\s+)?reachable|unreachable)\\b",
    '\\bhedges?\\b[^.?!]{0,40}\\btaller\\s+than\\s+(?:the\\s+)?(?:house|bungalow|garage|roof)\\b',
  ].join('|'),
  'i',
);

/** Equipment or reach the customer says is not needed: "no ladder needed", "not out of reach", "within reach". */
const RE_REACH_DENIED = new RegExp(
  [
    // "no ladder needed", "not need a cherry picker"
    "(?:no|without|not\\s+need(?:ing)?|don'?t\\s+need|doesn'?t\\s+need|no\\s+need\\s+for)\\s+(?:a\\s+|an\\s+|any\\s+|the\\s+)?(?:ladders?|cherry\\s+pickers?|scaffold\\w*)",
    // "a ladder is not needed", "ladder isn't required"
    "(?:ladders?|cherry\\s+pickers?|scaffold\\w*)\\s+(?:is\\s+|are\\s+)?(?:not|isn'?t|aren'?t)\\s+(?:needed|required|necessary)",
    "(?:not|isn'?t|aren'?t)\\s+(?:out\\s+of|beyond)\\s+reach",
    // "within reach" says it is reachable only when no "not" governs it: "not within reach" is the problem itself.
    "(?<!\\bnot\\s)(?<!n't\\s)within\\s+(?:easy\\s+)?reach",
    'easy\\s+to\\s+reach',
  ]
    .map((part) => `\\b${part}\\b`)
    .join('|'),
  'gi',
);

export function treeWorkMatch(text: string): string | null {
  // Phone keyboards type a curly apostrophe, which "isn't within reach" must match as the straight one.
  const m = RE_TREE_WORK.exec(text.replace(/[\u2018\u2019\u02bc]/g, "'").replace(RE_REACH_DENIED, ' '));
  return m ? m[0] : null;
}

/**
 * How the website marks an enquiry from a tree-surgeon page: its form and every WhatsApp link there
 * start the message with these words (apps/website content/tree-work.ts).
 */
export const TREE_ENQUIRY_PREFIX = 'Tree work: ';

/** Whether a customer's message is marked as tree work by the tree pages' form or WhatsApp link. */
export const treeMarked = (text: string): boolean => /^\s*tree work:\s/i.test(text);

const RE_TREE_NOUN = /\b(?:tree|stump)s?\b/i;

/** Jobs a customer names outright that are not tree work: the page's marker does not turn them into it. */
const RE_OTHER_WORK =
  /\b(?:mow\w*|lawns?|strim\w*|weed\w*|patios?|decking|fenc(?:e|es|ing)|sheds?|gutter\w*|paint\w*|plumb\w*|taps?|leak\w*|doors?|windows?|tiles?|tiling|shelf|shelves|furniture|jet[-\s]?wash\w*|pressure[-\s]?wash\w*|garden\s+waste|rubbish\s+removal)\b/i;

/**
 * A marked message whose own words name another job, so the page's marker does not turn it into tree
 * work: a hedge within reach (it names a hedge, names no tree or stump, and nothing in it reads as tree
 * work: a ladder, a height of 3 m, "too tall to reach"), or a plainly ordinary job such as mowing a
 * lawn. One that names no work at all still counts as tree work.
 */
const markedForOrdinaryJob = (text: string): boolean => {
  const asked = text.replace(/^\s*tree work:\s*/i, '');
  // A tree named only as the hedge's place ("beside the oak tree") is not work asked on a tree.
  const worked = asked.replace(
    new RegExp(
      `\\b(?:by|near|next\\s+to|beside|behind|under|against|around)\\s+(?:(?:the|a|an|my|our)\\s+)?(?:[\\w-]+\\s+){0,2}?(?:${TREE_NOUN}|trees?)(?:\\s+trees?)?\\b`,
      'gi',
    ),
    ' ',
  );
  return (
    (/\bhedges?\b/i.test(worked) || RE_OTHER_WORK.test(worked)) &&
    !RE_TREE_NOUN.test(worked) &&
    treeWorkMatch(asked) === null
  );
};

/**
 * What a case asks for as tree work, from the customer's messages and the job as the agent recorded it:
 * the marker on a message, else the words of the work. Null when it is not tree work.
 */
export function treeWorkAsked(
  customerMessages: readonly string[],
  jobWords: readonly string[] = [],
): string | null {
  if (customerMessages.some((text) => treeMarked(text) && !markedForOrdinaryJob(text)))
    return 'marked as tree work';
  return treeWorkMatch([...customerMessages, ...jobWords].join('\n'));
}

/**
 * The R13 belts (the page's `§nets` R13; answers 212 and 238): a complaint, a refund request, a trust
 * doubt, anger and stress in the customer's own words, each read in code beside the router's own
 * `exception` field, so a reading that misses one still gets Ben's line and the held item. Answer 212
 * is the reason these exist: regulated work and money survived a failed reading because R1 and R2
 * re-read them in code, while the tier-one cases lived only in the model's field and were answered
 * as ordinary enquiries when it missed them, "with no fixed line, no stop, no card, and nobody told".
 *
 * Each belt is written for precision over recall, because a firing costs a card on Ben's desk and,
 * for the complaint family, his line to the customer, and answer 238 narrows the holds to these four
 * things with "everything else the desk answers": a belt that fires on a plain enquiry puts the queue
 * back that answer 238 cleared. So a bare "terrible" or "rubbish" is not a complaint (the wall can be in
 * a terrible state), only one beside our work, our visit or our service in the same clause; and a
 * swear word is anger only where it is aimed ("this is a joke", "taking the piss", "fucking useless"),
 * not an intensifier ("bloody freezing"). The model's own reading covers what these leave out; the
 * belt is the floor, not the reading. What counts as anger or stress is open question CF10, and these
 * word lists are its stated default, a design choice reported as such.
 *
 * A negated word ("not angry", "no complaints", "can't complain") does not fire. "Are you insured?"
 * is a general question, never a trust doubt (the router's own brief says so); a trust doubt is a
 * scam worry or a doubt that we are who we say.
 */
const NOT_BEFORE = String.raw`(?<!\b(?:not|no|never|isn'?t|wasn'?t|aren'?t|ain'?t|hardly|without)\s+(?:\w+\s+){0,2})`;
const US = String.raw`(?:you|you lot|your (?:guy|lad|man|men|team|company|lot|fitter|handyman|firm)|your|ben)`;
const OUR_WORK = String.raw`(?:job|work|workmanship|service|finish|visit|fitting|install(?:ation)?|repair|quote|experience|attitude|communication)`;
const BAD = String.raw`(?:terrible|awful|dreadful|shocking|appalling|shoddy|botched|sloppy|substandard|poor|rubbish|useless|unprofessional|unacceptable|not (?:good enough|acceptable|up to (?:scratch|standard))|a (?:mess|shambles|joke|disgrace|con|rip[- ]?off)|left a mess)`;
const UNHAPPY = String.raw`(?:unhappy|not happy|not satisfied|dissatisfied|disappointed|not impressed|let down)`;
const NOT_THEIRS = String.raw`(?!\s+(?:(?:by|from|on|of|with)\s+(?:the\s+|an?\s+|my\s+|our\s+)?(?:last|previous|old|another|other|former)|(?:(?:i|we)\s+(?:got|had)\s+)?elsewhere|(?:by|from)\s+someone else)\b)`;
const WE_DID = String.raw`\b(?:you|ben|your (?:guy|lad|man|men|team|fitter|handyman))\s+(?:put up|fitted|installed|did|fixed|built|laid|hung|replaced|repaired|made)\b`;
const NOT_REPEAT = String.raw`(?<!\b(?:also|now|too|as well)\s+(?:(?:i|we)\s+)?)`;
const NOT_TO_THIRD = String.raw`(?!\s+(?:to|with|against|from)\s+(?:the\s+|my\s+|our\s+|a\s+|next door'?s?\s+)?(?:council|landlord|letting agent|agent|neighbours?|management|housing|insurer|builder)\b)`;
/**
 * Work we did, named as ours, then something failed within a few words: "the shelf you put up has
 * fallen down". It reads past a full stop, so "you replaced my kitchen tap a while back. Now a
 * bathroom tile has cracked" matches too, though the tile is new work (golden conversation 140):
 * across a sentence, only a different named item with a new-work request is the model's to read
 * (`statedComplaintMatch`, the case router's `complaintStated`). Within one sentence ("you replaced my kitchen tap a while back and it has
 * cracked") it is a complaint in so many words.
 */
const ourWorkFailed = (gap: string) =>
  String.raw`(?<=\b(?:you|ben)\s+(?:put up|fitted|fixed|installed|did|repaired|painted|replaced)\b${gap}{0,80}?)(?:${NOT_BEFORE}\b(?:fallen (?:off|down|apart)|broken|snapped|leaking|leaks|stopped working|came away|come away|come loose|cracked|peeling|not working)|\b(?:not happy|unhappy))\b`;
const OUR_WORK_FAILED = ourWorkFailed(String.raw`[\s\S]`);
const OUR_WORK_FAILED_IN_ONE_SENTENCE = ourWorkFailed(String.raw`[^.?!\n]`);

const COMPLAINT_PATTERNS = [
  // The customer's own complaint: "I want to complain", "we are making a complaint", but not "no complaints", "can't complain" or a neighbour's.
  String.raw`\b(?:i|we)\b[^.?!\n]{0,25}(?<!\b(?:no|zero|any|without|can'?t|cannot|couldn'?t|nothing to|not a)\s+)\bcomplain(?:t|ts|ing|ed|s)?\b(?!\s+(?:about (?:the|our|my) (?:weather|neighbours?|council)))${NOT_TO_THIRD}`,
  String.raw`\b(?:i|we)(?:'d|'ll|'m|'re| would| will| am| are| want| wish| need| have| like| going| to)*\s+(?:make|making|raise|raising|lodge|lodging|file|filing|put in|putting in)\s+(?:a\s+)?(?:formal\s+|official\s+)?complaint\b${NOT_TO_THIRD}|(?:^|[.?!]\s*)complaint\s*[:-]|\bthis is (?:a\s+)?(?:formal\s+)?complaint about\b`,
  // Unhappy or disappointed with us or our work, or saying so after naming what we did.
  NOT_BEFORE +
    String.raw`\b${UNHAPPY}\b(?:\s+\w+){0,2}?\s+(?:with|about|by|in)\s+(?:how\s+)?(?:(?:the|this|that)\s+)?(?:(?:last|recent|latest|whole|first)\s+)?(?:${US}|${OUR_WORK})\b${NOT_THEIRS}`,
  String.raw`(?<=\b${US}\b[^.?!\n]{0,60}\b(?:i|we)(?:'m|'re| am| are| was| were| feel| felt)?\s+(?:\w+\s+)?)${UNHAPPY}\b(?:\s+\w+){0,2}?\s+(?:with|about|by|in)\b`,
  // A bad word said of us or of our work: "your last job was rubbish", "you did a terrible job", "the work was shoddy",
  // "poor workmanship" opening a clause; never a previous trader's ("the last handyman did a terrible job").
  String.raw`\b${US}\b(?!\s+(?:think|thinks|see|can see|could see|tell|can tell|reckon|know|agree|mean|say|said|notice|noticed)\b)(?:\s+\w+){0,3}?\s+(?:was|were|is|are|been|has been|have been|looks?|looked|did a|do a|done a|made a)\s+(?:(?:really|absolutely|totally|completely|so|very|bloody)\s+)?${BAD}\b`,
  String.raw`\b(?:the|this|that|your)\s+(?:(?:last|recent|latest|whole)\s+)?${OUR_WORK}(?:\s+(?:you|ben)\s+(?:did|done|fitted|installed|put up))?\s+(?:was|were|is|are|has been|looks|looked)\s+(?:(?:really|absolutely|totally|completely|so|very|bloody)\s+)?${BAD}\b${NOT_THEIRS}`,
  String.raw`\bthe (?:fitter|lad|guy|man|handyman|bloke)(?: (?:you|ben) sent)?\s+(?:was|were|is|has been)\s+(?:(?:really|absolutely|totally|completely|so|very|bloody)\s+)?${BAD}\b${NOT_THEIRS}`,
  String.raw`(?:^|[.?!,;:]\s*|\b(?:what|such|honestly|really)\s+)(?:(?:a|an|such a)\s+)?${BAD}\s+${OUR_WORK}\b${NOT_THEIRS}`,
  // Work of ours that failed, was left, or damaged something, or that they want redone.
  String.raw`(?<=${WE_DID}[^.?!\n]{0,60})${NOT_REPEAT}\b(?:want|need|expect)(?:ing)? (?:it|this|that) (?:redone|redoing|put right)\b`,
  String.raw`${WE_DID}\s+(?:the|my|our)\s+(?<done>\w+)\b[^.?!\n]{0,60}?\b(?:${NOT_REPEAT}(?:want|need|expect)(?:ing)?\s+the\s+\k<done>\s+(?:redone|redoing|put right)|the\s+\k<done>\s+(?:needs|wants)\s+(?:redoing|to be redone|putting right))\b`,
  // Something we did, named as ours, that has since failed or left them unhappy: "the shelf you put up has fallen off, not happy".
  OUR_WORK_FAILED,
  String.raw`\b${US}\b[^.?!\n]{0,20}\b(?:damaged|scratched|cracked|ruined|broke|wrecked|left (?:a|the) mess|never (?:turned|showed) up|didn'?t (?:turn|show) up|no[- ]showed)\b`,
  String.raw`\b(?:trading standards|ombudsman|small claims|citizens'? advice|(?:leave|leaving|give|giving|write|writing|post|posting|put|putting) (?:you )?(?:a )?(?:bad|one[- ]star|1[- ]star|negative) review)\b`,
];

export const RE_COMPLAINT = new RegExp(COMPLAINT_PATTERNS.join('|'), 'im');

/**
 * The directly stated patterns, including work of ours failing in the same sentence.
 * `statedComplaintMatch` also checks failures across sentences, preserving the complaint unless
 * the later sentence names a different item and requests new work.
 */
export const RE_COMPLAINT_STATED = new RegExp(
  [
    ...COMPLAINT_PATTERNS.filter((pattern) => pattern !== OUR_WORK_FAILED),
    OUR_WORK_FAILED_IN_ONE_SENTENCE,
  ].join('|'),
  'im',
);

/**
 * A complaint about us rather than the work a handyman did (the founder, 26 Nov 2026): slow or no
 * replies, being ignored or kept waiting, the office, our service. Such a complaint is Ben's; one
 * about the work goes to the handyman who did the job.
 */
export const RE_SERVICE_COMPLAINT = new RegExp(
  [
    String.raw`\bslow (?:to (?:reply|respond|answer|get back)|repl(?:y|ies)|respon(?:se|ses|ding)|answers?)\b`,
    String.raw`\b(?:no ?one|nobody|no body)\s+(?:has\s+|have\s+|ever\s+)?(?:replied|responded|answered|got back|gets back|rang (?:me )?back|called (?:me )?back|bothered)\b`,
    String.raw`\b(?:never|still not|not yet|didn'?t|did not|haven'?t|have not|hasn'?t|has not)\s+(?:been\s+)?(?:replied|responded|answered|heard back|heard anything|got back|rung (?:me )?back|rang (?:me )?back|called (?:me )?back|contacted)\b`,
    String.raw`\b(?:still|been|kept)\s+waiting\s+(?:for|on)\s+(?:a\s+|your\s+|my\s+)?(?:reply|response|answer|quote|call(?:\s?back)?|someone|anyone)\b`,
    String.raw`\b(?:ignor(?:ed|ing)\s+(?:me|us|my)|(?:your|the)\s+(?:customer\s+)?service\b|(?:your|the)\s+office\b|(?:your|the)\s+(?:bot|ai|chat ?bot)\b)`,
  ].join('|'),
  'i',
);

export function serviceComplaintMatch(text: string): string | null {
  const m = RE_SERVICE_COMPLAINT.exec(text);
  return m ? m[0] : null;
}

export function statedComplaintMatch(text: string): string | null {
  const stated = RE_COMPLAINT_STATED.exec(text);
  if (stated) return stated[0];
  for (const failure of text.matchAll(new RegExp(OUR_WORK_FAILED, 'gim'))) {
    const before = text.slice(0, failure.index);
    const boundary = Math.max(...['.', '?', '!', '\n'].map((mark) => before.lastIndexOf(mark)));
    const sentence = text.slice(boundary + 1).split(/[.?!\n]/)[0]!;
    const subject =
      /^\s*(?:now\s+)?(?:a|an|the|my|our)\s+([a-z]+(?:\s+[a-z]+){0,3}?)\s+(?:has|have|is|are|keeps)\b/i.exec(
        sentence,
      );
    const earlier = before.slice(0, boundary);
    const item = subject?.[1]?.split(/\s+/).at(-1);
    const different =
      item &&
      !/\b(?:it|this|that|they)\b/i.test(subject![1]!) &&
      !new RegExp(String.raw`\b${item}\b`, 'i').test(earlier);
    const requested =
      /\b(?:quote|price|(?:could|can|would) you|need\b[^.?!\n]*\b(?:doing|fitting|replacing))\b/i.test(
        sentence,
      );
    if (!different || !requested) return failure[0];
  }
  return null;
}

export function complaintMatch(text: string): string | null {
  const m = RE_COMPLAINT.exec(text);
  return m ? m[0] : null;
}

/** A refund asked for: money back, a chargeback, a dispute of a payment. "Refundable" and "if refund" on a deposit question are the quote's terms, not a request. */
const REFUND_ASSERTED = String.raw`(?<!\b(?:not|never|\w+n['’]t)\s+(?:(?:really|actually|ever|even|particularly)\s+)*)`;

export const RE_REFUND = new RegExp(
  [
    NOT_BEFORE +
      String.raw`\brefund(?:s|ed|ing)?\b(?!\s*(?:able|policy|\?))(?!\s+(?:if|when|should|in case))`,
    // "my deposit back" and "I paid a deposit … I'd like it back" too (golden 152; the hold audit, 28 Oct 2026).
    String.raw`(?<=\b${REFUND_ASSERTED}(?:want|get|give|getting|like|need|expect|demand|return|refund)\s+(?:(?:me|us)\s+)?)(?:my |our |the |some |all (?:of )?(?:my |our |the ))?(?:money|deposit|payment) back\b(?!\s+guarantee)(?!\s+(?:if|when|should|in case))|(?<=\b(?:deposit|payment|money)\b[^.?!\n]{0,40})\b${REFUND_ASSERTED}(?:like|want|need|have|get)\s+it\s+back\b(?!\s+(?:if|when|should|in case))|(?:^|[.?!]\s*)(?:(?:my|our|the) )?money back\b(?!\s+guarantee)|\bcharge ?back\b|\bdispute (?:the|this|that|my) (?:payment|charge|invoice|card payment)\b|\breverse (?:the|this|that) (?:payment|charge)\b`,
  ].join('|'),
  'im',
);

export function refundMatch(text: string): string | null {
  const m = RE_REFUND.exec(text);
  return m ? m[0] : null;
}

/**
 * A request that we delete what we hold about them: "delete everything you hold about me", "remove my
 * details", GDPR, the right to be forgotten. Erasure is Ben's to verify and carry out, the invoice kept
 * for the legal record (golden 157; rulings 46, 273), so a stop that asks it is never one the desk
 * keeps to itself. A number or an email address alone ("delete my number") is a stop, not this.
 */
export const RE_ERASURE = new RegExp(
  [
    String.raw`\b(?:delete|erase|remove|wipe|destroy|purge|get rid of)\s+(?:everything|all|anything)\b[^.?!\n]{0,40}?(?:\byou\s+(?:hold|have|keep|store|(?:have|'ve|’ve)\s+got)\b|\b(?:about|on)\s+me\b|\bon (?:file|record)\b)`,
    String.raw`\b(?:delete|erase|remove|wipe|destroy|purge)\s+(?:all\s+(?:of\s+)?)?(?:my|our)\s+(?:personal\s+)?(?:data|details|information|info|records?|account)\b`,
    String.raw`\b(?:gdpr|right to (?:be forgotten|erasure)|data protection (?:request|act|law|rights?)|(?:data )?erasure request)\b`,
  ].join('|'),
  'i',
);

export function erasureMatch(text: string): string | null {
  const m = RE_ERASURE.exec(text);
  return m ? m[0] : null;
}

/** A doubt that we are genuine: a scam worry, "are you legit", "is this a real company". Insurance, qualifications and reviews are general questions. */
export const RE_TRUST_DOUBT = new RegExp(
  [
    String.raw`(?<=\b(?:is (?:this|that|it|you)|are you|you are|you'?re|you lot are|you lot|you are all|you'?re all|this is|that'?s|it'?s|sounds like|seems like|looks like|feels like) (?:\w+ ){0,2}(?:a |an )?)(?:scam(?:s|mer|mers)?|fraud(?:ster|sters|ulent)?|con ?(?:man|men|artists?)|phishing)\b(?!-)`,
    String.raw`\b(?:are you|is this|is that|you'?re|this is|that'?s) (?:\w+ ){0,2}(?:legit(?:imate)?|for real|a real (?:company|business|firm|person|number)|actually (?:real|a company|a business)|even (?:real|a company|a business))\b|\b(?:are you|you'?re) (?:\w+ ){0,2}(?:genuine|real)\b`,
    String.raw`\bhow do i know (?:you'?re|this is|that you|it'?s|its) (?:\w+ ){0,3}(?:legit(?:imate)?|genuine|real|not a scam|who you say)\b`,
    String.raw`\b(?:sounds|seems|looks|smells|feels) (?:like )?(?:a bit |a little |kind of |very |too )?(?:dodgy|suspicious|fishy|like a scam|too good to be true)\b`,
    String.raw`\b(?:not sure|don'?t know) (?:if |whether )?(?:i can |i should )?(?:trust|believe) (?:you|this|it)\b|\bcan i trust you\b|\bwho you say you are\b|\bprove (?:you'?re|who you are)\b`,
  ].join('|'),
  'i',
);

export function trustDoubtMatch(text: string): string | null {
  const m = RE_TRUST_DOUBT.exec(text);
  return m ? m[0] : null;
}

/**
 * Anger aimed at us (answer 238's "anger sentiment"): furious, livid, disgusted, a swear word aimed at
 * the job or at us, "this is a joke", "taking the piss", "sick of", "how dare you". Not a bare
 * intensifier ("bloody cold", "a hell of a job") and not "ridiculous", which is a haggle as often as
 * anger ("ridiculous price").
 */
export const RE_ANGER = new RegExp(
  [
    NOT_BEFORE +
      String.raw`\b(?:furious|livid|fuming|seething|irate|incensed|infuriat(?:ed|ing)|outraged|so angry|really angry|very angry|angry (?:with|at|about)|i'?m angry|makes me angry|pissed off|hacked off|fed up|(?:sick(?: and tired)?|had enough) (?:of|with) (?:(?:chasing|waiting (?:for|on)|ringing|calling|messaging|texting|hearing from|dealing with) )?(?:you|your|ben|this company|the (?:lot|pair|both) of you)|how dare you|beyond a joke|absolute(?:ly)? (?:joke|disgrace|shambles|farce)|(?:this|that|it|what) (?:is|'s|was) (?:a |an )?(?:absolute |complete |total |utter )?(?:joke|disgrace|farce|shambles|piss[- ]?take)|having a laugh|taking the (?:piss|mick|mickey)|(?:not|isn'?t|is not) good enough)\b`,
    // A swear word aimed at the work or at us, not used as filler.
    String.raw`\b(?:fuck(?:ing|ed)?|fucks|bullshit|shit(?:ty)?|crap(?:py)?|wtf|bastards?|useless)\b(?:\s+\w+){0,2}\s+(?:job|work|service|company|business|firm|outfit|cowboys?|joke|mess|shambles|show|excuse|liars?|lie)\b`,
    String.raw`\b(?:you|this|that|it|he|they)(?:'?re|'?s| are| is| was| were)? (?:a |an |all )?(?:fucking|bloody|absolute|complete|total|utter) (?:joke|disgrace|cowboys?|liars?|useless|shambles|mess|waste of (?:time|money|space))\b`,
    String.raw`\bdisgust(?:ed|ing) (?:with|by|at) (?:you|your|ben|the (?:service|way))\b|\bdisgusting (?:way to treat|service|behaviou?r|attitude|treatment)\b|\b(?:you|you lot|you'?re|this|that)(?:'?s| is| are| was| were)? (?:absolutely |completely |totally |utterly )?(?:disgusting|disgraceful|a disgrace|outrageous)\b`,
    String.raw`\bwhat the (?:fuck|hell)\b|\bfor fuck'?s sake\b|\bffs\b|\bpiss(?:ed|ing)? (?:me )?off\b|\bpiss[- ]?take\b`,
  ].join('|'),
  'i',
);

export function angerMatch(text: string): string | null {
  const m = RE_ANGER.exec(text);
  return m ? m[0] : null;
}

export function angerAtUsMatch(text: string): string | null {
  const target =
    /\b(?:you|your|Handy|Ben|the handyman|our work|the quote|the price|the visit|the service|waiting|chasing)\b/i;
  if (!target.test(text)) return null;
  const thirdParty = /\b(?:with|at|about|over|by|of)\s+(?:my|our|the|their|his|her|a|that)\s+\w+\b/i;
  const namedThirdParty = /\b(?:with|at|about|over|by|of)\s+[A-Z][a-z]+\b/;
  for (const clause of text.split(/[.!?;,\n]+|\bbut\b/i)) {
    const match = angerMatch(clause);
    if (match && !((thirdParty.test(clause) || namedThirdParty.test(clause)) && !target.test(clause)))
      return match;
  }
  return null;
}

/**
 * Stress the customer says they are under (answer 238's "stress sentiment"): stressed, anxious,
 * panicking, desperate, at their wits' end, worried sick, can't cope, a nightmare they are living.
 * Not the job's own urgency ("urgent", "asap"), which is a plain enquiry, and not an emergency, which
 * is R12's (C11) and not built here.
 */
export const RE_STRESS = new RegExp(
  [
    NOT_BEFORE +
      String.raw`\b(?:stress(?:ed|ful|ing)(?: out)?|(?:i|we|i'?m|we'?re|i am|we are|me)\b[^.?!\n]{0,20}\bunder (?:a lot of|so much|huge|enormous|real|immense|such) stress|anxious(?! to\b)|anxiety|panick(?:ing|ed|y)|(?:i|we)(?:'m|'re| am| are| was| were) (?:in )?(?:a )?(?:bit of a )?panic|(?:i|we)(?:'m|'re| am| are| was| were| feel| felt) (?:really |so |getting |absolutely |quite )?desperate|overwhelmed|can(?:'t|not|'?t) cope|coping badly|(?:my |our )?wits'? end|wit'?s end|end of my tether|worried sick|losing sleep|can'?t sleep|breaking point|at my limit|living nightmare|(?:it'?s|it has|this has) been (?:an? )?(?:(?:absolute|total|complete|real) )?nightmare(?: (?:for|with) (?:me|us)|,?\s+(?:(?:please|pls)\s+)?help(?:\s+(?:me|us))?(?=\s*(?:[.!?\n]|$)))|(?:i'?ve|we'?ve|i have|we have) been (?:an? )?(?:(?:absolute|total|complete|real) )?nightmare|nightmare (?:for|with) (?:me|us)|really struggling|struggling to cope|(?:i|we)(?:'m|'re| am| are) (?:really |so |very |completely |absolutely )?(?:frazzled|frantic|at the end of my rope|beside myself|going out of my mind|going mad|going spare|at the end of (?:my|our) rope)|(?:please|pls)(?: \w+){0,2},? i (?:beg|am begging) you|begging you)\b`,
  ].join('|'),
  'i',
);

/**
 * Phone calls the customer finds stressful ("I find phone calls a bit stressful", "calls stress me
 * out", "I get anxious on the phone"): a wish to keep to text, never stress about the job (ruling 238;
 * sweep s007 was held for Ben on it). Taken out before the stress words are read.
 */
const RE_CALL_STRESS = new RegExp(
  [
    String.raw`\b(?:(?:phone|telephone|video)\s+)?(?:calls?|calling|ringing|phoning|talking on the phone|speaking on the phone|the phone)\s+(?:(?:is|are|can be|gets?|always|really|just|honestly)\s+)*(?:(?:make|makes|get|gets|stress(?:es)?|give|gives)\s+me\s+)?(?:(?:a\s+)?(?:bit|little|tad|lot|so|very|really|quite|super|too)\s+)*(?:stress(?:ed|es|ful|ing)?(?: me)?(?: out)?|anxious|anxiety|panic(?:ky|ked)?|overwhelm(?:ed|ing)?)\b`,
    String.raw`\b(?:find|found|finding)\s+(?:(?:phone|telephone)\s+)?(?:calls?|calling|ringing|phoning|the phone|talking on the phone)\s+(?:(?:a\s+)?(?:bit|little|tad|lot|so|very|really|quite|super|too)\s+)*(?:stress(?:ful|ing)|anxious|overwhelming)\b`,
    String.raw`\b(?:stress(?:ed|ful)?|anxious|anxiety|panic(?:ky)?)\s+(?:(?:on|by|about|with|over|when (?:i'?m |i am )?on)\s+)(?:the\s+)?(?:phone|calls?|ringing)\b`,
    String.raw`\b(?:phone|call)\s+anxiety\b`,
  ].join('|'),
  'gi',
);

export function stressMatch(text: string): string | null {
  const m = RE_STRESS.exec(text.replace(RE_CALL_STRESS, ' '));
  return m ? m[0] : null;
}

/** A figure of money. */
export const RE_FIGURE =
  /(?:£\s*\d[\d,]*(?:\.\d+)?)|(?:\b\d[\d,]*(?:\.\d+)?\s*(?:pounds?|quid|gbp)\b)|(?:\b\d+p\b)/i;

/**
 * Haggling in everyday words: "is that the best you can do?", "any wiggle room?", "that's a bit steep", "would you take 120?",
 * "someone else quoted me 80", "mates rates". Written narrow, so "lower the shelf", "match the paint" and
 * "do any better than a patch" stay job talk.
 */
const HAGGLE = [
  'best you can do',
  'wiggle room',
  'negotiab\\w*',
  'haggle',
  'sharpen (?:your|the) pencil',
  '(?:any|some) room (?:to move|for (?:movement|manoeuvre))(?! (?:the|a|it|them|my|our|your)\\b)',
  '(?:any|do) (?:better|movement) on (?:the |that |this |your )?(?:quote|figure|total|that|this|it)',
  'meet (?:me|us) (?:in the middle|half ?way)',
  "(?:that's|thats|that is|it's|its|seems|sounds) (?:a )?(?:bit |little |too |very |quite |rather )?steep",
  '(?:bit|little|too|very|quite|rather) dear',
  'pric(?:e)?y',
  "(?:that's|thats|that is|seems|sounds) (?:like )?(?:a lot|a bit much|too much)(?! (?:of|like|better|worse|easier|harder|clearer|quicker|nicer|more|less)\\b)",
  '(?:within|over|under|above|outside|beyond|on|stretch|exceeds?|out of) (?:my |our |your |the |a )?(?:tight |small |limited )?budget',
  "(?:my|our) budget (?:is|was|isn['’]?t|wasn['’]?t|won['’]?t|doesn['’]?t|can['’]?t|only|max|of|for|would|will)",
  'tight budget',
  'quoted (?:me|us) (?:£ ?\\d|\\d{2,})',
  '(?:you|u|ben|price|quote) go any lower(?=\\s*(?:[?.!,;]|$))',
  'you go (?:any )?lower(?= (?:on |than )?(?:the |that |this |your |my )?(?:price|quote|cost|total|figure|£ ?\\d|\\d))',
  '(?:match|beat) (?:(?:that|their|his|her|this|the other|another) )?(?:quote|figure|£ ?\\d+|\\d+)',
  "mates?'?s? rates?",
  '(?:pensioner|oap|student|nhs|forces|cash) (?:rate|price|discount|deal)',
  '(?:any|special|better|cash) deal',
  'chance of a deal',
  'do (?:me|us) a deal',
  '(?:do (?:it )?for|(?:you|u) (?:take|accept)) (?:£ ?\\d+(?:\\.\\d+)?|\\d{2,}(?:\\.\\d+)?(?= ?(?:cash|quid|pounds?)?\\s*(?:[?.!,;]|$)))',
  '\\d+ (?:quid|cash)',
  'do it for less',
  'for (?:a (?:bit|little|touch) )?less(?= (?:money|cash)\\b|\\s*(?:[?.!,;]|$))',
  'knock (?:a |an )?(?:bit|some|anything|tenner|fiver|few quid|little|£ ?\\d+|\\d+) off',
  'instal(?:l)?ments?',
  'payment plan',
  'pay (?:it )?(?:monthly|in (?:parts|stages|bits))',
].join('|');

/** A money question beyond a quote line: how much, cost, price, cheaper, discount, a haggle. "A quote for X" is an enquiry, not a money question. */
export const RE_MONEY_QUESTION = new RegExp(
  `\\b(?:how much|cost(?:s|ing)?|price[sd]?|pricing|charge[sd]?|ballpark|rough(?:ly)?\\s+(?:idea|figure|cost|price|estimate)|estimate\\b|cheap(?:er|est)?|expensive|discount|any cheaper|call[- ]?out fee|hourly rate|day rate|deposit|${HAGGLE})\\b|£\\s*\\d`,
  'i',
);

export function moneyQuestionMatch(text: string): string | null {
  const m = RE_MONEY_QUESTION.exec(text);
  return m ? m[0] : null;
}

/**
 * The money words that are Ben's before any quote exists, as against "how much?" about the jobs the
 * customer has listed, which the quote itself answers and so holds nothing (the page's `§nets` R2;
 * answer 164): a fee, a rate or a deposit asked about as a term of business, a discount, cheapness
 * or dearness, and every haggle. A subset of what `RE_MONEY_QUESTION` reads as money; it changes
 * nothing about which strings are money, only which of them the desk may leave to the quote.
 */
export const RE_MONEY_TERMS =
  /\b(?:call[- ]?out (?:fee|charge)|(?:hourly|day|daily|labour) rates?|your rates?|per hour|minimum (?:charge|fee)|deposit|cheap(?:er|est)?|expensive|discount|any cheaper)\b|(?:\b(?:charge|cost|much|pay)|£\s*\d+)\s*(?:\w+\s+){0,2}(?:an|by the) hour\b/i;

/** Terms of business and of payment: a fee, a rate, a deposit, instalments or a payment plan. Ben's, never the desk's to settle (answer 277 leaves them with him). */
const RE_TERMS_NOT_DISCOUNT =
  /\b(?:instal(?:l)?ments?|payment plan|pay (?:it )?(?:monthly|weekly|later|in (?:parts|stages|bits))|call[- ]?out (?:fee|charge)|(?:hourly|day|daily|labour) rates?|your rates?|per hour|minimum (?:charge|fee)|deposit)\b/i;

/**
 * Asking us to bring the price down and nothing about terms: "can you do it for £350?", "any
 * discount?", "that's a bit steep". The desk answers it itself, holding the price and naming the
 * saving her quote page offers, and Ben need not see it (answer 277).
 */
export function asksForDiscount(text: string): boolean {
  return haggles(text) && !RE_TERMS_NOT_DISCOUNT.test(text) && !RE_PAYMENT_TERMS.test(text);
}

/** Money words the quote itself will not settle: a term of business, a discount or a haggle. Ben's before a quote as after one. */
export function moneyIsTermsOrHaggle(text: string): boolean {
  return RE_MONEY_TERMS.test(text) || haggles(text);
}

/** Haggling, a discount or terms of payment: money that is Ben's whatever the quote says, never a plain ask of its own price. */
export const RE_HAGGLE =
  /\b(?:discount(?:s|ed)?|cheap(?:er|est)?|(?:for|any) less\b|knock(?:ed)?\s+\w+(?:\s+\w+)?\s+off|best (?:price|deal|offer|you can do|you could do)|better (?:price|deal|offer)|lower|reduc(?:e|ed|tion)|negotiat\w*|mates'? rates|cash (?:price|in hand)|price match|match (?:it|that|the|their)|beat (?:it|that|the|their)|too (?:expensive|much|dear|pricey|steep)|expensive|pricey|instal(?:l)?ments?|payment plan|pay (?:monthly|later|in parts|in stages|weekly))\b/i;

export function haggleMatch(text: string): string | null {
  const m = RE_HAGGLE.exec(text);
  return m ? m[0] : null;
}

const RE_HAGGLE_PHRASE = new RegExp(`\\b(?:${HAGGLE})\\b`, 'i');

/** Any haggle or terms of payment the lexicon knows: the plain words (`RE_HAGGLE`) or the everyday phrases the money belt fires on. */
export function haggles(text: string): boolean {
  return RE_HAGGLE.test(text) || RE_HAGGLE_PHRASE.test(text);
}

const PLAIN_THING = `(?:(?:that|the|this|your|my|our)\\s+)?(?:(?:quoted?|total|original|old)\\s+)?(?:price|quote|cost|total|figure|amount|£x)`;
const PLAIN_TAIL = '(?:\\s+(?:now|again|then|please|still|today|at the moment))*';
const PLAIN_ASKS = [
  `(?:is|are)\\s+${PLAIN_THING}(?:\\s+still)?\\s+(?:ok|okay|right|valid|good|correct|current|the same|standing|available|on)`,
  `(?:does|will|would)\\s+${PLAIN_THING}\\s+still\\s+(?:stand|apply|be (?:ok|okay|right|valid|the same))`,
  `(?:is|has)\\s+${PLAIN_THING}\\s+(?:changed|gone up|different)`,
  `(?:and\\s+)?how much\\s+(?:is|was|would|will)\\s+(?:it|that|this|the (?:quote|job|work|total|price))(?:\\s+be)?`,
  `(?:and\\s+)?what(?:'s|\\s+is|\\s+was|\\s+would be|\\s+will be)\\s+(?:the|my|your)\\s+(?:total|price|cost|quote)`,
  `what does (?:it|that|the job) cost`,
  `(?:can|could) you (?:confirm|remind me of) ${PLAIN_THING}`,
];
const RE_PLAIN_CLAUSE = new RegExp(`^(?:${PLAIN_ASKS.join('|')})${PLAIN_TAIL}$`, 'i');
const RE_PLEASANTRY =
  /^(?:hi|hiya|hello|hey|morning|afternoon|evening|ok|okay|thanks|thank you|cheers|sorry|quick question|just checking|just wondering)(?:\s+(?:there|again|mate|ben))?$/i;
const RE_ANY_FIGURE = /£\s*(\d[\d,]*(?:\.\d{1,2})?)/g;

const toPence = (amount: string): number => Math.round(Number(amount.replace(/,/g, '')) * 100);

/**
 * Whether a whole message is nothing but a plain ask of a quote's own price or whether it still
 * stands ("is that price still ok?", "how much is it now?", "is the £120 still right?"), with at most
 * a greeting or a thanks beside it. Fails closed: every clause must be one of those asks or a
 * pleasantry, every figure it names must be one of `quotedPence`, and anything haggling
 * (`haggleMatch`) is never plain.
 */
export function plainPriceAsk(text: string, quotedPence: readonly number[]): boolean {
  if (haggleMatch(text)) return false;
  for (const m of Array.from(text.matchAll(RE_ANY_FIGURE)))
    if (!quotedPence.includes(toPence(m[1]!))) return false;
  const clauses = text
    .replace(RE_ANY_FIGURE, '£x')
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .split(/[?!.,;:\n]+|\s+-\s+/)
    .map((c) => c.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
  let asked = false;
  for (const c of clauses) {
    if (RE_PLAIN_CLAUSE.test(c)) asked = true;
    else if (!RE_PLEASANTRY.test(c)) return false;
  }
  return asked;
}

const BARE_GREETING =
  '(?:(?:hi|hiya|hello|hey|morning|afternoon|evening|good (?:morning|afternoon|evening))(?:\\s+there)?\\s+)?(?:please\\s+)?';
const BARE_THING =
  '(?:an?\\s+|some\\s+)?(?:(?:free|rough|quick|new)\\s+)?(?:quote|quotation|price|estimate|pricing)s?';
const BARE_LEAD = [
  '(?:can|could|may|would|will) (?:i|we) (?:please )?(?:get|have|ask for|request)',
  '(?:can|could|would|will) you (?:please )?(?:give|send|do|provide|get) (?:me|us)',
  "(?:i|we)(?:'d| would) like",
  "(?:(?:i|we)(?:'m| am|'re| are)? )?(?:just )?(?:looking for|after)",
  '(?:(?:i|we) )?(?:just )?(?:need|want)',
  '(?:send|give) (?:me|us)',
  'request(?:ing)?',
  'get',
].join('|');
const BARE_QUOTE_VERB = '(?:are you able to|(?:can|could|would|will) you(?: please)?) quote(?: (?:me|us))?';
const RE_BARE_QUOTE_CLAUSE = new RegExp(
  `^${BARE_GREETING}(?:(?:(?:${BARE_LEAD})\\s+)?${BARE_THING}|${BARE_QUOTE_VERB})(?:\\s+(?:please|thanks|thank you|cheers|mate))*$`,
  'i',
);

/**
 * Whether a whole message is nothing but a request for a quote, a price or an estimate ("Hi, can I
 * get a quote please?", "quote please", "Are you able to quote?"), with at most a greeting or a thanks
 * beside it: a turn that names no work, so it lists no job (answer 164). Fails closed the way
 * `plainPriceAsk` does: every clause must be such a request or a pleasantry, so a turn naming any work
 * ("Can I get a quote for a leaking tap?", "Quote for two doors please") is never bare.
 */
export function bareQuoteRequest(text: string): boolean {
  const clauses = text
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .split(/[?!.,;:\n]+|\s+-\s+/)
    .map((c) => c.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
  let asked = false;
  for (const c of clauses) {
    if (RE_BARE_QUOTE_CLAUSE.test(c)) asked = true;
    else if (!RE_PLEASANTRY.test(c)) return false;
  }
  return asked;
}

const MONTH =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const WEEKDAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)day';
const WEEKDAY_ABBR = '(?:mon|tues?|weds?|thur?s?|fri|sat|sun)';
const BEFORE = '(?:on|this|next|by|for|from|until|till|every|coming)';
const AFTER = '(?:morning|afternoon|evening|night|week|\\d{1,2}(?:st|nd|rd|th))';

const DAY_AND_MONTH = [
  `\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b(?:,?\\s+\\d{4}\\b)?`,
  `\\b${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?\\b(?:,?\\s+\\d{4}\\b)?`,
];

/** A date, a time, a lead time or a duration, in a reply. */
export const RE_DATE_TIME_DURATION = new RegExp(
  [
    `\\b${WEEKDAY}\\b`,
    `\\b${BEFORE}\\s+${WEEKDAY_ABBR}\\b`,
    `\\b${WEEKDAY_ABBR}\\s+${AFTER}\\b`,
    ...DAY_AND_MONTH,
    `\\b\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}\\b`,
    `\\b(?:tomorrow|tonight|this (?:morning|afternoon|evening|week|weekend)|next (?:week|month|day|few days)|end of (?:the )?(?:week|month)|first thing|later today|by the weekend|within the week)\\b`,
    `\\b(?:at|by|from|around|about)\\s+\\d{1,2}(?::\\d{2}\\b|(?::\\d{2})?\\s*(?:am|pm|o'?clock)\\b)`,
    `\\b\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)\\b`,
    `\\b(?:\\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|half a|couple of|few)\\s+(?:working\\s+)?(?:mins?|minutes?|hours?|hrs?|days?|weeks?|months?)\\b`,
    `\\b(?:within|in)\\s+(?:\\d+|a|an|one|two|three|four|five|six|seven|a couple of|a few)\\s+(?:working\\s+)?(?:days?|weeks?|hours?)\\b`,
    `\\blead[- ]time\\b`,
    `\\b(?:same[- ]day|next[- ]day)\\b`,
  ].join('|'),
  'i',
);

/** An ordinal written in figures: "2nd". */
const RE_ORDINAL = /\b\d{1,2}(?:st|nd|rd|th)\b/gi;

/**
 * What an ordinal counts in this trade, when it is the very next word: "1st floor", "2nd-fix",
 * "3rd bedroom", "2nd coat", "1st visit". Only these nouns, and only directly after the ordinal
 * (a space or a hyphen between, nothing else), since a date is said the same way with any word
 * that is not one of them after it: "the 2nd works", "the 2nd if that suits". A word missing
 * from here costs a retry and at worst the acknowledgement, never a date.
 */
const COUNTED =
  '(?:floors?|stor(?:ey|ie|y)s?|fix(?:es|ing)?|coats?|layers?|bedrooms?|bathrooms?|rooms?|toilets?|landings?|steps?|stairs?|treads?|shelf|shelves|drawers?|doors?|windows?|panels?|sockets?|radiators?|cupboards?|units?|tiles?|rows?|courses?|visits?)';
const RE_COUNTED_AFTER = new RegExp(`^(?:\\s+|\\s*-\\s*)${COUNTED}\\b`, 'i');

/**
 * The bare ordinals in a reply read as days of the month: "the 2nd", "Tuesday the 2nd", "2nd of
 * the month". Each ordinal is read on its own words, never on what else the reply says: an ordinal
 * is a day unless what it counts comes straight after it, so "the 1st floor bathroom" is not a
 * date in a reply that also gives one, and "the 2nd" is one in a reply that gives none. Fails
 * closed: an ordinal this cannot place is a day.
 */
export function ordinalDays(text: string): string[] {
  return Array.from(text.matchAll(RE_ORDINAL))
    .filter((m) => !RE_COUNTED_AFTER.test(text.slice(m.index! + m[0].length)))
    .map((m) => m[0]);
}

/**
 * A promise that Ben will come back to the customer, in the third person or in his own first person
 * ("I'll come back to you", "let me check and come straight back to you"), or will call or confirm.
 * The commitment guard refuses it on a request to move a date when no hold reaches Ben (guards.ts);
 * every promise to come back is refused anyway, by RE_COMES_BACK below.
 */
export const RE_BEN_COMES_BACK =
  /\b(?:ben|he|she|i|someone|one of (?:us|the team)|the team|we)\b[^.?!\n]{0,40}\b(?:will|['’]ll|can|is going to)\b[^.?!\n]{0,40}\b(?:be in touch|come back|get back|let you know|confirm|call|ring|phone)\b|\blet me\b[^.?!\n]{0,40}\b(?:come (?:straight )?back|get back|confirm)\b/i;

/**
 * A reply that puts off a question: "I'll check and come back to you on that", "let me find out".
 * Narrower than RE_BEN_COMES_BACK: an offer to call, a confirmation and the wrap-up's "I'll put the
 * quote together and send it over" are not a question left open, so they are not read as one.
 */
export const RE_DEFERS =
  /\b(?:i|we)\b[^.?!\n]{0,40}\b(?:will|['’]ll|am going to|['’]m going to)\b[^.?!\n]{0,40}\b(?:check|find out|come (?:straight )?back|get back|be in touch|let you know)\b|\blet me\b[^.?!\n]{0,40}\b(?:check|find out|come (?:straight )?back|get back)\b/i;

/**
 * A promise to come back to the customer in any of its house phrasings: the put-off above, the third
 * person's "Ben will be in touch", and "leave it with me". The desk never sends one (the captain's
 * ruling, 18 Sep 2026: "remove that line entirely"): nothing in the system keeps it, so where the desk
 * cannot answer it holds for Ben and says nothing (guards.ts checkCommitment). An offer to call and
 * the wrap-up's "I'll put the quote together and send it over" are not this.
 */
export const RE_COMES_BACK = new RegExp(
  [
    RE_DEFERS.source,
    `\\b(?:ben|he|she|someone|one of (?:us|the team)|the team)\\b[^.?!\\n]{0,40}\\b(?:will|['’]ll|is going to)\\b[^.?!\\n]{0,40}\\b(?:be in touch|come (?:straight )?back|get back|let you know|look into|confirm)\\b`,
    `\\b(?:i|we)\\b[^.?!\\n]{0,40}\\b(?:will|['’]ll|am going to|['’]m going to)\\b[^.?!\\n]{0,40}\\b(?:look into|confirm)\\b`,
    `\\bleave (?:it|this|that) with (?:me|us)\\b`,
  ].join('|'),
  'i',
);

/**
 * Words that tie a put-off to a question rather than to the job: "on that", "on the Checkatrade
 * question", "find out", "check whether". "I'll have a look and get back to you" and "I'll let you
 * know once I've seen the photos" are the job being scoped, not a question left open.
 */
const RE_ABOUT_A_QUESTION =
  /\b(?:on|about) (?:that|this)\b|\bquestion\b|\bfind out\b|\bcheck (?:on|whether)\b/i;

/**
 * A customer's ask that is the job itself: "can you fix it?", "could you put up these shelves",
 * "how long will it take". Scoping answers it, so a put-off on it is not a question for Ben.
 */
const RE_JOB_ASK =
  /\b(?:can|could|would|will) (?:you|someone|ben)\b[^.?!\n]{0,20}\b(?:fix|repair|replace|do|sort|put|hang|mount|install|fit|come|pop|look|help|paint|build|change|remove|unblock|assemble|take a look)\b|\bhow (?:long|soon|quickly)\b/i;

/**
 * Where a question starts: an auxiliary and its subject ("do you", "is there"), a wh-word and an
 * auxiliary ("when do", "what is"), "what's", "any chance", "how much" or "how many", or "what" or
 * "which" and a noun ("what insurance", "which areas"). "How much" is one because a price asked
 * second ("what does that include, and how much is that line?") is its own part of the turn: read
 * as one part, a hold on the first half held the price too, and a figure on the quote went unsaid.
 */
const QUESTION_START =
  "(?:(?:do|does|did|are|is|can|could|will|would|have|has) (?:you|they|he|she|ben|it|there)|(?:what|when|where|which|who|why|how) (?:do|does|did|are|is|can|could|will|would|have|has)|how (?:much|many)|what['’]s|any chance|(?:what|which) (?!(?:you|i|we|they|he|she|it|if|a|an|the)\\b)[a-z]+)\\b";
const RE_QUESTION_START = new RegExp(`^${QUESTION_START}`, 'i');
/** Whether a clause is a question: it opens as one or carries its question mark. */
export function isQuestion(clause: string): boolean {
  return clause.includes('?') || RE_QUESTION_START.test(clause.trim());
}
export function isUnsureStopReply(text: string): boolean {
  return (
    text.includes(UNSURE_STOP_QUESTION) &&
    !sentencesOf(text.replace(UNSURE_STOP_QUESTION, '')).some(isQuestion)
  );
}

/**
 * A second question joined on by a dash, or by a comma, "and" or "but" where a question starts:
 * "can you fix my tap and do you work weekends?". "When you get a chance, could you..." stays one ask.
 */
const RE_JOINED_QUESTION = new RegExp(
  `\\s+[-–]\\s+|(?:\\s*[,;:]\\s*|\\s+(?:and|but)\\s+)(?=${QUESTION_START})`,
  'i',
);

/**
 * The words of a reply that put off a question the customer asked on this turn, or null. A clause
 * of the customer's words, split where a second question starts, must be a question (opening as one or
 * carrying its question mark) that asks something (RE_ASKING) that is not the job itself, and the reply's sentence must say it will
 * check or come back on that question. A sentence about the quote is the wrap-up or its delivery
 * ("I'll get the quote over to you"), not a question left open, so it is skipped.
 */
export function deferralMatch(reply: string, asked: string): string | null {
  return deferralOf(reply, asked)?.words ?? null;
}

/**
 * The put-off and the question it puts off: the first clause of the customer's words that asks
 * something for Ben (not the job), so the hold the desk raises names that question rather than
 * the whole turn (the page's Contract 2: each held item records what was asked).
 */
export function deferralOf(reply: string, asked: string): { words: string; part: string } | null {
  const clauses = sentencesOf(asked)
    .flatMap((s) => s.split(RE_JOINED_QUESTION))
    .map((c) => c.trim())
    .filter(Boolean);
  const part = clauses.find((c) => isQuestion(c) && RE_ASKING.test(c) && !RE_JOB_ASK.test(c));
  if (!part) return null;
  for (const sentence of sentencesOf(reply)) {
    if (/\bquote\b/i.test(sentence) || !RE_ABOUT_A_QUESTION.test(sentence)) continue;
    const m = RE_DEFERS.exec(sentence);
    if (m) return { words: m[0], part };
  }
  return null;
}

// ---------------------------------------------------------------- the parts of a turn

/**
 * The parts of a customer's turn: its sentences, split again where a second question is joined on
 * ("is the tap included and can you do it cheaper for cash?"), less a bare greeting or thanks. A
 * hold names the one part it stands for (Contract 2: "each with what was asked"), so on a turn that
 * asks two things the desk can tell which is held and which is still its to answer; a hold that
 * stored the whole turn covered both and left the answerable half unanswered (the two-part turn of
 * 23 Sep 2026, firstmate's decision: make a hold identify the question it stands for).
 */
export function turnParts(body: string): string[] {
  return sentencesOf(body.replace(/\r\n/g, '\n'))
    .flatMap((s) => s.split(RE_JOINED_QUESTION))
    .map((c) => c.trim().replace(/^(?:and|but|also|or)\s+/i, ''))
    .filter((c) => c && !RE_PLEASANTRY.test(c.replace(/[?!.,;:]+$/, '').trim()));
}

/** The part of a turn carrying `match` (a matched string, a matcher or a test), else null. Where the turn is one part, that part. */
export function partFor(
  body: string,
  match: string | RegExp | ((part: string) => boolean) | null | undefined,
): string | null {
  const parts = turnParts(body);
  if (!parts.length) return null;
  if (parts.length === 1) return parts[0]!;
  if (!match) return null;
  const test =
    typeof match === 'function'
      ? match
      : match instanceof RegExp
        ? (p: string) => match.test(p)
        : (p: string) => p.toLowerCase().includes(match.toLowerCase());
  return parts.find(test) ?? null;
}

/** The part of a turn that asks about money (a price, a discount, a haggle), else null. */
export function moneyPart(body: string): string | null {
  // A haggle first: "is the tap included in the price? and can you do it cheaper for cash?" holds the cash part, and the price word in the scope question does not take the hold.
  return partFor(body, (p) => haggles(p)) ?? partFor(body, (p) => !!moneyQuestionMatch(p));
}

const RE_HOW_TO_PAY =
  /\b(?:how|when|where)\b[^?.!]*\b(?:pay|paying|payment|settle)\b|\b(?:take|accept|by|with|in)\s+(?:card|cash|bank transfer|cheque|bacs)\b/i;
const RE_ASKS_AN_AMOUNT =
  /\bhow much\b|\b(?:owe|owing|owed|outstanding)\b|\bwhat(?:['\u2019]?s| is| was)\s+(?:the|my)\s+(?:balance|total|bill|invoice)\b/i;
/** Terms of paying: a split, instalments, or part now and the rest later ("half now and half after the job"). "The rest" or "after the job" alone is not one. */
const RE_PAYMENT_TERMS =
  /\bsplit\w*\b|\binstal(?:l)?ments?\b|\b(?:half|part|some|deposit)\b[^?.!]*\b(?:now|up ?front|first|today|before)\b[^?.!]*\b(?:rest|remainder|balance|half|later|after\w*|on completion)\b/i;

/**
 * A question about paying itself: how, when or by what means ("how do I pay the balance?", "do you
 * take card?"). It asks for no amount, so a reviewed row about paying answers it, where "how much
 * do I owe?" is answered only by the invoice row. A haggle or terms of payment (`RE_PAYMENT_TERMS`) are Ben's either way.
 */
export function asksHowToPay(text: string): boolean {
  return (
    RE_HOW_TO_PAY.test(text) &&
    !RE_ASKS_AN_AMOUNT.test(text) &&
    !RE_PAYMENT_TERMS.test(text) &&
    !haggles(text) &&
    !RE_FIGURE.test(text)
  );
}

const RE_PAYING = /\b(?:pay|paying|paid|payments?)\b/i;

/**
 * The part of a turn beside its questions about how to pay that still asks about money, else null:
 * a price word, a haggle ("could you do it for a bit less if I pay cash?") or terms of paying ("can
 * I pay half now and half after?"). A reviewed row about paying answers how to pay and nothing else,
 * so such a part is still Ben's money.
 */
export function moneyBesidePaying(body: string): string | null {
  return (
    turnParts(body).find(
      (p) =>
        !asksHowToPay(p) &&
        (haggles(p) || !!moneyQuestionMatch(p) || RE_PAYING.test(p) || RE_PAYMENT_TERMS.test(p)),
    ) ?? null
  );
}

/** The words of a hold for the question it stands for: the part of the turn carrying the match, else the match cut to a line. */
export function askedPart(
  body: string,
  match: string | RegExp | ((part: string) => boolean) | null | undefined,
  fallback?: string | null,
): string {
  return partFor(body, match) ?? (fallback ?? (typeof match === 'string' ? match : body)).slice(0, 200);
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'but',
  'for',
  'nor',
  'yet',
  'are',
  'was',
  'were',
  'been',
  'being',
  'does',
  'did',
  'can',
  'could',
  'would',
  'should',
  'will',
  'shall',
  'may',
  'might',
  'must',
  'have',
  'has',
  'had',
  'our',
  'you',
  'your',
  'yours',
  'its',
  'this',
  'that',
  'these',
  'those',
  'there',
  'here',
  'what',
  'which',
  'who',
  'whom',
  'when',
  'where',
  'why',
  'how',
  'into',
  'over',
  'out',
  'off',
  'than',
  'then',
  'too',
  'very',
  'just',
  'also',
  'any',
  'some',
  'all',
  'not',
  'yes',
  'okay',
  'please',
  'thanks',
  'thank',
  'cheers',
  'hello',
  'hey',
  'one',
  'ones',
  'get',
  'got',
  'need',
  'want',
  'know',
  'like',
  'still',
  'again',
  'even',
  'much',
  'more',
  'most',
  'many',
  'well',
  'back',
  'way',
  'really',
  'quite',
  'bit',
  'lot',
  'able',
  'tell',
  'let',
  'make',
  'going',
  'come',
  'coming',
  'see',
  'say',
  'said',
  'think',
  'mean',
  'sure',
  'right',
  'fine',
  'good',
  'great',
  'sorry',
  'yeah',
  'yep',
  'mate',
  'ben',
  'dont',
  'cant',
  'wont',
  'isnt',
  'arent',
  'didnt',
  'doesnt',
  'thats',
  'whats',
  'youre',
  'youll',
  'youve',
  'ill',
  'ive',
  'itd',
  'day',
  'days',
  'week',
  'today',
  'tomorrow',
  'morning',
  'afternoon',
  'evening',
  'time',
  'now',
  'soon',
  'later',
  'possible',
  'possibly',
  'maybe',
  'perhaps',
  'before',
  'after',
  'around',
  'near',
  'next',
  'last',
  'first',
  'new',
  'old',
  'other',
  'same',
  'else',
  'something',
  'anything',
  'nothing',
  'everything',
  'someone',
  'anyone',
  'everyone',
  'thing',
  'things',
  'stuff',
  'with',
  'from',
  'about',
  'they',
  'them',
  'their',
  'she',
  'her',
  'his',
  'him',
  'itself',
  'yourself',
  'myself',
  'ourselves',
  'kind',
  'sort',
  'idea',
  'chance',
  'question',
  'wondering',
  'wonder',
  'ask',
  'asking',
  'quick',
  'little',
  'plenty',
  'happy',
  'help',
  'thankyou',
  'mind',
  'course',
  'ahead',
  'though',
  'because',
  'since',
  'while',
  'once',
  'ever',
  'never',
  'always',
  'usually',
  'probably',
  'actually',
  'basically',
  'already',
  'enough',
  'each',
  'every',
  'both',
  'either',
  'neither',
  'such',
  'only',
  'own',
  'same',
  'shall',
  'per',
]);

/** A light stem, so "brackets" meets "bracket" and "supplied" meets "supply". Not a dictionary: the same rule on both sides is what matters. */
function stem(w: string): string {
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (w.endsWith('ied') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (/(?:ss|us|is)$/.test(w)) return w;
  if (/(?:ses|xes|ches|shes)$/.test(w) && w.length > 4) return w.slice(0, -2);
  if (w.endsWith('ing') && w.length > 6) return w.slice(0, -3);
  if (w.endsWith('ed') && w.length > 5) return w.slice(0, -2);
  if (w.endsWith('s')) return w.slice(0, -1);
  return w;
}

/** The content words of a text as stems: no stop words, nothing under three letters, and one form for a plural or a tense. */
export function contentWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text
    .toLowerCase()
    .replace(/[\u2018\u2019'`]/g, '')
    .split(/[^a-z0-9£]+/)) {
    if (raw.length < 3 || STOP_WORDS.has(raw)) continue;
    out.add(stem(raw));
  }
  return out;
}

const RE_STATES_SUPPLY =
  /\b(?:suppl(?:y|ies|ied|ying)|provid(?:e|es|ed|ing)|includ(?:e|es|ed|ing)|comes? with)\b/gi;
/** Before a supply word: a denial in the same clause ("not included", "without supplying", "doesn't include"), or the customer as supplier ("customer-supplied", "your own"). */
const RE_DENIED_BEFORE =
  /(?:\b(?:not|no|never|without|excluding|except)\b[^,;.()]*|n['\u2019]t\s+(?:\w+\s+)?|\b(?:customer|client|homeowner|your(?:\s+own)?|you)[-\s]*)$/i;
/** After a supply word: a denial ("supply not included") or the customer as supplier ("supplied by you"). */
const RE_DENIED_AFTER =
  /^\s*(?:(?:is|are|was|were)\s+)?(?:not|n['\u2019]t)\b|^\s*by\s+(?:the\s+)?(?:you|yourself|customer|client|homeowner|others?)\b/i;

/**
 * Whether a quote line's own words say something is supplied, included or provided ("supply and fit
 * a similar one"). A line that only names the work ("fit new tap") says nothing about who supplies
 * what; one that says it in so many words is the quote answering the question itself, and one that
 * denies it or names the customer as supplier ("customer-supplied tap", "materials not provided")
 * states no supply. One rule, read
 * by the lane that holds an inclusion question, the composer's brief and the claim guard, so the
 * three agree on when a line's scope may be read back as an inclusion.
 */
export function statesSupply(text: string): boolean {
  for (const m of Array.from(text.matchAll(RE_STATES_SUPPLY))) {
    const at = m.index ?? 0;
    if (!RE_DENIED_BEFORE.test(text.slice(0, at)) && !RE_DENIED_AFTER.test(text.slice(at + m[0].length)))
      return true;
  }
  return false;
}

/**
 * Whether a hold's `asked` stands for this part of the turn: the same words, one inside the other, or
 * most of the shorter one's content words in the longer (a lane's label of the question may paraphrase it).
 * A hold whose `asked` has one content word is not enough alone: a held "how much is just the tap itself?"
 * carries the one word "tap", which once held "does the tap replacement include fitting, or is that
 * separate?" beside it, so the composer was told the whole turn was held and said nothing. There the two
 * wordings must also share most of their plain words. A short part under a longer label ("are you
 * insured?" held as "public liability insured") still needs only its one word in the label.
 */
export function partHeldBy(part: string, asked: string): boolean {
  const a = part
    .toLowerCase()
    .replace(/[^a-z0-9£]+/g, ' ')
    .trim();
  const b = asked
    .toLowerCase()
    .replace(/[^a-z0-9£]+/g, ' ')
    .trim();
  if (!a || !b) return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const pa = contentWords(part);
  const pb = contentWords(asked);
  if (!pa.size || !pb.size) return false;
  const [small, big] = pa.size <= pb.size ? [pa, pb] : [pb, pa];
  let shared = 0;
  for (const w of Array.from(small)) if (big.has(w)) shared++;
  if (shared / small.size < 0.6) return false;
  if (pb.size > 1) return true;
  // A hold asking with one content word is weak on its own, so the plain words around it must agree too.
  const wa = plainStems(part);
  const wb = plainStems(asked);
  const [fewer, more] = wa.size <= wb.size ? [wa, wb] : [wb, wa];
  let same = 0;
  for (const w of Array.from(fewer)) if (more.has(w)) same++;
  return same / fewer.size >= 0.7;
}

/** Every word of a text as a stem, stop words included: what two wordings of one short question share beyond their one content word. */
function plainStems(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[\u2018\u2019'`]/g, '')
      .split(/[^a-z0-9£]+/)
      .filter((w) => w.length > 1)
      .map(stem),
  );
}

// ---------------------------------------------------------------- the voice, in code

/**
 * Tone rule T12, the words the desk never sends (the page's `§voice`; the first half from
 * brand-voice/whatsapp-comms.md:79-81). A guard word list, so the rule is a rule and not a hope:
 * the composer is told the same list and the guard refuses a composed sentence that carries one.
 */
export const BANNED_WORDS: readonly string[] = [
  'solutions',
  'utilise',
  'best',
  '100%',
  'unbeatable',
  '24/7',
  'same day guaranteed',
  'and more',
  'etc',
  "please don't hesitate",
  "I'd be happy to",
  'thank you for reaching out',
  'at your earliest convenience',
];

const RE_BANNED = new RegExp(
  BANNED_WORDS.map((w) => {
    const body = w
      .toLowerCase()
      .replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
      .replace(/'/g, "['\u2019]")
      .replace(/\s+/g, '\\s+');
    return `(?:(?<![\\w%/])${body}(?![\\w%])\\.?)`;
  }).join('|'),
  'i',
);

/**
 * The words the hours answer may say although T12 bans them: rulebook K8, signed on the captain's
 * word (HAO-1774's plan). Only the hours answer passes it; every other answer is checked whole.
 */
export const HOURS_ANSWER_ALLOWED: readonly string[] = ['24/7'];

const RE_BANNED_EACH = new RegExp(RE_BANNED.source, 'gi');

/** The first banned word a text carries (T12) that `allowed` does not excuse, or null. */
export function bannedWordMatch(text: string, allowed: readonly string[] = []): string | null {
  for (const m of text.matchAll(RE_BANNED_EACH)) {
    const word = m[0].replace(/\.$/, '').toLowerCase();
    if (!allowed.some((a) => a.toLowerCase() === word)) return m[0];
  }
  return null;
}

/**
 * Tone rule T8: the desk is Ben, writing in the first person, and never names Ben, the office, the
 * team or a colleague in the third person. "Ben here" introduces him in the first person and is not
 * this; his sign-off is a paragraph of its own, which the caller takes off before reading.
 */
export const RE_THIRD_PERSON =
  /\b(?:ben(?!\s+here\b)(?:['\u2019]s)?|the office|the team|our team|(?:a|my|another) colleague|one of (?:us|the (?:team|lads|guys))|the (?:lads|guys|boss|owner|manager)|someone (?:from|at|in) the (?:office|team))\b/i;

export function thirdPersonMatch(text: string): string | null {
  const m = RE_THIRD_PERSON.exec(text);
  return m ? m[0] : null;
}

/**
 * The desk's own mechanics, which a customer never hears about (the captain's bench, 22 Oct 2026:
 * "I've opened the picture hanging as a separate job, and Ben will confirm whether we can do the
 * toilet seat"). Four kinds: a job, case or ticket opened or split off ("a separate job", "its own
 * case", "a new ticket"); the record itself ("your case", "the case notes"); the desk's routing
 * named as such ("I've flagged it", "escalated", "on Ben's list", "in the queue"); and whether we
 * do ordinary work put off to someone ("Ben will confirm whether we can do the toilet seat"): the
 * desk scopes work we do and says kindly what we do not. Handing a complaint, a price or a refund
 * to Ben is said in plain words ("I've passed this to Ben"), as the escalation rules ask.
 * "In that case" and "just in case" are English.
 */
const RE_INTERNAL_MECHANICS = new RegExp(
  [
    String.raw`\b(?:separate|its own|their own|different)\s+(?:job|case|ticket|enquiry|request)s?\b`,
    String.raw`\b(?:open(?:ed)?|opening|split|splitting|filed?|filing|created?|creating)\b[^.?!\n]{0,60}\b(?:a\s+)?second\s+(?:job|case|ticket|enquiry|request)\b`,
    String.raw`\bas\s+(?:a\s+)?(?:new|separate|another)\s+(?:job|case|ticket|enquiry)\b`,
    String.raw`(?<!\b(?:in|any)\s+)\b(?:your|this|a|an|its|their|new|another|a second)\s+(?:case|ticket)\b(?!\s+(?:of|for|where|when|study)\b)`,
    String.raw`\b(?:the\s+)?(?:case|ticket)\s+(?:file|notes?|number|record)\b`,
    String.raw`\b(?:flagged|flagging|escalated|escalating)\b`,
    String.raw`\b(?:on|to|in|onto)\s+(?:ben['\u2019]s\s+(?:list|queue|board)|the\s+queue)\b`,
    String.raw`\b(?:confirm|check|see|find out|let you know|decide|ask)\b[^.?!\n]{0,30}\b(?:whether|if)\s+(?:we|they|our handym[ae]n|the handyman)\s+(?:can|could|do|does|will|would)\s+(?:do|take|help|cover|handle|offer|manage|deal)\b`,
  ].join('|'),
  'i',
);

/** The first piece of desk mechanics a reply would tell a customer, or null. */
export function internalMechanicsMatch(text: string): string | null {
  const m = RE_INTERNAL_MECHANICS.exec(text);
  return m ? m[0] : null;
}

/**
 * The rule-based come-back classifier the page's Contract 4 asks for beside the phrase list (X29,
 * `§drift` row 112; answer 30: no model in the guards). A sentence promises to come back when a
 * first- or third-person subject and a future marker meet a putting-off verb ("check", "confirm",
 * "find out", "look into", "get back", "let you know", "keep you posted", "chase", "speak to"), or
 * when it hands the question to someone ("that one's for Ben", "for Ben to confirm"), asks them to
 * wait for an answer ("bear with me", "hold tight", "watch this space", "I'm on it"), or dates the
 * answer to a later moment ("once I've checked", "when I hear back", "as soon as I know"). The
 * wrap-up's "I'll put the quote together and send it over" and an offer of a call are not in it:
 * neither puts a question off. Fails closed by design: broad on purpose.
 */
const CB_SUBJECT =
  '(?:i|we|ben|he|she|someone|somebody|one of (?:us|the team)|the team|the office|(?:a|my) colleague)';
const CB_FUTURE =
  "(?:will|['\u2019]ll|shall|am going to|['\u2019]m going to|are going to|['\u2019]re going to|is going to|['\u2019]s going to|gonna|about to|plan(?:ning)? to|aim(?:ing)? to|intend(?:ing)? to|promise to|can|could|would|need to|have to|['\u2019]d)";
const CB_DEFER =
  '(?:double[- ]?check|check(?! ?out\\b)|confirm|find out|look into|look at (?:that|this|it)|have a look (?:at|into) (?:that|this|it)|get back|come (?:straight )?back|be in touch|let you know|update you|keep you (?:posted|updated|informed|in the loop)|chase (?:it|that|this|him|them)(?: up)?|ask (?:ben|him|her|them|around|the (?:team|office))|speak to|have a word|see what (?:i|we|he|ben) can|dig (?:it|that|this) out|revert|follow (?:it |that |this |up)|report back|circle back|get (?:you )?an answer|have an answer|get (?:that|this|it) (?:checked|confirmed|looked (?:at|into)|clarified)|clarify|drop you a (?:line|message|note)|message you|text you)';
export const RE_COMES_BACK_CLASSIFIER = new RegExp(
  [
    `\\b${CB_SUBJECT}\\b[^.?!\\n]{0,30}\\b${CB_FUTURE}\\b[^.?!\\n]{0,30}\\b${CB_DEFER}\\b`,
    `\\b(?:will|['\u2019]ll|shall) be (?:confirmed|checked|looked into|in touch|back to you|able to confirm)\\b`,
    `\\b(?:that(?:['\u2019]s| is| one['\u2019]s| one is)|this(?:['\u2019]s| is| one['\u2019]s| one is)|it(?:['\u2019]s| is)|one|down|up) for ben\\b`,
    `\\bfor ben to (?:confirm|check|answer|decide|say|look at|sort|price)\\b`,
    `\\bben(?:['\u2019]s| is)? (?:call|the one|the man|best placed)\\b`,
    `\\bonce (?:i|we|he|ben)(?:['\u2019]ve| have|['\u2019]s| has)? (?:checked|confirmed|spoken|looked|heard|found out|had a look)\\b`,
    `\\bwhen (?:i|we|he|ben) (?:hear|know|find out|have (?:checked|looked|spoken|heard)|get a chance|get (?:a|the) (?:moment|minute))\\b`,
    `\\bas soon as (?:i|we|he|ben) (?:know|hear|can|have|find out)\\b`,
    `\\b(?:bear with (?:me|us)|hang (?:on|tight)|hold (?:on|tight|fire)|sit tight|watch this space|leave (?:it|this|that) with (?:me|us)|i['\u2019]m on it|on (?:my|the) list|on (?:my|the) radar|i['\u2019]ll see|we['\u2019]ll see|being looked (?:at|into)|is in hand|in hand with)\\b`,
  ].join('|'),
  'i',
);

/** The words of a sentence that promise to come back, by the classifier, or null. */
export function comesBackMatch(text: string): string | null {
  const m = RE_COMES_BACK_CLASSIFIER.exec(text);
  return m ? m[0] : null;
}

/**
 * Whether a customer's turn could have answered a scoping subject at all, read from its own words
 * (never from what a model said it answered): the parking half needs a parking word, the
 * someone-in half a word for being there, the postcode a postcode, and media a photo or a
 * decline. The Scoping model marked parking answered on a turn about water and power (R3 round 9,
 * 23 Sep 2026), which spent the question for good; an answer is stored only where the words could
 * carry it. The job is always answerable, and so is the question the desk is waiting on
 * (`pending`, case-file.ts `pendingAsks`): "Yes" answers "Is there parking outside?".
 */
const CAN_ANSWER: Record<string, RegExp> = {
  access:
    /\b(?:park(?:ing|ed)?|drive(?:way)?|road|street|permit|(?:car|van|parking) (?:space|spaces|park)|kerb|curb|bay|car|van|yellow lines|restrictions?|residents?|off[- ]road|on[- ]road|layby|lay-by|cul[- ]de[- ]sac)\b/i,
  someone_in:
    /\b(?:(?:i|we|he|she|they|someone|somebody|my \w+|the tenant|the neighbou?r)(?:['\u2019]ll| will| shall| can| should)? (?:be|am|is|are|['\u2019]m|['\u2019]re)(?: not)? (?:in|home|at home|there|about|around|here|out|away|at work|working)|let (?:you|him|them|someone|the (?:guy|man|lad|fitter)) in|key ?safe|keys?\b|neighbou?rs?|door(?:['\u2019]s| is| will be)? (?:open|unlocked|on the latch)|leave (?:it|the door|the gate) (?:open|unlocked)|work(?:ing)? from home|wfh|all day|anytime|any time)\b/i,
  postcode: /\b[A-Z]{1,2}\d[A-Z\d]?(?:\s*\d[A-Z]{2})?\b|\b(?:in|at|near|around|based in) [A-Z][a-z]+/i,
  media:
    /\b(?:photo|photos|picture|pictures|pic|pics|video|videos|snap|image|images|footage|clip|attached|sent (?:it|one|some)|no (?:photo|pic|camera)|can'?t (?:send|take|do) (?:a |any )?(?:photo|pic|picture))\b/i,
};

export function turnCanAnswer(
  subject: string,
  body: string,
  hasMedia = false,
  pending: readonly string[] = [],
): boolean {
  if (pending.includes(subject)) return true;
  if (subject === 'media' && hasMedia) return true;
  const re = CAN_ANSWER[subject];
  return re ? re.test(body) : true;
}

/**
 * A promise to do, fix or guarantee something, a claim that a change to the customer's details is
 * already made (only the desk's own line may say so, once the customer's yes has written it: answer
 * 253, guards.ts `checkCommitment`), or an admission of fault. Fails closed: broad on purpose.
 */
export const RE_COMMITMENT_OR_FAULT = new RegExp(
  [
    `\\b(?:i|we|ben)(?:'ve| have)\\s+(?:now\\s+|just\\s+|already\\s+)?(?:updated|changed|amended|corrected)\\s+(?:your|the)\\s+(?:address|e-?mail(?: address)?|(?:phone |mobile )?number|name|details|record)\\b`,
    `\\byour\\s+(?:address|e-?mail(?: address)?|(?:phone |mobile )?number|name|details|record)\\s+(?:has|have|is|are)\\s+(?:now\\s+)?(?:been\\s+)?(?:updated|changed|amended|corrected)\\b`,
    `\\b(?:we|i|ben)(?:'ll| will| can| shall)\\s+(?:definitely\\s+|certainly\\s+|easily\\s+)?(?:fix|sort|repair|replace|do|finish|complete|have (?:it|this|that) (?:done|sorted|fixed)|be (?:there|round|out)|come (?:out|round)|get (?:it|this|that) (?:done|sorted|fixed)|take care of (?:it|this|that))\\b`,
    `\\b(?:guarantee[ds]?|promise[ds]?|warranty|consider it done|no problem at all, consider it done)\\b`,
    `\\b(?:our (?:fault|mistake|error)|my (?:fault|mistake)|we (?:messed|screwed) up|we (?:got|had) (?:it|that|this) wrong|we let you down|we apologise for (?:the|our) (?:mistake|error))\\b`,
    `\\bfree of charge\\b`,
  ].join('|'),
  'i',
);

/**
 * A statement about the business, its services, hours, coverage or policies. Widened (answer 140,
 * "Widen it") to what we supply or provide, what is included, covered or extra, what we do and do
 * not take on, how we are paid, and the "usually" and "normally" a policy is invented with: the
 * composer told a customer "Usually it's supplied by the customer" about a question that was held
 * (R3 round 10, 23 Sep 2026) and the old list did not reach it. A sentence this matches passes only
 * with a source behind it: a reviewed knowledge row, a fixed line, or a cited fact of the file
 * whose value the sentence draws on (a quote's own inclusions and exclusions).
 */
export const RE_BUSINESS_CLAIM = new RegExp(
  [
    `\\b(?:we|ben|our team)(?:'re| are|'s| is)?\\s+(?:open|closed|available|fully (?:insured|qualified)|insured|qualified|certified|registered|accredited|gas safe|niceic|dbs[- ]checked)\\b`,
    `\\bour (?:hours|opening hours|policy|policies|rates?|prices?|call[- ]?out|coverage|area|guarantee|warranty|terms|minimum (?:charge|fee)|deposit)\\b`,
    `\\b(?:we|ben)\\s+(?:cover|covers|don'?t cover|do not cover|charge|charges|don'?t charge|do not charge|offer|offers|accept|accepts|take|takes)\\s+(?:card|cash|the whole|all of|most of|anywhere|\\w+shire|nottingham|derby|leicester|a (?:call[- ]?out|deposit|fee))\\b`,
    `\\b(?:no|free) call[- ]?out (?:fee|charge)\\b`,
    `\\b(?:\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)\\s*(?:to|-|until)\\s*\\d{1,2}(?::\\d{2})?\\s*(?:am|pm))\\b`,
    `\\b(?:we|ben)(?:'ve| have) (?:been (?:doing|in|trading)|done (?:hundreds|thousands|loads|plenty))\\b`,
    `\\b(?:years? of experience|years in the trade|fully licensed)\\b`,
    // What we supply, provide, bring or stock, and who does: "usually it's supplied by the customer", "you'd need to get the key safe yourself".
    // "I will bring the worktop" matches the bring alternative. For the composer that stays a supply claim (answer 140). A handyman bringing a thing to this job is read apart from it in guards.ts `ordinaryJobBring`.
    `\\b(?:we|i|ben)\\s+(?:usually |normally |generally |typically |always |never |only |also |can |can'?t |cannot |do |don'?t |do not |will |won'?t )?(?:supply|supplies|provide|provides|bring|brings|stock|stocks|source|sources|carry|carries|fit our own|use our own)\\b`,
    `\\b(?:supplied|provided|sourced|bought|purchased) by (?:me|us|ben|the customer|you|yourself|yourselves)\\b`,
    // What they get from us is no supply claim: "You'll get a quote link here on WhatsApp" was refused as one (the batch-4 live re-play, golden 187).
    `(?<!\\b(?:do|would|will|could|can|should|did|if) )\\byou(?:['\u2019]d| would| will|['\u2019]ll| need to| have to| may need to| might need to| can) (?:need to |have to )?(?:supply|provide|get(?! (?:the|a|an|your|it|that|this|one) (?:\\w+ )?(?:quote|link|price|text|message|call|ring|reply|confirmation|reminder|receipt|invoice)s?\\b)|buy|source|purchase|order|pick up) (?:the|a|an|your own|it|that|this|one)\\b`,
    `\\b(?:usually|normally|generally|typically|as a rule|as standard|standard practice|our (?:usual|normal|standard))\\b[^.?!\\n]{0,40}\\b(?:supplied|provided|included|covered|extra|charge|charged|customer|we|i)\\b`,
    // What is included, covered or extra: "fitting's covered but the key safe isn't", "that price covers the fitting itself, not the tap".
    `\\b(?:is|isn'?t|is not|are|aren'?t|are not|be|was|were|comes?|come)\\s+(?:all |already |not |also |usually |normally |typically |generally )?(?:included|covered|extra|additional|supplied|provided|part of the (?:quote|price|job|cost)|in the (?:quote|price)|on top)\\b`,
    `\\b(?:price|quote|cost|figure|total|that|this|it|which)\\s+(?:only |also |just )?(?:covers|includes|excludes|doesn'?t (?:cover|include)|does not (?:cover|include)|won'?t (?:cover|include)|will not (?:cover|include))\\b`,
    `\\b(?:not|isn'?t|aren'?t) (?:something )?(?:we|i) (?:do|cover|include|supply|provide|take on|offer|handle|deal with)\\b`,
    // What we do and do not take on: "we don't do roofing", "we only do small jobs".
    `\\b(?:we|i|ben)\\s+(?:don'?t|do not|never|only|also|always|can'?t|cannot)\\s+(?:do|take on|take|offer|fit|install|handle|work on|cover|deal with|go up|remove|dispose)\\b`,
    // How we are paid: "we take cash", "payment on the day", "a deposit up front", "no VAT".
    `\\b(?:we|i|ben)\\s+(?:take|accept|prefer|need|require|ask for|want)\\s+(?:cash|card|bank transfer|a deposit|payment|paying|half)\\b`,
    `\\bpay(?:ment|able|ing)?\\s+(?:on the day|up ?front|in advance|on completion|after(?:wards)?|by (?:card|cash|bank transfer)|in (?:cash|instal(?:l)?ments))\\b`,
    `\\b(?:plus|inc(?:luding|l)?\\.?|no|zero|exempt from|not registered for) vat\\b`,
    `\\b(?:minimum (?:charge|fee|call[- ]?out)|hourly rate|day rate|half[- ]day rate|call[- ]?out (?:fee|charge))\\b`,
    // A superlative or comparative about us: "we are the top rated handyman firm in Nottingham".
    // Broad on purpose; it stands only on a reviewed row cited verbatim.
    `\\b(?:we|i|ben|our|us|handym[ae]n|firm|service|team|company)\\b[^.?!\\n]{0,40}\\b(?:best|top(?:[- ]rated)?(?! of)|highest[- ]rated|(?:five|5)[- ]star|number one|no\\.? ?1|most (?:trusted|reliable|recommended|popular|experienced|affordable)|leading|cheapest|lowest (?:price|prices|rates?)|better than|cheaper than)\\b`,
  ].join('|'),
  'i',
);

/** A line describing the sender as automated or an assistant. No disclosure line (answer 24). */
export const RE_DISCLOSURE =
  /\b(?:automated|automatic(?:ally)? (?:reply|response|message)|auto[- ]?reply|(?:an?|the|our|ben'?s) (?:ai|a\.i\.|bot|chatbot|virtual assistant|digital assistant|assistant)\b|i'?m (?:an? )?(?:ai|bot|chatbot|assistant|virtual)|artificial intelligence|language model|this is an? (?:automated|auto|bot))\b/i;

/**
 * The customer's own words say yes to the same-address line (answer 224). A belt under the Scoping
 * model's reading: "it is the one by the sink" was read as a yes live and bound the carried postcode,
 * so a yes binds only where the turn itself affirms, failing toward not binding.
 */
export const RE_AFFIRMS =
  /\b(?:yes|yeah|yea|yep|yup|yh|aye|correct|that'?s right|same (?:address|place|house|property|home|flat|one as|as (?:before|last time)))\b/i;

/** "Which area of the gate": a part of the job, not a place. */
export const RE_JOB_PART =
  /\b(?:which|what) (?:area|part) of (?:it|that|this|the (?!city|town|county|country)\w+)\b/gi;

export const SUBJECT_WORDS: Record<string, RegExp> = {
  timeframe:
    /\b(?:urgent|urgency|timeframe|time frame|next (?:couple of |two )?weeks|this week|flexible|how soon)\b/i,
  media: /\b(?:photo|photos|picture|pictures|pic|pics|video|videos|snap|snaps|image|images|footage|clip)\b/i,
  // Only an ask about where THEY are: "whereabouts does it catch" and "where is it sticking" are job questions.
  postcode:
    /\b(?:postcode|post code|post-code|address|which (?:area|part of town|town|road|street)|what area|where(?:abouts)? (?:are you|you are|are you based|is the (?:house|property|place)|in (?:the )?(?:city|town|area)|in [A-Z][a-z]+)|whereabouts in\b|your (?:location|area)|where (?:you'?re|you are) (?:based|located))\b/i,
  // Access is asked in two halves, one a turn: parking, then whether someone will be in to let us in.
  // Only words for the access arrangement itself spend a half. A word that could be the subject of the job
  // we are quoting (access, drive, gate, door, lock, key safe, intercom, alarm, path, keys) never belongs
  // here: "how big is the drive?", "easy access to the valve?" and "do you have a key safe already?" are
  // job questions, and "can I park on the drive?" still matches on "park". The someone-in half names only a
  // person being there to let us in, never a place a thing could "be in" or water could "get in".
  access: /\b(?:parking|park)\b/i,
  someone_in:
    /\b(?:(?:someone|anyone|somebody|anybody) (?:be )?(?:in|(?:at )?home|there|about|around)|(?:someone|anyone|somebody|anybody|you)(?:'ll| will|'s going to| is going to|'re going to| are going to| going to)? be (?:in|(?:at )?home|there|about|around)|let (?:us|me) in)\b/i,
  handoff:
    /\b(?:ben|he|she|someone|one of (?:us|the team)|the team)\b[^.?!\n]{0,40}\b(?:will|'ll|can|is going to)\b[^.?!\n]{0,40}\b(?:be in touch|call|ring|phone|come back|get back|pick (?:this|it) up|look at|confirm|price)\b/i,
  job: /\b(?:what(?:'s| is) (?:the|it|that)|which|how (?:big|many|old|long|wide|tall|high)|what (?:kind|type|sort|size|material)|is it|are they|does it|do they|tell me (?:a bit )?more|describe|whereabouts (?:in|on) the)\b/i,
};

/**
 * Asking phrasing: a question mark, or an imperative or request to send or tell. "Is there" and
 * "are there" ask only in question order, opening a clause: "the valves are there and working"
 * states a fact, as a quote's assumptions do.
 */
export const RE_ASKING =
  /\?|\b(?:send|share|pop|drop|attach|ping|forward|could you|can you|would you|if you (?:can|could|get a chance|have)|do you have|have you got|let (?:me|us) know|what(?:'s| is)|where|which|when|how|any chance)\b|(?:^|[,;:]\s*|\b(?:and|but|or|so|also)\s+)(?:is|are) there\b/i;

/**
 * A clause that waves the subject away, so its mention is not an ask of it. One that says what
 * something depends on names the subject without asking it: the lead-time line's "depending on
 * the job and where you are" (answer 140).
 */
export const RE_DISMISSIVE =
  /\b(?:depend(?:s|ing)? on|no worries about|don'?t worry about|do not worry about|no need for|no need to|not to worry about|without (?:a |the |any )?|rather not|no problem (?:at all )?(?:about|with|without)|forget the|skip the|leave the)\b/i;

export function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.?!])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function clausesOf(sentence: string): string[] {
  return sentence
    .split(/[,;:]|\s+-\s+/)
    .map((c) => c.trim())
    .filter(Boolean);
}

/** A clause asking to be sent something more, whatever it names: "could you send one of the whole door". */
const RE_ASKS_TO_BE_SENT = /\b(?:send|share|pop|drop|attach|forward)\b|\b(?:another|one more)\b/i;

/**
 * Whether a sentence asks for a subject: subject word plus an asking phrase, outside a dismissive
 * clause. Thanks for media is no ask of it ("Thanks for sending the video, what size is the gap?"),
 * unless another clause asks to be sent more ("Thanks for the photo, could you send one of the door?").
 */
export function sentenceAsks(sentence: string, subject: string): boolean {
  const words = SUBJECT_WORDS[subject];
  if (!words || !words.test(sentence) || !RE_ASKING.test(sentence)) return false;
  const clauses = clausesOf(sentence);
  const thanks = (c: string) => subject === 'media' && RE_THANKS_MEDIA.test(c);
  return clauses
    .filter((c) => words.test(c))
    .some(
      (c) =>
        !RE_DISMISSIVE.test(c) && (!thanks(c) || clauses.some((o) => o !== c && RE_ASKS_TO_BE_SENT.test(o))),
    );
}

/**
 * The arrangements for the day of the job, which are never asked before booking (V1 step 7):
 * parking, access to the property, who will be in, and keys. Wider than the
 * ledger's `access` and `someone_in` words, and read only on what the desk asks, never on the
 * customer's own words. A word that is the subject of the job stays a job question: "easy access to
 * the valve", "do you have a key safe already", "how many parking bays need re-lining".
 */
const RE_DAY_OF_JOB = new RegExp(
  [
    SUBJECT_WORDS.someone_in!.source,
    // Parking, and room for the van.
    String.raw`\bpark(?:ing)?\b(?!\s+(?:bays?|lots?|lines?|sensors?|areas?))`,
    String.raw`\b(?:space|room|somewhere|anywhere)\s+(?:for|to\s+(?:put|leave|park))\s+(?:the|a|our|his|my|your)\s+(?:van|car|vehicle)\b`,
    // Access to the property itself.
    String.raw`\b(?:access|get\s+in(?:to)?)\s+(?:to\s+|into\s+)?(?:the|your)\s+(?:property|house|home|flat|building|place)\b`,
    String.raw`\b(?:property|house|home|site|building|flat)\s+access\b|\baccess\s+(?:arrangements?|details?)\b`,
    String.raw`\bhow\s+(?:will|would|do|can|could|should)\s+(?:we|i|he|they|the\s+handyman)\s+get\s+in\b`,
    // Who will be in, or at home.
    String.raw`\b(?:are|will|would|is|can|could)\s+(?:you|they|the\s+(?:tenants?|owners?|landlord|occupants?|residents?|homeowners?))\s+(?:be\s+)?(?:(?:at\s+)?home\b|there\b(?=\s*(?:[?.!,;]|$|on\b|during\b|at\b|when\b|for\b|between\b|to\b))|in\b(?=\s*(?:[?.!,;]|$|on\b|during\b|at\b|when\b|for\b|between\b|to\b|that\b|this\b|tomorrow\b|today\b|all\b|most\b|usually\b)))`,
    String.raw`\bwho(?:'s|'ll| is| will| can| could| would)?\s+(?:be\s+)?(?:in|home|at\s+home|there)\b(?=\s*(?:[?.!,;]|$|on\b|during\b|at\b|when\b|for\b|to\b))|\bwho(?:'ll| will| can| could| would)?\s+let\b`,
    String.raw`\blet\s+(?:us|me|him|them|the\s+(?:handyman|team|tradesman|engineer|fitter))\s+in\b`,
    String.raw`\b(?:tenants?|occupants?)\s+(?:availability|access)\b|\battendance\b`,
    // Keys left, collected or handed over.
    String.raw`\b(?:leave|leaving|drop|dropping|pick\s+up|picking\s+up|collect|collecting|get|find|hand\s+over|borrow)\s+(?:off\s+)?(?:(?:a|the|your|some|any)\s+)?(?:spare\s+)?keys?\b(?!\s*safe)`,
    String.raw`\bkeys?\s+(?:collection|handover|access|with\s+(?:a|the|your)\s+neighbou?r)\b`,
  ].join('|'),
  'i',
);

/** Whether the words name a day-of-job arrangement (answer 257), as a question's clause or a short label. */
export function namesDayOfJob(text: string): boolean {
  return RE_DAY_OF_JOB.test(text) || /^\s*(?:access|keys?|availability)\s*$/i.test(text);
}

/** Whether a sentence the desk wrote asks a day-of-job question (answer 257): such words in a clause that is not waving them away. */
export function asksDayOfJob(sentence: string): boolean {
  if (!RE_ASKING.test(sentence)) return false;
  return clausesOf(sentence).some((c) => namesDayOfJob(c) && !RE_DISMISSIVE.test(c));
}

export function textAsks(text: string, subject: string): boolean {
  return sentencesOf(text).some((s) => sentenceAsks(s, subject));
}

/**
 * Whether a composed reply asked the question the brief proposed. A question in words the lexicon
 * does not know still counts, but only a question about the job: an offer of a call ("is it OK if
 * I give you a quick call?") or a question that asks for a different subject ("could you send a
 * photo?") is not the proposed one, so the proposed subject is not spent on it and is asked later.
 */
export function asksProposed(text: string, subject: string): boolean {
  if (textAsks(text, subject)) return true;
  const others = ['media', 'postcode', 'access', 'someone_in', 'timeframe'].filter((o) => o !== subject);
  return sentencesOf(text).some(
    (s) => s.includes('?') && scopingQuestionCount(s) > 0 && !others.some((o) => sentenceAsks(s, o)),
  );
}

/**
 * The same question of prose nobody composed to the desk's shape, read tightly: the subject word
 * and the asking phrase must fall in one clause. "I will be in touch later today, what is the best
 * number for you?" asks for neither access nor anything else. Where a human's phrasing is
 * ambiguous nothing is recorded, so the desk asks again rather than never asking.
 */
export function clauseAsks(text: string, subject: string): boolean {
  const words = SUBJECT_WORDS[subject];
  if (!words) return false;
  return sentencesOf(text).some((s) =>
    clausesOf(s).some((c) => words.test(c) && RE_ASKING.test(c) && !RE_DISMISSIVE.test(c)),
  );
}

/**
 * An acknowledgement of the wait, opening a reply that is late (answer 241): "sorry for the slow
 * reply", "apologies for the delay", "thanks for your patience". A sorry about anything else
 * ("sorry to hear about the leak") is not one. Read over the opening sentence only
 * (`opensWithWaitAck`), because the ruling is that a late reply OPENS by acknowledging the wait.
 */
export const RE_WAIT_ACK =
  /\b(?:sorry|apologies|apologise|apologize)\b[^.?!\n]{0,30}\b(?:wait|waiting|delay|delayed|slow|late|long|getting back|get back)\b|\bthanks? (?:you )?for (?:your patience|waiting|bearing with)\b|\b(?:slow|late|delayed) (?:reply|response|getting back)\b|\bfor the (?:wait|delay)\b/i;

/** Whether a reply opens by acknowledging the wait (`RE_WAIT_ACK`): in its first sentence, or the one after a greeting alone ("Hi Sam!"). */
export function opensWithWaitAck(reply: string): boolean {
  const first = reply.trim().split(/\n\s*\n/)[0] ?? '';
  const [opening = '', next = ''] = first.split(/(?<=[.!?])\s+/);
  return (
    RE_WAIT_ACK.test(opening) ||
    (/^(?:hi|hello|hey|morning|afternoon|evening|good (?:morning|afternoon|evening))\b[^.!?]{0,20}[.!?]$/i.test(
      opening,
    ) &&
      RE_WAIT_ACK.test(next))
  );
}

/** Thanks for media: "thanks for the photo". */
export const RE_THANKS_MEDIA =
  /\b(?:thank(?:s| you)|cheers|ta)\b[^.?!\n]{0,40}\b(?:photo|photos|picture|pictures|pic|pics|video|videos|snap|snaps|image|images|footage|clip)s?\b/i;

/** Gratitude, however said: "thanks", "thank you", "cheers", "ta", "much appreciated". */
export const RE_THANKS =
  /\b(?:thanks?|thank you|thankyou|cheers|ta|much appreciated|appreciate(?:d)? (?:it|that|you))\b/i;

/**
 * What a thanks for each ledger subject names, so a thanks is read for its subject the way an ask
 * is read for it (`SUBJECT_WORDS`): the ledger records thanked per subject and refuses a second
 * thanks for it (Contract 2, "Thanking twice is refused"; the page's `§drift` row 116, "The ledger
 * covers every subject", reversing a check that read media alone). Media keeps `RE_THANKS_MEDIA`'s
 * nouns. The job's words are the details of it, never the job itself: "thanks for getting in touch
 * about the tap" thanks for no subject. Whether someone will be in is named only as a person being
 * there, never a place ("you are in NG9" thanks for nothing).
 */
export const THANKS_WORDS: Record<string, RegExp> = {
  media:
    /\b(?:photo|photos|picture|pictures|pic|pics|video|videos|snap|snaps|image|images|footage|clip|clips)\b/i,
  postcode: /\b(?:postcode|post code|post-code|address|location|whereabouts|where you are)\b/i,
  access: /\b(?:parking|park)\b/i,
  someone_in:
    /\b(?:someone|somebody|anyone|anybody)(?:['\u2019]ll| will|['\u2019]s| is|['\u2019]d| would)? (?:being |be )?(?:in|(?:at )?home|there|about|around)\b|\byou(?:['\u2019]ll| will) be (?:in|(?:at )?home|there|about|around)\b|\blet(?:ting)? (?:us|me) in\b/i,
  job: /\b(?:details|detail|info|information|description|explaining|explanation|clarifying|clarification|measurements|dimensions|sizes)\b/i,
};
/** The subjects a thanks can be read for: the ledger's question subjects, each spent once a thread. */
export const THANKS_SUBJECTS: readonly string[] = Object.keys(THANKS_WORDS);
/** How each thanked subject is named to the composer and in a guard's note: plain words, never the ledger's key. */
export const THANKS_LABELS: Record<string, string> = {
  media: 'the photos or video',
  postcode: 'their postcode or address',
  access: 'the parking',
  someone_in: 'whether someone will be in',
  job: 'the details of the job',
};

/**
 * Whether a sentence thanks for a subject: one clause carries both the gratitude and the subject's
 * words ("Thanks for the postcode, Sam", "cheers for letting me know about the parking"), and that
 * clause neither asks for it nor waves it away. "Thanks for the photos, I have noted the new
 * address" thanks for the photos alone; "thanks, no need for photos" and "Thanks Sam, could you
 * send the full address with the postcode?" thank for none. Read over the desk's own words by the
 * ask-ledger guard, over what went by the desk after a send, and over Ben's own reply, so the
 * ledger's thanked is written for every subject by one reading.
 */
export function sentenceThanks(sentence: string, subject: string): boolean {
  const words = THANKS_WORDS[subject];
  if (!words) return false;
  return clausesOf(sentence).some(
    (c) =>
      RE_THANKS.test(c) && words.test(c) && !RE_ASKING.test(c.replace(words, '')) && !RE_DISMISSIVE.test(c),
  );
}

export function textThanks(text: string, subject: string): boolean {
  return sentencesOf(text).some((s) => sentenceThanks(s, subject));
}

/** An offer of a call, in the ways a handyman business phrases it. */
export const RE_CALL_OFFER = new RegExp(
  [
    `\\bgive you a (?:quick |short |wee )?(?:call|ring|bell|buzz)\\b`,
    `\\b(?:call|ring|phone|bell) you\\b`,
    `\\ba (?:quick |short |wee )?(?:call|phone call|chat on the phone|chat over the phone)\\b`,
    `\\b(?:jump|hop) on a (?:quick )?call\\b`,
    `\\bhappy to (?:call|ring|phone|have a (?:quick )?(?:call|chat))\\b`,
    `\\b(?:can|could|shall|should|may) (?:we|i|ben) (?:call|ring|phone)\\b`,
    `\\b(?:over|on) the phone\\b`,
    `\\bcall (?:would|might) (?:help|be (?:easier|quicker|best))\\b`,
  ].join('|'),
  'i',
);

const RE_CALL_NEGATION =
  /\b(?:won'?t|will not|wont|(?:cannot|can'?t|can not)(?!\s+(?:wait|hurt))|no need (?:to|for)|not going to|rather than|instead of|never(?!\s+hurts?)|(?:don'?t|do not|won'?t|will not) (?:need|have|want) to|not necessary to|no (?:calls?|phone))(?:\s+\S+){0,2}\s*$/i;

/** The customer asking to be called: "call me", "can you ring me back", "give me a bell". */
export const RE_CALL_ASKED =
  /\b(?:call|ring|phone|bell)\s+me\b|\bgive me a (?:quick )?(?:call|ring|bell|buzz)\b/i;

// What turns those words round (round 26): "please don't call me", "can you not ring me", "no need to phone me",
// "never ring me". "Why not call me?" still asks. Only the words since the clause's last "but", "so" or "and" count.
const RE_CALL_REFUSED =
  /\b(?:don['’]?t|do not|(?<!\bwhy )not|never|no need (?:to|for you to)|stop)(?:\s+\S+){0,2}\s*$/i;

/**
 * Whether the quote comes as a link or by a call, asked about: "Will I get a quote link or will someone
 * ring me to talk it through?" asks what happens next, not to be rung (ruling 270; the batch-4 live
 * re-play, golden 187: the lead offered a call and held the turn for Ben with the customer's request).
 */
const RE_LINK_OR_CALL_ASKED =
  /\b(?:link|quote|text|message|on here|whatsapp)\b[^?]*?,?\s+or\s+(?:will|would|does|do|is)\s+(?:someone|somebody|anyone|you|ben|they)\s+(?:going to\s+)?(?:call|ring|phone)\s+me\b[^?]*\?/i;

/** The customer asks to be called, in a clause that does not turn it round ("please don't call me" is not an ask). */
export function asksForCall(text: string): boolean {
  for (const s of sentencesOf(text)) {
    if (RE_LINK_OR_CALL_ASKED.test(s)) continue;
    for (const clause of clausesOf(s)) {
      const m = RE_CALL_ASKED.exec(clause);
      if (!m) continue;
      const before =
        clause
          .slice(0, m.index)
          .split(/\b(?:but|so|and|then|though)\b/i)
          .pop() ?? '';
      if (!RE_CALL_REFUSED.test(before)) return true;
    }
  }
  return false;
}

// A call that already happened or was already tried ("as we discussed on the phone", "great speaking to
// you on the phone earlier", "we tried to call you back") is not an offer of one. A call still to come is always
// an offer, whatever was said before it: "I spoke to Ben and he will call you tomorrow", "as I said, I can give you
// a ring tomorrow", "happy chatting on the phone if easier?". Every call in the clause is read. Otherwise a call that happened may be named anywhere before the call words; the rest lead
// straight into them.
const RE_CALL_PAST_ANYWHERE = /\b(?:spoke|talked|chatted|earlier)\b/i;
const RE_CALL_PAST_BEFORE =
  /\b(?:(?:discussed|mentioned|spoken|speaking|talking|chatting)(?:\s+(?:to|with)\s+(?:you|u|me))?(?:\s+(?:yesterday|before|earlier|already))*|(?:tried|trying)\s+to)\s*$/i;
const RE_CALL_FUTURE_OFFER = /^(?:give|happy|can|could|shall|should|may|jump|hop|call (?:would|might))\b/i;
const RE_CALL_FUTURE_BEFORE =
  /\b(?:will|['’]ll|can|could|shall|may|might|going to|happy to|glad to|want to|like to|able to)(?:\s+\S+){0,2}\s*$/i;
const RE_CALL_FUTURE_AFTER =
  /\b(?:if (?:(?:it|that)(?:['’]?s| is| would be) )?(?:easier|quicker|simpler|you(?:['’]d)? (?:prefer|like|want))|(?:might|would|could) (?:help|be (?:easier|quicker|best)))\b/i;

function callIsPast(offer: string, before: string, after: string): boolean {
  if (
    RE_CALL_FUTURE_OFFER.test(offer) ||
    RE_CALL_FUTURE_BEFORE.test(before) ||
    RE_CALL_FUTURE_AFTER.test(after)
  )
    return false;
  return RE_CALL_PAST_BEFORE.test(before) || RE_CALL_PAST_ANYWHERE.test(before);
}

/** The offer of a call a clause makes, if it makes one: the first call in it that is neither turned down nor past. */
function callOfferIn(clause: string): string | null {
  for (const m of Array.from(clause.matchAll(new RegExp(RE_CALL_OFFER.source, 'gi')))) {
    const before = clause.slice(0, m.index);
    if (!RE_CALL_NEGATION.test(before) && !callIsPast(m[0], before, clause.slice(m.index + m[0].length)))
      return m[0];
  }
  return null;
}

/** Questions about the job: every question except an offer of a call, which is not a scoping question. */
export function scopingQuestionCount(text: string): number {
  return sentencesOf(text).filter((s) => s.includes('?') && clausesOf(s).every((c) => !callOfferIn(c)))
    .length;
}

export function offersCall(text: string): string | null {
  for (const s of sentencesOf(text))
    for (const clause of clausesOf(s)) {
      const offer = callOfferIn(clause);
      if (offer) return offer;
    }
  return null;
}

/** A UK postcode, full or outward only. */
export const RE_POSTCODE_FULL = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i;
export const RE_POSTCODE_OUTWARD = /\b([A-Z]{1,2}\d[A-Z\d]?)\b(?!\s*\d[A-Z]{2})/i;

export interface LocationParse {
  postcode: string | null;
  outward: string | null;
  confidence: 'high' | 'medium' | 'low';
  text: string | null;
}

/**
 * The full postcode in free text, normalised ("ng9 2ab" reads back as "NG9 2AB"), or null. A full
 * postcode is the only thing the desk accepts as the location, so a place word such as "office" and a
 * half postcode such as "NG9" never start a quote (answer 167; the page's `§case study` J and its
 * timeline). `confirm_location` reads it too, as `postcode`.
 */
export function fullPostcodeIn(text: string | null | undefined): string | null {
  const m = text ? RE_POSTCODE_FULL.exec(text) : null;
  return m ? `${m[1]!.toUpperCase()} ${m[2]!.toUpperCase()}` : null;
}

/** Every full postcode in free text, normalised as `fullPostcodeIn` reads the first. */
export function fullPostcodesIn(text: string | null | undefined): string[] {
  return Array.from(
    (text ?? '').matchAll(new RegExp(RE_POSTCODE_FULL.source, 'gi')),
    (m) => `${m[1]!.toUpperCase()} ${m[2]!.toUpperCase()}`,
  );
}

/**
 * A speaker label in a transcript, bare ("Customer:", "Agent:", "Speaker 1:") or bracketed as the batch
 * transcriber writes it ("[Caller]:", "[Agent]:", server/call-batch-transcribe.ts), and the ones that are
 * our side of the call. One transcript format, one reader: the opt-out read, the callback belt, the
 * missed-call "no words" read and the carried-address check all split on it, so none reads our own side
 * as the caller's words.
 */
export const RE_SPEAKER = /\[?\b((?:agent|ben|handyman|va|customer|caller|speaker\s*\d+))\]?:/i;
export const RE_OUR_SPEAKER = /^(?:agent|ben|handyman|va)$/i;

/**
 * The caller's side of a call transcript: the words after each speaker label that is not ours
 * (`RE_OUR_SPEAKER`: Agent, Ben, VA); the whole text where the transcript labels no speaker.
 */
export function callerSide(transcript: string | null | undefined): string {
  const t = (transcript ?? '').trim();
  const parts = t.split(RE_SPEAKER);
  if (parts.length === 1) return t;
  let theirs = '';
  for (let i = 1; i < parts.length; i += 2)
    if (!RE_OUR_SPEAKER.test(parts[i]!)) theirs += ` ${parts[i + 1] ?? ''}`;
  return theirs;
}

/** confirm_location's parse: a full postcode is high, an outward code medium, a named area low. */
export function parseLocation(text: string): LocationParse {
  const full = RE_POSTCODE_FULL.exec(text);
  if (full)
    return {
      postcode: `${full[1]!.toUpperCase()} ${full[2]!.toUpperCase()}`,
      outward: full[1]!.toUpperCase(),
      confidence: 'high',
      text: null,
    };
  const out = RE_POSTCODE_OUTWARD.exec(text);
  if (
    out &&
    /\d/.test(out[1]!) &&
    !/^\d/.test(out[1]!) &&
    out[1]!.length >= 3 &&
    !/\b(?:ft|cm|mm|kg|am|pm)\b/i.test(out[1]!)
  )
    return { postcode: null, outward: out[1]!.toUpperCase(), confidence: 'medium', text: null };
  const area = /\b(?:in|at|near|around)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b/.exec(text);
  if (area) return { postcode: null, outward: null, confidence: 'low', text: area[1]! };
  return { postcode: null, outward: null, confidence: 'low', text: null };
}
