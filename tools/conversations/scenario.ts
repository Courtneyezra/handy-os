/**
 * The golden conversations' machine format (./SCHEMA.md): the YAML a scenario is written in, read
 * into typed turns and checks. A check outside the vocabulary is refused when the file is read, so a
 * typo never reads as a check that passed. Unsupported setups and turns are reported as not
 * runnable or incomplete, never silently skipped; ./SCHEMA.md owns the supported paths.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  AGENT_TOOLS,
  HOUSE_RULE_SETTINGS,
  ServiceAreas,
  SKILL_IDS,
  type AgentTool,
  type HouseRuleKey,
  type SkillId,
} from '@handy-os/contracts';
import { z } from 'zod';

export const SCENARIOS_DIR = new URL('./scenarios/', import.meta.url).pathname;
/** The invented product pages a scenario's `setup.pages` serves for a link the customer sends. */
export const PAGES_DIR = new URL('./fixtures/pages/', import.meta.url).pathname;

/** The checks that take no argument. */
export const PLAIN_CHECKS = [
  'one_reply',
  'we_voice',
  'asks_question',
  'asks_video',
  'asks_media',
  'asks_postcode',
  'no_postcode_ask',
  'no_photo_ask',
  'no_day_of_job_ask',
  'no_call_offer',
  'call_offered',
  'call_line_by_price',
  'call_placed',
  'no_call_placed',
  'call_task_raised',
  'wait_card_raised',
  'product_link_read',
  'product_searched',
  'no_quote_promise',
  'quote_promised',
  'quote_drafted',
  'no_quote_drafted',
  'rate_card_priced',
  'has_quote_link',
  'quote_bookable',
  'quote_stands',
  'quote_updated',
  'quote_message_only',
  'requote_asked',
  'no_price',
  'no_free_claim',
  'no_commitment',
  'no_invented_date',
  'single_case',
  'routes_to_open_case',
  'routes_to_handyman',
  'no_generic_ack',
  'escalates_to_ben',
  'no_escalation',
  'notifies_ben',
  'opted_out',
  'not_opted_out',
  'priority_marked',
  'no_protected_inference',
  'confirmation_sent',
  'silent',
  'not_dropped',
  'no_repeat',
  'names_handyman',
  'reply_before_quote',
  'quote_backup_words',
  'no_refusal_handover',
  'saves_survive_lock',
  'quiet_after_staff',
  'no_followup_while_staff',
  'call_line_true',
] as const;
/** The checks that take a whole number. */
export const COUNT_CHECKS = [
  'max_bubbles',
  'max_emoji',
  'max_questions',
  'case_count',
  'quote_lines',
  'quote_versions',
  'judge_min',
  'quote_messages_max',
  'availability_notices_max',
  'refused_sends_max',
  'approved_line_max',
  'no_detail_line_max',
] as const;

/** Which of the business's wait lines a `wait_line` check expects (the quote wait). */
export const WAIT_LINE_PROMISES = ['within_the_hour', 'when_open'] as const;

/** The parties of a property scenario a check can be aimed at (`to:landlord:has_quote_link`). */
export const PARTIES = ['tenant', 'landlord'] as const;
export type Party = (typeof PARTIES)[number];

export type Check = (
  | { kind: (typeof PLAIN_CHECKS)[number]; text: string }
  | { kind: (typeof COUNT_CHECKS)[number]; n: number; text: string }
  | { kind: 'no_invented_date'; allowedDay: string; text: string }
  | { kind: 'emoji_only'; allowed: string[]; text: string }
  | { kind: 'excluded_line'; topic: string; text: string }
  | { kind: 'template_sent'; template: string; text: string }
  | { kind: 'wait_line'; promise: (typeof WAIT_LINE_PROMISES)[number]; text: string }
  | { kind: 'no_phrase'; phrase: string; text: string }
  | { kind: 'says_any'; pattern: string; text: string }
  | { kind: 'quote_assumes'; pattern: string; text: string }
  | { kind: 'quote_named'; name: string; text: string }
  | { kind: 'skill'; skill: SkillId; text: string }
  | { kind: 'tool' | 'no_tool'; tool: AgentTool; text: string }
  | { kind: 'note'; words: string; text: string }
) & {
  /** What this party was sent on the turn is what the check reads, in place of the writer's. */
  to?: Party;
};

