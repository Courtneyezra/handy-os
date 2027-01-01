/**
 * The team skill (HAO-1113 piece 6): what the one Handy agent keeps about the people who do the work.
 * Two things, both read from the record and both kept as a status, never as a judgement of a person:
 *
 *   paperwork   each working handyman's insurance, Gas Safe card, tax profile and CIS check, as one
 *               status: clear, expiring, missing or lapsed
 *   quality     a score out of 100 from what customers and the completion check said about his last
 *               jobs, and a fixed line of feedback to him when something new has come in
 *
 * Code decides every step and the words are fixed lines, so the agent asks for a document and reports
 * what customers said; it never decides who works (vetting and matching stay where they are), never
 * withholds pay and never rates a person from words a customer wrote. Pure: the clock that acts on
 * it is the worker's `team.ts` and the readers are `@handy-os/orchestration`'s `team-skill.ts`.
 */
import type { TemplateVariableKind } from './approved-templates';

/** The papers a status is kept for. `gas_safe` is listed only for a handyman who holds a card. */
export const PAPERWORK_ITEMS = ['insurance', 'gas_safe', 'tax_profile', 'cis'] as const;
export type PaperworkItem = (typeof PAPERWORK_ITEMS)[number];

/** Worst last: a status is the worst state among its items. */
export const PAPERWORK_STATES = ['clear', 'expiring', 'missing', 'lapsed'] as const;
export type PaperworkState = (typeof PAPERWORK_STATES)[number];

/** The quality bands a score falls in. */
export const QUALITY_BANDS = ['strong', 'steady', 'watch'] as const;
export type QualityBand = (typeof QUALITY_BANDS)[number];

export const TEAM_TIMING = {
  /** A paper that ends within this many days is `expiring`. */
  expiringWithinDays: 30,
  /** A handyman is asked again for the same paper after this many days. */
  askAgainAfterDays: 14,
  /** What a quality score reads: his jobs completed in this many days. */
  scoreWindowDays: 90,
  /** Fewer completed jobs than this and he has no score yet: a few jobs say nothing about him. */
  minJobsForScore: 3,
  /** Feedback goes at most once in this many days, and only when something new has come in. */
  feedbackEveryDays: 7,
} as const;

/** The papers a handyman can send himself; CIS and the tax profile are Ben's to verify, so they are never asked for. */
export const PAPERWORK_HE_SENDS = ['insurance', 'gas_safe'] as const satisfies readonly PaperworkItem[];

/** The reasons on the decision record, one per action of the skill. */
export const TEAM_REASONS = {
  paperwork_checked: "a handyman's paperwork status changed since it was last kept",
  paperwork_asked: 'a paper he can send has ended or is about to, and he has not been asked lately',
  quality_scored: 'a working handyman has enough completed jobs and his score is a week or more old',
  feedback_given:
    'customers or the completion check said something new about his jobs since his last feedback',
  paper_read: 'he sent a photo back after he was asked for a paper, and it was read once',
  insurance_taken:
    'a photo he sent back read as an insurance certificate in his name ending later than the one on file',
} as const;
export type TeamReason = keyof typeof TEAM_REASONS;

/** What a paperwork status is read from: dates and yes-or-no, never the documents themselves. */
export interface PaperworkFacts {
  /** The last UK day his insurance covers, 'YYYY-MM-DD', or null when none is on file. */
  insuredUntil: string | null;
  /** His current Gas Safe card, when he has one: the last day its registration covers and whether Ben's check still stands. */
  gasCard: { registrationEndsOn: string; checked: boolean } | null;
  taxProfile: boolean;
  cis: boolean;
}

export interface PaperworkReading {
  status: PaperworkState;
  items: { item: PaperworkItem; state: PaperworkState; endsOn?: string }[];
}

const DAY_MS = 24 * 60 * 60_000;

/** `day` plus `days`, both 'YYYY-MM-DD', in UTC: calendar days, so no clock change moves it. */
function plusDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

function endingState(endsOn: string, today: string): PaperworkState {
  if (endsOn < today) return 'lapsed';
  return endsOn <= plusDays(today, TEAM_TIMING.expiringWithinDays) ? 'expiring' : 'clear';
}

