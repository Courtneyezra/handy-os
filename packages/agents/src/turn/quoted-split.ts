/**
 * The replay-only composer path for the quoted stage (HAO-1265, part build-quoted-split). A quoted
 * turn run for replay reads the shared standing text, the quoted skill's stage block and tools, and a
 * case view with the promises pinned; production's prompt is `LEAD_SYSTEM` whole, untouched, and this
 * path runs only when a caller asks for it. Code picks the stage here, from the case's state; the
 * model never does. Putting the split live stays with HAO-952 and its scored run.
 */
import { SKILL_IDS, SKILLS, skillOfState, type StateConfigEntry } from '@handy-os/contracts';
import { LEAD_SYSTEM } from '../skills/handy/standing';
import type { LeadCase } from '../tools/lead/types';
import { renderQuotedCase, stateBlock } from './prompt';

/** What a caller asks of a replay run. Production passes nothing. */
export interface LeadReplay {
  /** A quoted-stage turn composes from the quoted skill's own text. */
  quotedSplit?: true;
}

/** Whether this turn takes the split: the caller asked and the case is at a quoted-skill stage. */
export const quotedSplitApplies = (replay: LeadReplay | undefined, c: Pick<LeadCase, 'state'>): boolean =>
  !!replay?.quotedSplit && skillOfState(c.state) === 'quoted';

/**
 * Standing paragraphs that serve scoping only: the quoted skill mounts neither `update_brief`,
 * `check_area` nor `transition`. Each is named by its opening words and must be found once.
 */
const SCOPING_ONLY = [
  'Scoping. ',
  'Invitations. ',
  'Where we work. ',
  'What we ask, and when. ',
  'The video ask. ',
];

/**
 * The call rule lives inside the scoping paragraph but governs `offer_call`, which the quoted skill
 * mounts, so it is carried over word for word between these two sentences.
 */
const CALL_RULE_FROM = 'A customer who asks for a call is rung;';
const CALL_RULE_TO = 'unless they turned it down and now ask for one.';

/**
 * "Their quote, once it goes" opens with how a case moves to ready, which only scoping does; its
 * rule for a quote already sent is carried over word for word from these markers.
 */
const SENT_RULE_HEAD = 'Their quote, once it goes. ';
const SENT_RULE_FROM = 'Once a quote has been sent to them it is theirs:';
const SENT_RULE_TO = 'read the link with read_quote.';

/**
 * Two sentences of "Answer what they said first" that serve a case not yet quoted: they tell the
 * model to record a supply choice and to say a choice waits for the quote, which a quoted case
 * already has. Each is cut by its first and last words and must be found once.
 */
const ANSWER_HEAD = 'Answer what they said first. ';
const PRE_QUOTE_CUTS: readonly (readonly [from: string, to: string])[] = [
  ['Before their quote, when they ask which of two ways', 'so they can pick one there. '],
  [
    'Who supplies a material that depends on our price',
    'never ask who supplies again unless they raise it. ',
  ],
];

/** The slice of a standing paragraph from one marker through another, or a loud failure when the text has moved. */
function carried(paragraph: string, from: string, to: string): string {
  const start = paragraph.indexOf(from);
  const end = paragraph.indexOf(to);
  if (start < 0 || end < start) throw new Error(`the standing text no longer holds "${from}"`);
  return paragraph.slice(start, end + to.length);
}

function standingForQuoted(): string {
  const paragraphs = LEAD_SYSTEM.split('\n\n');
  const sentHead = (p: string) => p.startsWith(SENT_RULE_HEAD);
  const kept = paragraphs.filter((p) => !SCOPING_ONLY.some((head) => p.startsWith(head)));
  if (paragraphs.length - kept.length !== SCOPING_ONLY.length)
    throw new Error('the standing text no longer has each scoping-only paragraph exactly once');
  const scoping = paragraphs.find((p) => p.startsWith('Scoping. '))!;
  const callRule = `Calls. ${carried(scoping, CALL_RULE_FROM, CALL_RULE_TO)}`;
  // After "What you never do" so the block order stays the standing text's own.
  const at = kept.findIndex((p) => p.startsWith('What you never do. '));
  const ordered = [...kept.slice(0, at + 1), callRule, ...kept.slice(at + 1)];
  return ordered
    .map((p) => (sentHead(p) ? `${SENT_RULE_HEAD}${carried(p, SENT_RULE_FROM, SENT_RULE_TO)}` : p))
    .map((p) =>
      p.startsWith(ANSWER_HEAD)
        ? PRE_QUOTE_CUTS.reduce((q, [from, to]) => q.replace(carried(q, from, to), ''), p)
        : p,
    )
    .join('\n\n');
}

let standing: string | undefined;

/**
 * The shared standing text the quoted turn reads. Built on the first replay turn, never at import:
 * a routine edit to the standing text must not throw inside production's own start-up.
 */
export const quotedStanding = (): string => (standing ??= standingForQuoted());

/**
 * The skills listed for every quoted turn (the captain's pick: keep the list HAO-1113 approved). That
 * list holds ten skills; growth came after it and is left out.
 */
export function skillList(): string {
  return [
    'The desk’s skills. Code picks the one that reads this case from its state; you are reading the quoted skill, so act only through its tools. A skill marked not built yet has no stage and no tool.',
    ...SKILL_IDS.filter((id) => id !== 'growth').map(
      (id) =>
        `- ${id}: ${!SKILLS[id].built ? 'not built yet' : SKILLS[id].stages.join(', ') || 'woken by the clock'}`,
    ),
  ].join('\n');
}

/** A quoted-skill turn's system prompt: standing text, house rules, knowledge, the skill list, then the stage block. */
export function quotedSplitSystem(parts: {
  houseRules: string;
  knowledge: string;
  config: StateConfigEntry;
}): string {
  return `${quotedStanding()}\n\n${parts.houseRules}\n\n${parts.knowledge}\n\n${skillList()}\n\n${stateBlock(parts.config)}`;
}

export { renderQuotedCase };