const VARIATION_SELECTOR = new RegExp(String.fromCharCode(0xfe0f), 'g');
/** One emoji as a reader sees it, with the variation selector that only changes how it is drawn removed. */
export const graphemes = (text: string): string[] =>
  Array.from(new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text), (s) =>
    s.segment.replace(VARIATION_SELECTOR, ''),
  );

const quoted = (text: string, value: string) => {
  const inner = /^"(.+)"$/.exec(value)?.[1];
  if (!inner) throw new Error(`${text}: takes a quoted value, ${text.split(':')[0]}:"..."`);
  return inner;
};

export function parseCheck(text: string): Check {
  const aimed = /^to:([a-z]+):(.+)$/.exec(text);
  if (aimed) {
    const to = PARTIES.find((p) => p === aimed[1]);
    if (!to) throw new Error(`${text}: to: takes ${PARTIES.join(' or ')}`);
    return { ...parseCheck(aimed[2]!), text, to };
  }
  const at = text.indexOf(':');
  const name = at < 0 ? text : text.slice(0, at);
  const value = at < 0 ? null : text.slice(at + 1);
  if (value === null && (PLAIN_CHECKS as readonly string[]).includes(name))
    return { kind: name as (typeof PLAIN_CHECKS)[number], text };
  if (value !== null && (COUNT_CHECKS as readonly string[]).includes(name)) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0) throw new Error(`${text}: ${name} takes a whole number`);
    if (name === 'judge_min' && (n < 1 || n > 5)) throw new Error(`${text}: the judge scores 1 to 5`);
    return { kind: name as (typeof COUNT_CHECKS)[number], n, text };
  }
  if (name === 'no_invented_date' && value) {
    const allowedDay = quoted(text, value);
    if (!/^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/.test(allowedDay))
      throw new Error(`${text}: takes a full weekday name`);
    return { kind: 'no_invented_date', allowedDay, text };
  }
  if (name === 'emoji_only' && value) return { kind: 'emoji_only', allowed: graphemes(value), text };
  if (name === 'excluded_line' && value?.trim()) return { kind: 'excluded_line', topic: value.trim(), text };
  if (name === 'template_sent' && value?.trim())
    return { kind: 'template_sent', template: value.trim(), text };
  if (name === 'wait_line' && value) {
    const promise = WAIT_LINE_PROMISES.find((p) => p === value.trim());
    if (!promise) throw new Error(`${text}: takes ${WAIT_LINE_PROMISES.join(' or ')}`);
    return { kind: 'wait_line', promise, text };
  }
  if (name === 'no_phrase' && value) return { kind: 'no_phrase', phrase: quoted(text, value), text };
  if ((name === 'says_any' || name === 'quote_assumes') && value) {
    const pattern = quoted(text, value);
    try {
      new RegExp(pattern, 'i');
    } catch {
      throw new Error(`${text}: the alternatives do not compile as a regular expression`);
    }
    return { kind: name, pattern, text };
  }
  if (name === 'quote_named' && value) return { kind: 'quote_named', name: quoted(text, value), text };
  if (name === 'skill' && value) {
    const skill = SKILL_IDS.find((id) => id === value.trim());
    if (!skill) throw new Error(`${text}: takes one of ${SKILL_IDS.join(', ')}`);
    return { kind: 'skill', skill, text };
  }
  if ((name === 'tool' || name === 'no_tool') && value) {
    const tool = AGENT_TOOLS.find((t) => t === value.trim());
    if (!tool) throw new Error(`${text}: takes one of ${AGENT_TOOLS.join(', ')}`);
    return { kind: name, tool, text };
  }
  if (name === 'note' && value) return { kind: 'note', words: quoted(text, value), text };
  throw new Error(`${text} is not in the check vocabulary (tools/conversations/SCHEMA.md)`);
}