export function paperworkOf(facts: PaperworkFacts, today: string): PaperworkReading {
  const items: PaperworkReading['items'] = [
    facts.insuredUntil
      ? { item: 'insurance', state: endingState(facts.insuredUntil, today), endsOn: facts.insuredUntil }
      : { item: 'insurance', state: 'missing' },
  ];
  if (facts.gasCard)
    items.push({
      item: 'gas_safe',
      state: facts.gasCard.checked ? endingState(facts.gasCard.registrationEndsOn, today) : 'lapsed',
      endsOn: facts.gasCard.registrationEndsOn,
    });
  items.push({ item: 'tax_profile', state: facts.taxProfile ? 'clear' : 'missing' });
  items.push({ item: 'cis', state: facts.cis ? 'clear' : 'missing' });
  const worst = Math.max(...items.map((one) => PAPERWORK_STATES.indexOf(one.state)));
  return { status: PAPERWORK_STATES[worst]!, items };
}

/** The papers he can send that are not clear, in the register's order: what he is asked for. */
export function paperworkToAsk(reading: PaperworkReading): PaperworkItem[] {
  return reading.items
    .filter((one) => (PAPERWORK_HE_SENDS as readonly string[]).includes(one.item) && one.state !== 'clear')
    .map((one) => one.item);
}

/** What a paper is called wherever a person reads a status: Oversee and the 8am brief. */
export const PAPERWORK_ITEM_WORDS: Record<PaperworkItem, string> = {
  insurance: 'insurance',
  gas_safe: 'Gas Safe card',
  tax_profile: 'tax profile',
  cis: 'CIS check',
};

/** What the last kept status and the last ask say, so the next step is read from the record. */
export interface PaperworkHistory {
  keptStatus: PaperworkState | null;
  askedAt: Date | null;
  /** The items the last ask named. */
  askedFor: readonly PaperworkItem[];
}

export type PaperworkStep = { step: 'keep_status' } | { step: 'ask'; items: PaperworkItem[] };

/**
 * What the skill does next for one handyman, or null while it waits. A changed status is kept first;
 * he is asked for a paper he can send when one is not clear and either he has not been asked or the
 * last ask was too long ago, or the ask would name a paper the last one did not.
 */
export function nextPaperworkStep(
  reading: PaperworkReading,
  history: PaperworkHistory,
  now: Date,
): PaperworkStep | null {
  if (history.keptStatus !== reading.status) return { step: 'keep_status' };
  const items = paperworkToAsk(reading);
  if (!items.length) return null;
  const quiet = history.askedAt
    ? (now.getTime() - history.askedAt.getTime()) / DAY_MS >= TEAM_TIMING.askAgainAfterDays
    : true;
  const newPaper = items.some((item) => !history.askedFor.includes(item));
  return quiet || newPaper ? { step: 'ask', items } : null;
}

const PAPER_WORDS: Record<(typeof PAPERWORK_HE_SENDS)[number], string> = {
  insurance: 'insurance certificate',
  gas_safe: 'Gas Safe card',
};

/**
 * The two lines as WhatsApp utility templates (`PROPOSED_TEMPLATES`), for a handyman whose 24-hour
 * window has shut; inside it the same words go as free text, rendered from the same body. Meta
 * approves the words exactly, so each body reads true for one paper or two, for a paper that is
 * missing as well as one that is ending, and for every count; a change to the words takes a new name.
 */
export const TEAM_PAPERWORK_ASK_TEMPLATE = 'team_paperwork_ask_v1';
export const TEAM_FEEDBACK_TEMPLATE = 'team_feedback_v1';

export const TEAM_TEMPLATE_COPY: Readonly<
  Record<
    string,
    {
      body: string;
      category: 'utility';
      variables: Readonly<Record<string, TemplateVariableKind>>;
    }
  >
> = {
  [TEAM_PAPERWORK_ASK_TEMPLATE]: {
    body: "Hi {{1}}, it's Handy Services. We need an up-to-date copy of your {{2}} for your file. Please reply here with a photo and Ben will check what you send.",
    category: 'utility',
    variables: { '1': 'name', '2': 'papers' },
  },
  [TEAM_FEEDBACK_TEMPLATE]: {
    body: `Hi {{1}}, it's Handy Services with your feedback from the last ${TEAM_TIMING.scoreWindowDays} days. You completed {{2}} jobs: {{3}}. Reply here if you want to talk any of it through.`,
    category: 'utility',
    variables: { '1': 'name', '2': 'count', '3': 'feedback' },
  },
};

const rendered = (template: string, variables: Readonly<Record<string, string>>) =>
  TEAM_TEMPLATE_COPY[template]!.body.replace(/\{\{(\d+)\}\}/g, (_, slot: string) => variables[slot]!);

