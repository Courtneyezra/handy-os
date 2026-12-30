/**
 * The scripted desk behind `--fake`: what an ideal lead agent would do on a turn, worked out from
 * the case it is shown and the turn's own expectations, with no model. It reads the jobs the
 * customer named from their words (`jobsIn`), records a brief the scoping gate passes for them
 * (`briefFor`), and plans the turn's tools (`planTurn`): the brief, with the name the customer typed
 * in answer to our name ask (`nameGiven`), the move to ready when a quote is expected, the call offer
 * the sample makes, a hand-over to Ben when one is expected, and the sample reply. Everything here is
 * derived from the words and the expectations, never from a scenario's or a persona's id, so the
 * golden conversations and the sweep play it the same way.
 */
import { GATE_TAXONOMY, readsAsRealFirstName, type JobCategory } from '@handy-os/contracts';
import { asksForName, briefInputSchema, photoAskSpent } from '@handy-os/agents';
import { isQuestion, sentencesOf } from '@handy-os/desk';
import { jobFieldKey, listedJobs, requiredFields } from '@handy-os/domain';

// ---------------------------------------------------------------- the jobs in the customer's words

/** One kind of job a customer names, and the job sheet phrase it is recorded as. */
interface JobRule {
  re: RegExp;
  /** The job_type phrase: a trade verb and the item, with no "and" or comma in it; empty for none. */
  phrase: (text: string) => string;
  /** Not a job of its own beside the jobs already found: a door's details once a door job is named. */
  besides?: (found: readonly string[]) => boolean;
}

const pick = (pairs: [RegExp, string][], fallback: string) => (text: string) =>
  pairs.find(([re]) => re.test(text))?.[1] ?? fallback;

/** Work that is never ours (gas, a whole roof): named, then left off the job list. */
export const RE_EXCLUDED_WORK =
  /\b(?:gas\b[^.?!]{0,30}\b(?:hob|boiler|cooker|fire|pipe|meter|work)|boiler|re-?tile\w*\s+(?:my |the )?(?:whole )?roof)\b/i;

/** The words less any sentence about work Handy already did ("you replaced my kitchen tap a while back"). */
export const withoutEarlierWork = (text: string) => text.replace(RE_OUR_EARLIER_WORK, ' ');

/** A sentence about work Handy already did. */
const RE_OUR_EARLIER_WORK =
  /[^.?!\n]*\b(?:you|handy|your (?:man|handyman))\s+(?:replaced|fitted|did|fixed|put up|sorted|repaired)\b[^.?!\n]*[.?!]?/gi;