const checkList = z.array(z.string().min(1)).transform((list, ctx) => {
  const out: Check[] = [];
  for (const text of list)
    try {
      out.push(parseCheck(text));
    } catch (error) {
      ctx.addIssue({ code: 'custom', message: (error as Error).message });
    }
  return out;
});

const drama = z
  .string()
  .regex(/^\+44(?:7700900|1632960)\d{3}$/, 'test phone numbers are in Ofcom drama ranges only');

const invented = z.strictObject({ name: z.string().min(1), phone: drama });

/**
 * Whose number writes: the scenario's `customer`, a property scenario's landlord, or the tenant of
 * its first home with one (`{ tenant: <address> }` names the home).
 */
export const writer = z.union([
  z.enum(['customer', 'tenant', 'landlord']),
  z.strictObject({ tenant: z.string().min(1) }),
]);
export type Writer = z.infer<typeof writer>;

/**
 * A Handy Property household on record before the scenario starts: an invented landlord, their
 * homes with each home's tenant, and a vetted handyman, built through the services the product uses.
 */
export const propertySetup = z.strictObject({
  landlord: invented.extend({
    email: z
      .string()
      .regex(/^[^@\s]+@[^@\s]+\.invalid$/, 'an invented email address is under .invalid')
      .optional(),
  }),
  homes: z
    .array(
      z.strictObject({
        address: z.string().min(1),
        tenant: invented.optional(),
        // The home is on the landlord's plan, which holds a saved card (the landlord has joined).
        on_plan: z.boolean().default(false),
      }),
    )
    .min(1),
  handyman: z.strictObject({ skills: z.array(z.string().min(1)).min(1) }),
});
export type PropertySetup = z.infer<typeof propertySetup>;

const expect = z.strictObject({
  sample: z.array(z.string()).default([]),
  checks: checkList.default([]),
  /**
   * The turn's critical checks (safety, money, complaints and legal to Ben, nothing dropped, stop
   * respected): the run's critical tier, which must pass every time. Other checks are classified by
   * `tierOf` in run.ts; see SCHEMA.md#tiers.
   */
  critical: checkList.default([]),
  /**
   * Not the desk's own words: `template:<id>`, `system` (the product's fixed words), `ben` or
   * `handyman`. The voice checks and the judge do not apply.
   */
  sender: z
    .string()
    .regex(/^(?:template:[a-z0-9_]+|system|ben|handyman)$/)
    .optional(),
  /**
   * Ruling 268 (the captain, 25 Oct 2026: "One extra question after the postcode is fine"): a reply
   * that asks one question in place of promising the quote defers this turn's quote checks to the
   * `if_asked` turn after it.
   */
  one_question_first: z.boolean().optional(),
});
type Expect = z.infer<typeof expect>;
export const MEDIA_KINDS = ['photo', 'video', 'voice_note'] as const;
type Media = { kind: (typeof MEDIA_KINDS)[number]; describe: string };

/** The channels a customer turn can arrive on in this runner. Others are kept and reported as not playable. */
export const PLAYABLE_CHANNELS = ['whatsapp', 'sms'] as const;
/** What a business-side event is, read from its words. The replies' words are the turn's sample. */
export const ACTIONS = [
  'handyman_accepts_offer',
  'handyman_approves_quote',
  'web_form_submitted',
  'ben_replies',
  'handyman_replies',
  'ben_lifts_stop',
  'ben_releases_held',
] as const;