/** The ask's numbered variables: his first name and the papers, in the register's order. */
export function paperworkAskVariables(
  firstName: string | null,
  items: readonly PaperworkItem[],
): Record<string, string> {
  const wanted = items
    .filter((item): item is (typeof PAPERWORK_HE_SENDS)[number] => item in PAPER_WORDS)
    .map((item) => PAPER_WORDS[item]);
  const list = wanted.length > 1 ? `${wanted.slice(0, -1).join(', ')} and ${wanted.at(-1)}` : wanted[0]!;
  return { '1': firstName ?? 'there', '2': list };
}

/** The fixed line asking for a paper. It names what is needed and promises nothing about work. */
export function paperworkAskWords(firstName: string | null, items: readonly PaperworkItem[]): string {
  return rendered(TEAM_PAPERWORK_ASK_TEMPLATE, paperworkAskVariables(firstName, items));
}

/** What a quality score is read from: counted from the record in the score window, never a customer's words. */
export interface QualityFacts {
  /** Jobs he completed in the window. */
  jobs: number;
  /** Of those, the customer's own sign-off said not happy. */
  notHappy: number;
  /** Of those, the customer signed off happy. */
  happy: number;
  /** Complaints about his work passed to him in the window. */
  complaints: number;
  /** Completion checks that failed in the window. */
  failedChecks: number;
}

export interface QualityReading {
  /** 0 to 100, or null until he has `minJobsForScore` completed jobs. */
  score: number | null;
  band: QualityBand | null;
}

/**
 * Each job counts against him by what went wrong with it: a customer not happy in full, a complaint
 * three quarters, a failed completion check a quarter. The score is what is left of his jobs.
 */
export function qualityOf(facts: QualityFacts): QualityReading {
  if (facts.jobs < TEAM_TIMING.minJobsForScore) return { score: null, band: null };
  const lost = facts.notHappy + facts.complaints * 0.75 + facts.failedChecks * 0.25;
  const score = Math.round(100 * Math.max(0, 1 - lost / facts.jobs));
  return { score, band: score >= 90 ? 'strong' : score >= 70 ? 'steady' : 'watch' };
}

/** What the last feedback and score say, so the next step is read from the record. */
export interface QualityHistory {
  scoredAt: Date | null;
  scoredWith: number | null;
  feedbackAt: Date | null;
  /** Customer sign-offs and complaints that came in after the last feedback. */
  newSinceFeedback: number;
}

export type QualityStep = { step: 'score' } | { step: 'give_feedback' };

export function nextQualityStep(
  reading: QualityReading,
  history: QualityHistory,
  now: Date,
): QualityStep | null {
  if (reading.score === null) return null;
  const weekOld = (at: Date | null) =>
    !at || (now.getTime() - at.getTime()) / DAY_MS >= TEAM_TIMING.feedbackEveryDays;
  if (weekOld(history.scoredAt) || history.scoredWith !== reading.score) return { step: 'score' };
  if (history.newSinceFeedback > 0 && weekOld(history.feedbackAt)) return { step: 'give_feedback' };
  return null;
}

/**
 * Whether a kept score still stands. The skill keeps every score it can give again at least every
 * `feedbackEveryDays` on its hourly clock (`nextQualityStep`), so a score older than that and a day is
 * one it no longer keeps: he has fewer than `minJobsForScore` jobs in the window, or scoring stands at
 * never. It is then the last score he had, not his score now.
 */
export function scoreStands(scoredAt: Date, now: Date): boolean {
  return now.getTime() - scoredAt.getTime() <= (TEAM_TIMING.feedbackEveryDays + 1) * DAY_MS;
}

/** The feedback's numbered variables: his first name, his jobs, and what customers said of them. */
export function feedbackVariables(firstName: string | null, facts: QualityFacts): Record<string, string> {
  const said = `${facts.happy} customer${facts.happy === 1 ? '' : 's'} signed off happy${
    facts.notHappy ? `, ${facts.notHappy} not happy` : ''
  }${facts.complaints ? `, and ${facts.complaints} complaint${facts.complaints === 1 ? '' : 's'} came in` : ''}`;
  return { '1': firstName ?? 'there', '2': String(facts.jobs), '3': said };
}

/**
 * The fixed line of feedback: the counts from his last jobs, in the business's voice. It names no
 * customer and no wording, and says nothing about pay or future work.
 */
export function feedbackWords(firstName: string | null, facts: QualityFacts): string {
  return rendered(TEAM_FEEDBACK_TEMPLATE, feedbackVariables(firstName, facts));
}