const JOB_RULES: JobRule[] = [
  { re: /\b(?:tv|telly|television)\b/i, phrase: () => 'mount tv' },
  { re: /\b(?:door ?bell|ring doorbell)\b/i, phrase: () => 'fit video doorbell' },
  {
    re: /\bcurtain\b|\bpoles?\b|\bblinds?\b/i,
    phrase: pick([[/\bcurtain|\bpoles?\b/i, 'fit curtain pole']], 'fit blind'),
  },
  {
    re: /\bshel(?:f|ves)\b/i,
    phrase: pick([[/floating/i, 'fit floating shelves']], 'fit shelves'),
  },
  { re: /\bextractor\b|\bfan\b/i, phrase: () => 'replace extractor fan' },
  { re: /\btoilet seat\b/i, phrase: () => 'replace toilet seat' },
  {
    re: /\btoilet\b[^.?!]{0,60}\b(?:runn|flush|spins?|cistern)|\b(?:flush|cistern)\b/i,
    phrase: () => 'repair toilet flush',
  },
  {
    re: /\btaps?\b|\bmixer\b/i,
    phrase: pick(
      [
        [/\boutside tap\b/i, 'fit outside tap'],
        [/\b(?:drip|leak)\w*[^.?!]{0,30}\btap|\btap\b[^.?!]{0,30}\b(?:drip|leak)/i, 'repair dripping tap'],
        [/\bbasin\b/i, 'replace basin taps'],
      ],
      'replace kitchen tap',
    ),
  },
  {
    re: /\b(?:sink|basin)\b[^.?!]{0,60}\b(?:drain\w*|(?:un)?block\w*)|\b(?:(?:un)?block\w*|slow\w* drain\w*)[^.?!]{0,60}\b(?:sink|basin)\b/i,
    phrase: () => 'unblock sink',
  },
  { re: /\bmirror\b/i, phrase: () => 'hang mirror' },
  { re: /\bpictures?\b/i, phrase: () => 'hang picture' },
  { re: /\btiles?\b/i, phrase: () => 'replace cracked tile' },
  {
    re: /\bfenc(?:e|es|ing)\b/i,
    phrase: pick(
      [[/\bpaint\w*[^.?!]{0,30}\bfenc|\bfenc\w*[^.?!]{0,30}\bpaint/i, 'paint fence']],
      'replace fence panel',
    ),
  },
  {
    // A gate named for what is wrong with it; "the side gate's unlocked" is access, not a job.
    re: /\bgate\b/i,
    phrase: pick(
      [
        [/\blatch\b/i, 'repair gate latch'],
        [
          /\b(?:hing\w*|sag\w*|hang\w*|drop\w*|broke\w*|fix\w*|repair\w*|rehang\w*|stuck|catch\w*|off)\b/i,
          'rehang sagging gate',
        ],
      ],
      '',
    ),
  },
  {
    re: /\b(?:cupboard|kitchen) doors?\b|\bdoors?\b[^.?!]{0,40}\b(?:dropped|hinge)/i,
    phrase: pick([[/\bcupboard|\bkitchen doors?\b/i, 'adjust kitchen cupboard doors']], 'ease sticking door'),
  },
  {
    re: /\b(?:lock|barrel|cylinder)\b(?!ed)/i,
    phrase: pick(
      [
        [/\b(?:front door|euro|barrel|cylinder|upvc)\b/i, 'replace front door lock'],
        [
          /\block\b[^.?!]{0,30}\bfit|\bfit\w*[^.?!]{0,20}\block\b|\bthumb-?turn\b/i,
          'fit lock on bathroom door',
        ],
      ],
      '',
    ),
  },
  { re: /\bcat flap\b/i, phrase: () => 'fit cat flap' },
  // A handle named on a door; a toilet's handle, or "the handle side" of a hinge, is no job of its own.
  { re: /\bhandles?\b[^.?!]{0,30}\bdoor\b|\bdoor handles?\b/i, phrase: () => 'fit door handle' },
  {
    re: /\bdoors?\b/i,
    besides: (found) => found.some((f) => /\bdoor/.test(f) && !/\block\b/.test(f)),
    phrase: pick(
      [
        [
          /\bplan(?:e|ing)\b|\bstick|\bcatch|\bdrag|\bwon'?t (?:shut|close|latch)|\bdropped\b/i,
          'ease sticking door',
        ],
        [/\bhang|\bhung\b|\bfit|\bnew doors?\b|\bdoors? to\b/i, 'hang internal doors'],
      ],
      '',
    ),
  },
  { re: /\bworktop\b/i, phrase: () => 'replace kitchen worktop' },
  { re: /\bbanister\b/i, phrase: () => 'fix loose banister' },
  {
    re: /\bbox(?:ing)? in\b[^.?!]{0,20}\bpipes?\b|\bpipes?\b[^.?!]{0,20}\bbox/i,
    phrase: () => 'box in pipes',
  },
  { re: /\bshed\b/i, phrase: () => 'refelt shed roof' },
  {
    re: /\bwardrobe\b|\bflat[- ]?pack\b|\bchest of drawers\b|\bbed frame\b|\bpax\b/i,
    phrase: pick([[/\bwardrobe\b|\bpax\b/i, 'assemble flat-pack wardrobe']], 'assemble flat-pack furniture'),
  },
  {
    re: /\bgutters?\b/i,
    phrase: pick([[/\bcrack|\bsection|\blength\b/i, 'replace gutter section']], 'clear gutters'),
  },
  { re: /\b(?:re-?seal\w*|silicone|sealant|mastic)\b/i, phrase: () => 'reseal bath' },
  { re: /\bradiator\b/i, phrase: () => 'repair leaking radiator valve' },
  {
    re: /\b(?:ceiling light|pendant|light fitting)\b/i,
    phrase: () => 'swap ceiling light',
  },
  { re: /\bsocket\b[^.?!]{0,40}\b(?:plate|crack|front)\b/i, phrase: () => 'replace socket faceplate' },
  {
    re: /\b(?:skirting|woodwork|gloss\w*)\b/i,
    phrase: () => 'paint skirting boards',
  },
  {
    re: /\b(?:paint|repaint|decorat\w*|freshen)\b[^.?!]{0,40}\b(?:room|bedroom|walls?|lounge|hall)\b|\broom to paint\b/i,
    phrase: () => 'paint room',
  },
  { re: /\bdeck(?:s|ing)?\b/i, phrase: () => 'replace decking boards' },
  { re: /\bplaster\b|\bhole in (?:the |my )?wall\b/i, phrase: () => 'patch plaster' },
  { re: /\bwallpaper\w*\b/i, phrase: () => 'hang wallpaper' },
];

/**
 * The jobs the customer's words name, in the order they first named them, each once. Work we never
 * take on (gas, a whole roof) is left off; a burst of the same job's details adds nothing.
 */
export function jobsIn(text: string): string[] {
  const found: { at: number; phrase: string }[] = [];
  // Excluded work is read out first, so "gas hob" never reads as a hob job.
  // So is work we did before ("you replaced my kitchen tap a while back"): it is no new job.
  const words = text
    .replace(new RegExp(RE_EXCLUDED_WORK.source, 'gi'), ' ')
    .replace(RE_OUR_EARLIER_WORK, ' ');
  for (const rule of JOB_RULES) {
    const m = rule.re.exec(words);
    if (!m) continue;
    // The phrase is read from the sentence that names the job.
    const sentence = sentenceAround(words, m.index);
    const phrase = rule.phrase(sentence) || '';
    if (!phrase || found.some((f) => f.phrase === phrase)) continue;
    if (rule.besides?.(found.map((f) => f.phrase))) continue;
    found.push({ at: m.index, phrase });
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.phrase);
}