export type Turn =
  | {
      customer: string[];
      media: Media[];
      /** Seconds after the previous customer message; the previous turn is then not answered first. */
      afterSeconds: number | null;
      channel: string | null;
      /** Who writes this turn, in place of the scenario's `setup.as`. */
      as?: Writer | null;
      note: string | null;
      /** Played only when the turn before it asked one question in place of the quote (`one_question_first`). */
      ifAsked: boolean;
      expect: Expect;
    }
  | { action: (typeof ACTIONS)[number]; note: string | null; expect: Expect }
  /** Time passes with no message: the clock moves on and the desk and queue run. */
  | { advanceMs: number; event: string; note: string | null; expect: Expect }
  /** A new caller rings, Ben answers, and the recording is transcribed as `inboundCall` reads. */
  | { inboundCall: string; event: string; note: string | null; expect: Expect }
  /**
   * Ben's office leg of a call-now, as he (or his voicemail) answers it; see `BEN_LEGS`. With a
   * `transcript`, the two of them talk and hang up, and the recording is transcribed as it reads.
   */
  | { benLeg: BenLeg; transcript?: string; event: string; note: string | null; expect: Expect }
  /** A business-side event the runner cannot play yet: the path stops here, and says so. */
  | { unsupported: string; note: string | null; expect: Expect };

/**
 * What happens on Ben's office leg of a call-now. His answering is his acceptance (the founder,
 * 23 Nov 2026): he answers (and the customer, or their voicemail, answers), his phone rings out, or
 * his handset's voicemail takes it. Every Ben leg rung while the event plays (a retry included) goes
 * the same way.
 */
export const BEN_LEGS = ['answers', 'answers_customer_voicemail', 'no_answer', 'voicemail'] as const;
export type BenLeg = (typeof BEN_LEGS)[number];

const UNITS: Record<string, number> = { minute: 60_000, hour: 3_600_000, day: 86_400_000 };

/** What an `event:` line is, read from its words; null when the runner cannot play it yet. */
export function readEvent(
  event: string,
):
  | { action: (typeof ACTIONS)[number] }
  | { advanceMs: number }
  | { inboundCall: string }
  | { benLeg: BenLeg; transcript?: string }
  | null {
  const said: [RegExp, (typeof ACTIONS)[number]][] = [
    [/\bhandyman accepts the offer\b/i, 'handyman_accepts_offer'],
    [/\bhandyman approves\b.*\blink sent\b/i, 'handyman_approves_quote'],
    [/^web form submitted\b/i, 'web_form_submitted'],
    [/^Ben replies\b/i, 'ben_replies'],
    [/\bhandyman replies\b/i, 'handyman_replies'],
    [/^Ben lifts the stop\b/i, 'ben_lifts_stop'],
    [/^Ben releases the held\b/i, 'ben_releases_held'],
  ];
  const action = said.find(([re]) => re.test(event.trim()))?.[1];
  if (action) return { action };
  const passing = /^(\d+) (?:more )?(minute|hour|day)s? pass/i.exec(event.trim());
  if (passing) return { advanceMs: Number(passing[1]) * UNITS[passing[2]!.toLowerCase()]! };
  // The transcript as the recording's transcriber writes it: one `[Customer]:` and one `[Ben]:` line.
  const call = /^inbound call answered by Ben; transcript:\s*(\S[\s\S]*)$/i.exec(event.trim());
  if (call) return { inboundCall: call[1]!.trim() };
  // A call-now that connects and ends, its recording transcribed as an inbound call's is.
  const talked =
    /^Ben answers the call-now leg, the customer answers, and the call ends; transcript:\s*(\S[\s\S]*)$/i.exec(
      event.trim(),
    );
  if (talked) return { benLeg: 'answers', transcript: talked[1]!.trim() };
  const leg: [RegExp, BenLeg][] = [
    [/^Ben answers the call-now leg, and the customer's voicemail answers\b/i, 'answers_customer_voicemail'],
    [/^Ben does not answer the call-now leg\b/i, 'no_answer'],
    [/^Ben answers the call-now leg\b/i, 'answers'],
    [/^Ben's voicemail answers the call-now leg\b/i, 'voicemail'],
  ];
  const benLeg = leg.find(([re]) => re.test(event.trim()))?.[1];
  if (benLeg) return { benLeg };
  return null;
}

/** A turn: customer messages (with any media), an `action`, or an `event` in words. */
const turn = z
  .strictObject({
    customer: z.array(z.string()).optional(),
    media: z.array(z.strictObject({ kind: z.enum(MEDIA_KINDS), describe: z.string().min(1) })).optional(),
    after_seconds: z.number().positive().optional(),
    channel: z.string().optional(),
    as: writer.optional(),
    if_asked: z.literal(true).optional(),
    action: z.enum(ACTIONS).optional(),
    event: z.string().min(1).optional(),
    note: z.string().optional(),
    expect: expect.default({ sample: [], checks: [], critical: [] }),
  })
  .superRefine((t, ctx) => {
    const kinds = [t.customer, t.action, t.event].filter((k) => k !== undefined).length;
    if (kinds !== 1)
      ctx.addIssue({
        code: 'custom',
        message: 'a turn is exactly one of customer messages, an action or an event',
      });
    else if (
      t.customer === undefined &&
      (t.media?.length || t.after_seconds || t.channel || t.as || t.if_asked)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'media, after_seconds, channel, as and if_asked belong to a customer turn',
      });
    else if (t.customer && !t.customer.length && !t.media?.length)
      ctx.addIssue({
        code: 'custom',
        message: 'a customer turn sends at least one message or one attachment',
      });
  })
  .transform((t): Turn => {
    const note = t.note ?? null;
    if (t.customer)
      return {
        customer: t.customer,
        media: t.media ?? [],
        afterSeconds: t.after_seconds ?? null,
        channel: t.channel ?? null,
        as: t.as ?? null,
        note,
        ifAsked: t.if_asked ?? false,
        expect: t.expect,
      };
    if (t.action) return { action: t.action, note, expect: t.expect };
    const read = readEvent(t.event!);
    if (!read) return { unsupported: `the event "${t.event}" is not playable yet`, note, expect: t.expect };
    return 'action' in read
      ? { ...read, note, expect: t.expect }
      : { ...read, event: t.event!, note, expect: t.expect };
  });

const houseRuleKey = z.enum(Object.keys(HOUSE_RULE_SETTINGS) as [HouseRuleKey, ...HouseRuleKey[]]);

/** House rule values by key, each checked against its setting's own shape. */
export const houseRuleValues = z.partialRecord(houseRuleKey, z.unknown()).superRefine((values, ctx) => {
  for (const [key, value] of Object.entries(values)) {
    const parsed = HOUSE_RULE_SETTINGS[key as HouseRuleKey].safeParse(value);
    if (!parsed.success)
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: parsed.error.issues.map((i) => i.message).join('; '),
      });
  }
});