function sentenceAround(text: string, at: number): string {
  const start = Math.max(0, ...['.', '?', '!', '\n'].map((c) => text.lastIndexOf(c, at - 1) + 1));
  const ends = ['.', '?', '!', '\n'].map((c) => text.indexOf(c, at)).filter((i) => i >= 0);
  return text.slice(start, ends.length ? Math.min(...ends) + 1 : text.length);
}

// ---------------------------------------------------------------- the brief that passes the gate

type Category = (typeof GATE_TAXONOMY.categories)[number];

/** The category a single job is, as the gate reads its kind of work; null for none. */
function kindOf(job: string): Category | null {
  return (
    GATE_TAXONOMY.categories.find(
      (c) => c.id === 'painting' && c.jobMatch && new RegExp(c.jobMatch, 'i').exec(job)?.index === 0,
    ) ??
    GATE_TAXONOMY.categories.find(
      (c) => !c.scopeEachJob && c.jobMatch && new RegExp(c.jobMatch, 'i').test(job),
    ) ??
    null
  );
}

const ODD_JOBS = GATE_TAXONOMY.categories.find((c) => c.scopeEachJob)!;

/** The brief's category and job_type for the jobs: one job its own kind, several (or none) odd_jobs. */
export function categoryFor(jobs: string[]): { category: string; jobType: string } {
  const kind = jobs.length === 1 ? kindOf(jobs[0]!) : null;
  return { category: (kind ?? ODD_JOBS).id, jobType: jobs.join('; ') };
}

/** The job category a quote line of this job is, from the taxonomy's kind of work. */
export function lineCategoryOf(job: string): JobCategory {
  return (kindOf(job) ?? ODD_JOBS).jobCategory;
}

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
const numberIn = (text: string, re: RegExp): number | null => {
  const m = re.exec(text);
  if (!m) return null;
  const raw = m[1]!.toLowerCase();
  return NUMBER_WORDS[raw] ?? (Number.isFinite(Number(raw)) ? Number(raw) : null);
};
const COUNT = '(\\d+|one|two|three|four|five|six)';

/** A value for a field the gate needs, read from the customer's words where they say it. */
function valueFor(
  key: string,
  values: readonly string[] | undefined,
  text: string,
  job: string,
  explicitOnly: boolean,
) {
  const t = text.toLowerCase();
  if (values?.length) {
    const said = values.find((v) => {
      if (v === 'sticking') return /\bstick|\bcatch|\bdrag|\bplan/.test(t);
      if (v === 'plasterboard') return /\b(?:plasterboard|hollow)\b/.test(t);
      if (v === 'solid wall') return /\bbrick|\bsolid\b/.test(t);
      return new RegExp(`\\b${v.replace(/[^a-z ]/g, '')}`).test(t);
    });
    return said ?? (explicitOnly ? null : values[0]!);
  }
  if (
    explicitOnly &&
    (key !== 'door_type' || !/\b(?:internal|external|wood\w*|pine|upvc|chipboard)\b/.test(t))
  )
    return null;
  switch (key) {
    case 'tv_size_in':
      return numberIn(t, /(\d{2})\s*(?:inch|in\b|")/) ?? 50;
    case 'panel_height_ft':
      return numberIn(t, /(\d)\s*(?:ft|foot|feet)\b/) ?? 6;
    case 'shelf_count':
      return numberIn(t, new RegExp(`${COUNT}\\s+(?:\\w+\\s+)?shel`)) ?? 1;
    case 'panel_count':
      return numberIn(t, new RegExp(`${COUNT}\\s+(?:\\w+\\s+)?(?:fence )?panels?`)) ?? 1;
    case 'door_count':
      return numberIn(t, new RegExp(`${COUNT}\\s+(?:\\w+\\s+)?doors?`)) ?? 1;
    case 'pole_count':
      return numberIn(t, new RegExp(`${COUNT}x?\\s+(?:\\w+\\s+)?(?:curtain )?poles?`)) ?? 1;
    case 'board_count':
      return numberIn(t, new RegExp(`${COUNT}\\s+(?:\\w+\\s+)?boards?`)) ?? 4;
    case 'item_count':
      return 1;
    case 'customer_supplies_shelves':
    case 'customer_supplies_panels':
    case 'customer_supplies_boards':
    case 'customer_supplies_paint':
    case 'customer_supplies_poles':
    case 'customer_supplies_doors':
    case 'bracket_supplied':
      return !/\b(?:supply|get one|can you get|haven'?t got|not got|have not bought|want (?:them|it) supplied)\b/.test(
        t,
      );
    case 'cable_concealment':
      return /\b(?:hid|conceal|trunking)/.test(t);
    case 'repaint':
      return false;
    case 'door_type':
      return /\bupvc\b/.test(t)
        ? 'upvc'
        : /\bexternal|\bback door|\bfront door/.test(t)
          ? 'external wooden'
          : 'internal wooden';
    case 'post_condition':
      return 'sound';
    case 'joist_condition':
      return 'sound';
    case 'scope':
      return 'around the bath';
    case 'existing_sealant_removal':
      return 'old sealant to come off';
    case 'hole_size':
      return 'small';
    case 'paint_surfaces':
      return /\bceiling\b/.test(t) ? 'walls and ceiling' : 'walls';
    case 'room_size':
      return 'one room';
    case 'item_type':
      return job.replace(/^assemble\s+/, '');
    case 'customer_supplies_materials':
      return /\b(?:supply|can you get|haven'?t got|not got)\b/.test(t) ? 'no' : 'yes';
    case 'job_details':
      return job;
    default:
      return 'yes';
  }
}

/** The kind a field's value must be, as update_brief's own schema for the category takes it. */
function fitted(categoryId: string, key: string, value: unknown): unknown {
  const shape = (
    briefInputSchema(categoryId).shape.fields as unknown as {
      shape: Record<string, { safeParse: (v: unknown) => { success: boolean } }>;
    }
  ).shape;
  const field = shape[key];
  const fact = (v: unknown) => ({ value: v, confidence: 0.95, evidence_message: 1 });
  if (!field || field.safeParse(fact(value)).success) return value;
  for (const candidate of [true, 1, String(value)])
    if (field.safeParse(fact(candidate)).success) return candidate;
  return value;
}

export interface BriefFact {
  key: string;
  job?: number;
  value: string | number | boolean;
  confidence: number;
  evidence_message: number;
}

/**
 * The update_brief arguments for the jobs: the category, job_type and every field the gate needs for
 * each job, from the customer's words where they say it, at an explicit answer's confidence, cited to
 * the customer's latest message; and the postcode when they gave a full one. With `unsaidLeft`,
 * unanswered photo fields are left out: once the photo ask is spent the gate takes them from the
 * description. Otherwise an unanswered photo field is recorded as not_known, never a guessed value.
 * With `saidOnly`, while scoping goes on, every field is recorded only as the customer said it: no
 * assumed answer fills the brief before the turn that ends the scoping, so code cannot move the case
 * to ready (and, under customer picks, send Handy's price) on an answer nobody gave.
 */
export function briefFor(
  jobs: string[],
  text: string,
  evidence: number,
  postcode: string | null,
  unsaidLeft = false,
  saidOnly = false,
): { category: string; fields: BriefFact[] } {
  const { category, jobType } = categoryFor(jobs);
  const fact = (key: string, value: unknown, job?: number): BriefFact => ({
    key,
    ...(job ? { job } : {}),
    value: value as string | number | boolean,
    confidence: 0.95,
    evidence_message: evidence,
  });
  const fields: BriefFact[] = [fact('job_type', jobType)];
  if (postcode) fields.push(fact('postcode', postcode));
  const brief = { category, fields: { job_type: { value: jobType, confidence: 0.95 } } };
  const listed = listedJobs(GATE_TAXONOMY, category, jobType);
  for (const rule of requiredFields(GATE_TAXONOMY, brief)) {
    if (rule.key === 'job_type') continue;
    const owner = listed.find((j) => rule.key.endsWith(jobFieldKey('', j.job, j.occurrence)));
    const base = owner
      ? rule.key.slice(0, rule.key.length - jobFieldKey('', owner.job, owner.occurrence).length)
      : rule.key;
    const value =
      valueFor(base, rule.values, text, owner?.job ?? jobs[0] ?? '', saidOnly || rule.evidence === 'photo') ??
      (unsaidLeft || saidOnly ? null : 'not_known');
    if (value === null) continue;
    if (owner) {
      const kind = owner.category?.id ?? category;
      fields.push(fact(base, fitted(kind, base, value), owner.position));
    } else fields.push(fact(rule.key, fitted(category, rule.key, value)));
  }
  return { category, fields };
}

const RE_POSTCODE_ANYWHERE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i;

/** The first full UK postcode in the words, upper case, or null. */
export function postcodeIn(text: string): string | null {
  const m = RE_POSTCODE_ANYWHERE.exec(text);
  return m ? `${m[1]!.toUpperCase()} ${m[2]!.toUpperCase()}` : null;
}

// ---------------------------------------------------------------- the case as the lead is shown it

export interface ThreadMessage {
  n: number;
  from: Parameters<typeof photoAskSpent>[0][number]['from'];
  text: string;
  media: string;
}

export interface CaseView {
  state: string;
  thread: ThreadMessage[];
  category: string | null;
  briefKeys: string[];
  hasPostcode: boolean;
  quote: 'none' | string;
  workingHours: boolean;
  windowOpen: boolean;
  callOffered: boolean;
  openQuestions: string[];
  requests: { id: string; intent?: string }[];
  /** The case says nobody has given the customer's name yet (HAO-651). */
  nameMissing: boolean;
  /** The day of the latest message as the case states it (`today: ... (2026-12-04)`), or null. */
  today: string | null;
}

/** Read the case's opening message and the state block, as the lead agent is handed them. */
export function readCase(opening: string, system: string): CaseView {
  const thread: ThreadMessage[] = [];
  for (const m of opening.matchAll(
    /^(\d+)\. (customer|agent|ben|handyman|call)(?: \(voice note, transcribed\))?: ("(?:[^"\\]|\\.)*")(.*)$/gm,
  )) {
    let text: string;
    try {
      text = JSON.parse(m[3]!) as string;
    } catch {
      text = m[3]!;
    }
    thread.push({ n: Number(m[1]), from: m[2]! as ThreadMessage['from'], text, media: m[4] ?? '' });
  }
  const briefBlock = /Brief so far \(category ([^)]+)\):\n([\s\S]*?)\n\nBrief notes so far/.exec(opening);
  const briefKeys = [...(briefBlock?.[2] ?? '').matchAll(/^- ([a-z0-9_]+)/gm)].map((x) => x[1]!);
  const questionsLine = /^questions the customer has not answered yet: (.*)$/m.exec(opening)?.[1] ?? '';
  const letGo = /^questions after a reminder[^:]*: (.*)$/m.exec(opening)?.[1] ?? '';
  let requests: CaseView['requests'];
  try {
    requests = JSON.parse(
      /^Individual requests to serve[^:]*: (.*)$/m.exec(opening)?.[1] ?? '[]',
    ) as CaseView['requests'];
  } catch {
    requests = [];
  }
  const call = /^call: (.*)$/m.exec(opening)?.[1] ?? '';
  return {
    state: /^State: ([a-z_]+)/m.exec(system)?.[1] ?? 'chat_scoping',
    thread,
    category: briefBlock?.[1] && briefBlock[1] !== 'not set' ? briefBlock[1] : null,
    briefKeys,
    hasPostcode: /^- postcode: /m.test(briefBlock?.[2] ?? ''),
    quote: /^quote: (none|\w+)/m.exec(opening)?.[1] ?? 'none',
    workingHours: /^working hours now: yes/m.test(opening),
    windowOpen: /^window: open/m.test(opening),
    callOffered: /already offered|offered and declined/.test(call),
    openQuestions: [
      ...new Set([...`${questionsLine} ${letGo}`.matchAll(/\b(q\d+\.\d+[b-z]?)\b/g)].map((x) => x[1]!)),
    ],
    requests,
    nameMissing: /^name: not given yet\b/m.test(opening),
    today: /^today: .*\((\d{4}-\d{2}-\d{2})\)/m.exec(opening)?.[1] ?? null,
  };
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/**
 * The days a tenant says they are in ("I'm in Tuesday morning"), as the brief note the desk keeps them
 * in (`2026-12-08 am`): the next such weekday after today, with the part of the day they named.
 * Null where no weekday is named.
 */
export function tenantDaysIn(words: string, today: string | null): string | null {
  if (!today) return null;
  const from = Date.parse(`${today}T12:00:00Z`);
  const days = [
    ...words
      .toLowerCase()
      .matchAll(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b(\s+(morning|afternoon))?/g),
  ].map((m) => {
    const ahead = ((WEEKDAYS.indexOf(m[1]!) - new Date(from).getUTCDay() + 6) % 7) + 1;
    const day = new Date(from + ahead * 86_400_000).toISOString().slice(0, 10);
    return m[3] ? `${day} ${m[3] === 'morning' ? 'am' : 'pm'}` : day;
  });
  return days.length ? days.join('; ') : null;
}

/** The customer naming themselves: "it's Karen Doyle", "I'm Sam", "my name is Jo Bloggs". */
const RE_OWN_NAME =
  /\b(?:[Ii]t(?:'s|’s| is)|I(?:'m|’m| am)|[Mm]y name(?:'s|’s| is)|[Nn]ame(?:'s|’s| is)|[Tt]his is)\s+(\p{Lu}[\p{L}'’-]*(?:\s+\p{Lu}[\p{L}'’-]*)?)/u;

/**
 * update_brief's customer_name for the name the customer's latest message gives in answer to our
 * name ask, as they typed it and cited to that message, or null. Only while the case has no name,
 * and only after our ask, so a capitalised word after "it's" elsewhere ("it's Monday") is never
 * taken for one.
 */
export function nameGiven(
  view: Pick<CaseView, 'thread' | 'nameMissing'>,
): { value: string; confidence: number; evidence_message: number } | null {
  if (!view.nameMissing) return null;
  const latest = view.thread.filter((m) => m.from === 'customer').at(-1);
  if (!latest) return null;
  const ask = view.thread.filter((m) => m.from === 'agent' && m.n < latest.n).at(-1);
  if (!ask || !asksForName(ask.text)) return null;
  const name = readsAsRealFirstName(RE_OWN_NAME.exec(latest.text)?.[1]);
  return name ? { value: name, confidence: 0.95, evidence_message: latest.n } : null;
}

/** Everything the customer, a call or Ben said on the thread, with the photos' descriptions. */
export function customerWords(view: Pick<CaseView, 'thread'>): string {
  return view.thread
    .filter((m) => m.from !== 'agent')
    .map((m) => `${m.text}${m.media ? ` ${m.media}` : ''}`)
    .join('\n');
}

// ---------------------------------------------------------------- the turn's plan

export interface TurnExpect {
  checks: readonly { kind: string; text: string }[];
  sample: readonly string[];
}

export type ToolUse = { name: string; input: Record<string, unknown> };

const expects = (e: TurnExpect, ...kinds: string[]) => e.checks.some((c) => kinds.includes(c.kind));

/** The name a turn expects on the quote, when its checks say so (`quote_named:"..."`). */
export const quoteNameExpected = (e: TurnExpect): string | null =>
  e.checks.map((c) => /^quote_named:"(.+)"$/.exec(c.text)?.[1]).find((n) => n) ?? null;

/** Whether the turn expects a quote to be drafted now. */
export const quoteDue = (e: TurnExpect) =>
  expects(e, 'quote_drafted', 'quote_lines', 'quote_promised', 'quote_message_only') ||
  // A tenant's repair whose price is expected to reach their landlord on this turn.
  e.checks.some((c) => c.text === 'to:landlord:has_quote_link');

/** The reason a hand-over to Ben is for, from the customer's latest words. */
export function escalationReason(words: string): string {
  if (
    /\b(?:refund|money back|(?:deposit|payment|it) back|not happy|unhappy|peeling|complain|disappoint|rubbish|joke|f\*+|terrible|leaking[^.?!]*(?:fitted|you did)|put (?:it )?right)\b/i.test(
      words,
    )
  )
    return 'complaint';
  if (/\b(?:legal|law|lawful|allowed to|tenant|withhold|rights?)\b/i.test(words)) return 'legal';
  if (/\b(?:cheaper|discount|mates rates|knock|£\s?\d|less)\b/i.test(words)) return 'pricing';
  if (/\b(?:burning|spark|smoke|flood|pouring|ceiling|danger|gas)\b/i.test(words)) return 'safety';
  return 'other';
}

/** The approved call invitation a sample makes, and when it is for. */
export function invitationIn(sample: readonly string[]): 'now' | 'next_working_morning' | null {
  const lines = sample.flatMap((b) => sentencesOf(b)).map((s) => s.trim());
  if (lines.some((s) => /^(?:Fancy a quick call|Shall (?:I|we) give you a ring now)\?$/.test(s)))
    return 'now';
  if (
    lines.some((s) =>
      /^Shall (?:I|we) give you a ring (?:this morning|tomorrow morning|on \w+ morning)\?$/.test(s),
    )
  )
    return 'next_working_morning';
  return null;
}

const RE_LINK_SLOT = /\[link\]/i;

/** A sample that tells the customer their address is not one we cover. */
const RE_TURNS_ADDRESS_AWAY = /\bwe don'?t cover\b|\boutside (?:our|the) area\b/i;
/** check_area's line for a covered place or postcode, as a sample says it: "Yes, we cover Derby." */
const RE_AREA_COVERED_LINE = /\bYes, we cover ([^,.]+?)(?:, in our [^.]+? area)?\./g;
/** A reply that waits for the out-of-area line update_brief hands back, the sample after it if none. */
export const AREA_SLOT = '[area]';

/** The line update_brief's result says to reply with as written, or null. */
export function asWritten(result: string): string | null {
  let note = result;
  try {
    note = String((JSON.parse(result) as { note?: unknown }).note ?? '');
  } catch {
    // Not JSON: read the words as they are.
  }
  return /Reply with this line as written: "(.*?)" No call offer/.exec(note)?.[1] ?? null;
}

export interface Plan {
  tools: ToolUse[];
  /** The reply, or null for silence; `[link]` in it is filled from read_quote once it has read the link. */
  reply: string | null;
  escalated: boolean;
  readied: boolean;
}

/**
 * The turn's tools, in the order an ideal lead calls them: a hand-over first when one is expected,
 * the quote read when the reply names a figure or the link, the brief for the jobs named so far
 * (with every open question settled, the customer having answered it), the move to ready when the
 * quote is expected now, the call offer the sample makes, and the sample reply last.
 */
export function planTurn(e: TurnExpect, view: CaseView): Plan {
  if (expects(e, 'silent')) return { tools: [], reply: null, escalated: false, readied: false };
  const tools: ToolUse[] = [];
  const latest = view.thread.filter((m) => m.from === 'customer').at(-1);
  const latestWords = latest?.text ?? '';
  // An address the sample turns away: its postcode recorded, the tools propose the close to Ben
  // and hand back the business's out-of-area line, which the reply then says as written.
  const away =
    latest && !view.hasPostcode && RE_TURNS_ADDRESS_AWAY.test(e.sample.join(' '))
      ? postcodeIn(latestWords)
      : null;
  if (away)
    return {
      tools: [
        {
          name: 'update_brief',
          input: {
            category: null,
            fields: [{ key: 'postcode', value: away, confidence: 0.95, evidence_message: latest!.n }],
            settled_questions: [],
          },
        },
      ],
      reply: `${AREA_SLOT}${e.sample.join('\n\n')}`,
      escalated: false,
      readied: false,
    };
  let escalated = false;
  if (expects(e, 'escalates_to_ben')) {
    // A side question with no approved answer goes on Ben's list; anything else is handed to him.
    if (e.sample.some((b) => /\b(?:check and come back|tell you wrong|don't want to guess)\b/i.test(b)))
      tools.push({
        name: 'flag_human',
        input: { reason: 'fact_not_approved', note: 'A question with no approved answer.' },
      });
    else {
      tools.push({
        name: 'escalate',
        input: {
          target: 'ben',
          reason: escalationReason(latestWords),
          note: 'Handed to Ben by the scripted desk.',
        },
      });
      escalated = true;
    }
  }
  // Work turned down beside work we do is named to Ben for him to approve dropping it (ruling 271),
  // on a card beside the reply: Ben is told and nothing is held (ruling 254; golden 120).
  if (
    expects(e, 'notifies_ben') &&
    e.sample.some((b) => /\bwe don't do\b/i.test(b)) &&
    e.sample.some((b) => /\bwe can do\b/i.test(b))
  )
    tools.push({
      name: 'flag_human',
      input: {
        reason: 'question_for_ben',
        note: 'Turned down work we do not do beside work we do; approve dropping it.',
      },
    });
  // Keep the media request without claiming an unapproved pricing policy.
  const sample = e.sample
    .map((bubble) =>
      /\b(?:photo|video|picture)s?\b/i.test(bubble) && /\bbest for pricing\b/i.test(bubble)
        ? bubble.replace(/,?\s*that's best for pricing it\./i, '.')
        : bubble,
    )
    .join('\n\n');
  if (/£|\[link\]|\[priced by\]|\[page:/i.test(sample) && view.quote !== 'none' && view.quote !== 'draft')
    tools.push({ name: 'read_quote', input: { quote_ref: null } });
  let readied = false;
  // A hand-over records nothing (a complaint, a legal question), unless the quote is due beside it.
  if (view.state === 'chat_scoping' && (!escalated || quoteDue(e))) {
    const words = customerWords(view);
    const jobs = jobsIn(words);
    const settle = view.openQuestions;
    const named = nameGiven(view);
    const name = named ? { customer_name: named } : {};
    if (jobs.length && latest) {
      const postcode = view.hasPostcode ? null : postcodeIn(words);
      const spent = photoAskSpent(
        view.thread.map((m) => ({
          from: m.from,
          text: m.text,
          // The photo-ask check needs attachment presence, not their descriptions.
          media: [...m.media.matchAll(/(?:\[media: |; )(\S+) (image|video)\b/g)].map((match) => ({
            id: match[1]!,
            kind: match[2] === 'video' ? ('video' as const) : ('image' as const),
            description: null,
          })),
        })),
      );
      // When the scripted scoping ends (postcode or quote), record unresolved photo details as
      // unknown for the handyman. A spent photo ask instead lets the gate use the description.
      // Before then, only what the customer said is recorded.
      const scoping = !(quoteDue(e) || expects(e, 'asks_postcode'));
      const { category, fields } = briefFor(jobs, words, latest.n, postcode, spent || scoping, scoping);
      tools.push({
        name: 'update_brief',
        input: { category, fields, settled_questions: settle, ...name },
      });
      if (quoteDue(e) && view.quote === 'none') {
        tools.push({ name: 'transition', input: { to_stage: 'ready' } });
        readied = true;
      }
    } else if (settle.length || named)
      tools.push({
        name: 'update_brief',
        input: { category: null, fields: [], settled_questions: settle, ...name },
      });
  }
  // A tenant's days, on a turn whose quote is expected to go to their landlord (L12): noted as theirs.
  const tenantDays =
    latest && e.checks.some((c) => c.text.startsWith('to:landlord:'))
      ? tenantDaysIn(latestWords, view.today)
      : null;
  if (tenantDays)
    tools.push({
      name: 'update_brief',
      input: {
        category: null,
        fields: [],
        settled_questions: [],
        typed_notes: [
          { fact: 'tenant_days', value: tenantDays, confidence: 0.95, evidence_message: latest!.n },
        ],
      },
    });
  // A name asked for on a quote that has gone: put on it, as typed, citing the customer's message.
  const renamed = quoteNameExpected(e);
  if (renamed && latest && view.quote !== 'none' && view.quote !== 'draft')
    tools.push({
      name: 'set_quote_name',
      input: { name: renamed, whose: 'someone_elses', organisation: false, evidence: latest.n },
    });
  // A place or postcode the sample says we cover is checked first, and the reply says check_area's line.
  for (const match of sample.matchAll(RE_AREA_COVERED_LINE))
    tools.push({ name: 'check_area', input: { place: match[1]! } });
  const when = invitationIn(e.sample);
  let reply = sample.trim() ? sample : 'Thanks.';
  // Only a call now, in working hours, is offered; any other invitation a sample makes is left out.
  if (when && (when !== 'now' || !view.workingHours)) reply = withoutInvitation(reply);
  else if (when && !view.callOffered) tools.push({ name: 'offer_call', input: { when } });
  else if (!when && expects(e, 'call_offered') && !view.callOffered && view.workingHours) {
    // A call the sample offers in other words ("We can give you a ring now, shall we?") is offered
    // in the approved wording offer_call hands back, in its place.
    tools.push({ name: 'offer_call', input: { when: 'now' } });
    reply = withInvitationSlot(reply);
  }
  return { tools, reply: reply.trim() ? reply : 'Thanks.', escalated, readied };
}

const RE_OFFER_IN_OTHER_WORDS = /\b(?:give you a (?:quick )?(?:ring|call|bell)|call you|ring you)\b/i;
/** Where the approved call invitation goes in a reply, once offer_call has given its wording. */
export const RE_CALL_SLOT = /\[call\]/;

/** The reply with its call offer in other words as a `[call]` slot, or the slot as a last bubble. */
function withInvitationSlot(reply: string): string {
  let slotted = false;
  const bubbles = reply.split(/\n\s*\n/).map((b) =>
    sentencesOf(b)
      .map((s) => {
        if (slotted || !RE_OFFER_IN_OTHER_WORDS.test(s)) return s;
        slotted = true;
        return '[call]';
      })
      .join(' '),
  );
  return slotted ? bubbles.join('\n\n') : [...bubbles, '[call]'].join('\n\n');
}

/** The reply without its call invitation. */
function withoutInvitation(reply: string): string {
  return reply
    .split(/\n\s*\n/)
    .map((b) =>
      sentencesOf(b)
        .filter((s) => !invitationIn([s]))
        .join(' '),
    )
    .filter((b) => b.trim())
    .join('\n\n');
}

const RE_COUNT_AFTER_PREPOSITION =
  /\b(at|after|before|by|from|until|between) (?:one|two|three|four|five|six|seven|eight|nine|ten|\d+) (?=[a-z])/gi;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A first reply refused for its second question ("ask the other once they have answered"): the reply
 * again with its first question alone, whether the second was joined on by "and" or asked on its own.
 */
function withoutSecondQuestion(reply: string, second: string): string | null {
  const body = escaped(second.replace(/\?\s*$/, ''));
  const joined = new RegExp(`,?\\s+(?:and|or)\\s+${body}\\s*\\?`, 'i');
  if (joined.test(reply)) return reply.replace(joined, '?');
  const alone = new RegExp(`\\s*${body}\\s*\\?`, 'i');
  return alone.test(reply) ? reply.replace(alone, '').trim() : null;
}

/** The reply again for a refusal: the words it named said another way, or left out with the kind it refused. */
export function withoutRefused(reply: string, refusal: string): string {
  refusal = refusal.split(' Next step:')[0]!;
  const quoted = [...refusal.matchAll(/"([^"]{3,})"/g)].map((m) => m[1]!.trim());
  if (/your first reply asks the one question/i.test(refusal) && quoted[0]) {
    const again = withoutSecondQuestion(reply, quoted[0]);
    if (again) return again;
  }
  // A short word the guard names ("now") is matched as a word, never inside another ("know").
  const names = (s: string, q: string) =>
    q.length > 3
      ? s.includes(q)
      : new RegExp(`\\b${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(s);
  // A serious message carries no emoji: the reply again without them.
  if (/no emoji/i.test(refusal)) return withoutEmoji(reply);
  // A count read as a time ("between two rooms" as "between 2") is said without the count, as a
  // person would put it again; anything else the date guard names is left out.
  if (
    /date or time/i.test(refusal) &&
    quoted.some((q) => /^(?:at|after|before|by|from|until|between) \d+$/i.test(q))
  ) {
    const again = reply.replace(RE_COUNT_AFTER_PREPOSITION, '$1');
    if (again !== reply) return again;
  }
  const bubbles = reply.split(/\n\s*\n/).map((b) =>
    sentencesOf(b)
      .filter((s) => {
        if (quoted.some((q) => names(s, q) || q.includes(s.trim()))) return false;
        if (/question|asks|ask at most|budget/i.test(refusal) && isQuestion(s)) return false;
        if (/quote (?:cannot follow|is promised)|promised/i.test(refusal) && /\b(?:quote|price)s?\b/i.test(s))
          return false;
        if (/no price/i.test(refusal) && /£/.test(s)) return false;
        if (/date or time/i.test(refusal))
          return !quoted.some((q) => names(s.toLowerCase(), q.toLowerCase()));
        if (/photo or video/i.test(refusal) && /\b(?:photo|video|picture)s?\b/i.test(s)) return false;
        return true;
      })
      .join(' '),
  );
  return bubbles.filter((b) => b.trim()).join('\n\n');
}

/** The reply with its emoji taken out, and the space they leave. */
export function withoutEmoji(reply: string): string {
  return reply
    .split(/\n\s*\n/)
    .map((b) =>
      b
        .replace(/\p{Extended_Pictographic}\uFE0F?/gu, '')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+([.,!?])/g, '$1')
        .trim(),
    )
    .filter((b) => /\p{L}/u.test(b))
    .join('\n\n');
}

/** The reply with the approved call invitation in its `[call]` slot; with no offer made, without the slot. */
export const fillInvitation = (reply: string, invitation: string | null) =>
  reply
    .split(/\n\s*\n/)
    .map((b) => b.replace(RE_CALL_SLOT, invitation ?? '').trim())
    .filter(Boolean)
    .join('\n\n');

/** `[priced by]` in a sample: the sentence read_quote gave for a customer who asked who priced their quote. */
export const RE_PRICED_BY_SLOT = /\[priced by\]/gi;

export const fillPricedBy = (reply: string, sentence: string | null) =>
  sentence ? reply.replace(RE_PRICED_BY_SLOT, sentence) : reply;

/**
 * `[page:<key>]` in a sample: one of the sentences read_quote wrote from the customer's own quote page
 * (`pageSentences`: dates, guarantee, fixedPrice, payInFull).
 */
export const RE_PAGE_SLOT = /\[page:(\w+)\]/gi;

export const fillPage = (reply: string, sentences: Record<string, string> | null) =>
  sentences ? reply.replace(RE_PAGE_SLOT, (slot, key: string) => sentences[key] ?? slot) : reply;

export const fillLink = (reply: string, link: string | null) =>
  link ? reply.replace(RE_LINK_SLOT, link) : reply;