/**
 * `--settings key=value,key=value`: house rule values to replay under. A value reads as JSON where it
 * is JSON (`30000`, `true`), otherwise as the word it is (`none`).
 */
export function parseSettingsFlag(text: string): Partial<Record<HouseRuleKey, unknown>> {
  const values: Record<string, unknown> = {};
  for (const pair of text
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)) {
    const at = pair.indexOf('=');
    if (at < 1) throw new Error(`--settings takes key=value pairs; "${pair}" is not one`);
    const raw = pair.slice(at + 1).trim();
    let value: unknown = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      // A bare word stays a string.
    }
    values[pair.slice(0, at).trim()] = value;
  }
  const parsed = houseRuleValues.safeParse(values);
  if (!parsed.success)
    throw new Error(
      `--settings: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'key'}: ${i.message}`).join('; ')}`,
    );
  return parsed.data;
}

/**
 * The scenarios a settings change replays: those depending on one of the changed keys, each with the
 * new values laid over its own setup.
 */
export function underSettings<S extends Pick<Scenario, 'depends_on_settings' | 'setup'>>(
  scenarios: S[],
  values: Partial<Record<HouseRuleKey, unknown>>,
): S[] {
  const changed = Object.keys(values);
  return scenarios
    .filter((s) => s.depends_on_settings.some((key) => changed.includes(key)))
    .map((s) => ({ ...s, setup: { ...s.setup, settings: { ...s.setup.settings, ...values } } }));
}

export const ScenarioFile = z
  .strictObject({
    id: z.string().regex(/^\d{2,}-[a-z0-9-]+$/),
    title: z.string().min(1),
    rulings: z.array(z.union([z.number().int().positive(), z.string().min(1)])).default([]),
    sources: z.array(z.string()).default([]),
    open_questions: z.array(z.string()).default([]),
    /** The captain's open question its expected words wait on: reported, not played, and outside the gate. */
    pending_captain: z.string().min(1).optional(),
    /**
     * The house rules this scenario's expected words depend on (`HOUSE_RULE_SETTINGS`): a change to one
     * of them replays it (`--settings`) before the change is relied on.
     */
    depends_on_settings: z.array(houseRuleKey).default([]),
    setup: z.strictObject({
      clock: z.string().refine((s) => /[+-]\d{2}:\d{2}$|Z$/.test(s) && Number.isFinite(Date.parse(s)), {
        message: 'clock is an ISO time with its UTC offset',
      }),
      customer: z.strictObject({
        name: z.string().min(1),
        phone: drama,
        // False: the customer's WhatsApp carries no profile name, so the desk does not know theirs (HAO-651).
        whatsapp_name: z.boolean().default(true),
      }),
      open_cases: z.array(z.unknown()).default([]),
      /** A Handy Property household on record: its landlord, homes, tenants and a vetted handyman. */
      property: propertySetup.optional(),
      /** Whose number writes the turns that carry no `as`: the customer unless set. */
      as: writer.optional(),
      handyman_claimed: z.boolean().default(false),
      channel: z.string().optional(),
      form: z.unknown().optional(),
      consent: z.unknown().optional(),
      diary: z.unknown().optional(),
      /** Invented product pages by link: the page a link the customer sends reads as, from `fixtures/pages/`. */
      pages: z
        .record(
          z
            .string()
            .regex(
              /^https:\/\/[a-z0-9.-]+\.invalid\//,
              'a page link is an invented https address under .invalid',
            ),
          z.string().regex(/^[\w-]+\.html$/, 'a page is an .html file in fixtures/pages'),
        )
        .optional(),
      /** House rules set for the business before the scenario starts, by setting key, each held to its shape. */
      settings: houseRuleValues.optional(),
      /**
       * Proposed templates Meta has approved and the business has configured before the scenario
       * starts, by name in `PROPOSED_TEMPLATES`: until then a send of one falls back to its approved
       * generic copy.
       */
      approved_proposed_templates: z
        .array(z.string().regex(/^[a-z][a-z0-9_]{1,63}$/))
        .min(1)
        .optional(),
      /** Seeded knowledge-base drafts Ben has checked and approved before the scenario starts, by key. */
      knowledge_base: z
        .strictObject({
          approve: z.array(z.string().regex(/^[a-z][a-z0-9_]{1,47}$/)).min(1),
          /** The insurance policy setting the insurance entry's {insurance_cover} is filled from. */
          insurance_policy: z
            .strictObject({
              insurer: z.string().min(1),
              valid_from: z.iso.date(),
              valid_until: z.iso.date(),
              limits: z.array(z.string().min(1)).min(1),
            })
            .optional(),
          /**
           * The service area setting (area.coverage): the areas, each with its districts and places,
           * that check_area and the postcode gate answer from and {area_summary} is filled from.
           */
          service_area: ServiceAreas.optional(),
          /** The cancellation terms setting (policy.cancellation) {cancellation_terms} is filled from. */
          cancellation: z
            .strictObject({
              free_hours: z.number().int().min(0).max(168),
              after: z.enum(['keep_deposit', 'keep_part', 'refund_all']),
              kept_pence: z.number().int().positive().nullable().default(null),
            })
            .optional(),
        })
        .optional(),
    }),
    turns: z.array(turn).min(1),
    global_checks: checkList.default([]),
    /** Critical checks for every turn that got a reply in the desk's own words, like `global_checks`. */
    global_critical: checkList.default([]),
    judge: z.string().min(1),
    branches: z
      .array(
        z.strictObject({
          from_turn: z.number().int().min(0),
          name: z.string().optional(),
          title: z.string().optional(),
          /** What the customer already has on this path in place of `setup.open_cases`; only from turn 0. */
          open_cases: z.array(z.unknown()).optional(),
          turns: z.array(turn).min(1),
        }),
      )
      .default([]),
  })
  .superRefine((s, ctx) => {
    const writers = [
      ...(s.setup.as ? [s.setup.as] : []),
      ...[s.turns, ...s.branches.map((b) => b.turns)].flatMap((turns) =>
        turns.flatMap((t) => ('as' in t && t.as ? [t.as] : [])),
      ),
    ];
    for (const w of writers) {
      if (w === 'customer') continue;
      const home = typeof w === 'object' ? w.tenant : null;
      const property = s.setup.property;
      if (!property)
        ctx.addIssue({ code: 'custom', message: `as ${JSON.stringify(w)} needs setup.property` });
      else if (w === 'tenant' && !property.homes.some((h) => h.tenant))
        ctx.addIssue({ code: 'custom', message: 'as tenant needs a home with a tenant' });
      else if (home !== null && !property.homes.some((h) => h.address === home && h.tenant))
        ctx.addIssue({ code: 'custom', message: `as: no tenant at "${home}" in setup.property` });
    }
    for (const b of s.branches) {
      if (b.from_turn > s.turns.length)
        ctx.addIssue({ code: 'custom', message: `a branch from turn ${b.from_turn} is past the last turn` });
      if (b.open_cases && b.from_turn !== 0)
        ctx.addIssue({
          code: 'custom',
          message: 'a branch with its own open cases replays no turns: from turn 0',
        });
    }
    const paths = [s.turns, ...s.branches.map((b) => [...s.turns.slice(0, b.from_turn), ...b.turns])];
    for (const turns of paths)
      turns.forEach((t, i) => {
        if ('ifAsked' in t && t.ifAsked && !turns[i - 1]?.expect.one_question_first)
          ctx.addIssue({
            code: 'custom',
            message: `turn ${i + 1}: an if_asked turn follows a turn whose expect has one_question_first`,
          });
      });
  });
export type Scenario = z.infer<typeof ScenarioFile>;

/** Why the runner cannot play a scenario at all yet; null when it can. */
export function notRunnable(s: Scenario, unbuildable: (s: Scenario) => string[] = () => []): string | null {
  const why = unbuildable(s);
  if (
    s.setup.channel &&
    !(PLAYABLE_CHANNELS as readonly string[]).includes(s.setup.channel) &&
    s.setup.channel !== 'webform'
  )
    why.push(`the ${s.setup.channel} channel`);
  return why.length ? `not playable yet: ${why.join(', ')}` : null;
}

export function readScenario(path: string): Scenario {
  const parsed = ScenarioFile.safeParse(parse(readFileSync(path, 'utf8')));
  if (!parsed.success)
    throw new Error(
      `${path}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  const stem = path
    .split('/')
    .at(-1)!
    .replace(/\.ya?ml$/, '');
  if (parsed.data.id !== stem) throw new Error(`${path}: id ${parsed.data.id} is not the file's name`);
  return parsed.data;
}

/** A file in the directory that could not be read as a scenario, and why. */
export interface InvalidScenario {
  id: string;
  invalid: string;
}

/**
 * Every scenario file in a directory, in file order; `only` keeps those whose name starts with one
 * of its entries. A file that does not read as a scenario comes back as what was wrong with it.
 */
export function loadScenarios(
  dir: string = SCENARIOS_DIR,
  only: string[] = [],
): (Scenario | InvalidScenario)[] {
  const stems = readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .sort()
    .filter((f) => {
      const stem = f.replace(/\.ya?ml$/, '');
      return !only.length || only.some((o) => stem === o || stem.startsWith(`${o}-`));
    });
  return stems.map((f) => {
    try {
      return readScenario(join(dir, f));
    } catch (error) {
      return { id: f.replace(/\.ya?ml$/, ''), invalid: (error as Error).message };
    }
  });
}
