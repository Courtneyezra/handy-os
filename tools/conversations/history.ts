/**
 * What a scenario's customer already has on record before its first turn (`setup` in ./SCHEMA.md):
 * an open case, a quote drafted, sent or expired, a booked or finished job, a job the handyman holds,
 * an old marketing stop, a diary with few free days. Each is built the way the product builds it, on
 * the same database, before the scenario's clock: the earlier messages arrive through the webhook and
 * the desk with scripted models (no spend), the quote is drafted through the one price writer, and
 * the handyman's, Ben's and the customer's steps go through the API and the quote page. Nothing is
 * written past a service.
 */
import { randomUUID, createHash } from 'node:crypto';
import {
  CASE_ROUTER_SYSTEM,
  EXTRACTION_SYSTEM,
  QUOTE_AGENT_SYSTEM,
  emptyRecord,
  type ModelClient,
} from '@handy-os/agents';
import { FakeModelClient, composerWrites, routerReading } from '@handy-os/agents/testing';
import { PAYMENT_SIGNATURE_HEADER } from '@handy-os/api';
import { setConversationControl } from '@handy-os/comms';
import { BEN, holdItem, loadCaseFile, missingFor, saveCaseFile } from '@handy-os/desk';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  GATE_TAXONOMY,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
  partyActor,
  systemActor,
  type JobCategory,
} from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import { requiredFields } from '@handy-os/domain';
import type { RealPostgres, SeededBusiness } from '@handy-os/db/testing';
import { addIdentifier, createParty, recordOptOut } from '@handy-os/identity';
import type { createFakePaymentProvider, memoryObjectStore } from '@handy-os/money';
import { releaseHeldPrice, sendHandyPrice, setQuotingSetting } from '@handy-os/quoting';
import { createFakeModel, draftTestQuote } from '@handy-os/quoting/testing';
import { assignLead } from '@handy-os/orchestration';
import { addDays, setTypedDay } from '@handy-os/scheduling';
import { z } from 'zod';
import { leadScript, leadSend } from '../v1/scripted-production';
import { caseReading } from './fake';
import type { Scenario } from './scenario';

const SEED = systemActor('conversations-seed');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** One entry of `setup.open_cases`, as the drafted scenarios write them. */
export const OpenCase = z.object({
  kind: z.enum(['case', 'quote', 'job']),
  stage: z.string().optional(),
  state: z.string().optional(),
  job: z.string().optional(),
  postcode: z.string().optional(),
  last_desk_message: z.string().optional(),
  unanswered: z.string().optional(),
  asked: z.string().optional(),
  lines: z
    .array(z.object({ title: z.string(), detail: z.string().optional(), price: z.string() }))
    .optional(),
  opened: z.boolean().optional(),
  reissued: z.number().optional(),
  date: z.string().optional(),
  deposit_paid: z.boolean().optional(),
  handyman: z.string().optional(),
  invoice: z.string().optional(),
});
export type OpenCase = z.infer<typeof OpenCase>;

const Consent = z.object({ marketing: z.literal('opted_out'), since: z.string() });
const Diary = z.object({ free: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)) });
export const WebForm = z.object({ postcode: z.string().optional(), message: z.string().min(1) });

/** What the setup asks for that this module cannot build; empty when it can build all of it. */
export function unbuildable(s: Scenario): string[] {
  const why: string[] = [];
  for (const [i, c] of s.setup.open_cases.entries()) {
    const read = OpenCase.safeParse(c);
    if (!read.success) {
      why.push(`open_cases.${i} is not a case, quote or job this runner knows`);
      continue;
    }
    const known =
      read.data.kind === 'case'
        ? true
        : read.data.kind === 'quote'
          ? ['sent', 'expired'].includes(read.data.state ?? '')
          : ['booked', 'done'].includes(read.data.state ?? '');
    if (!known) why.push(`open_cases.${i}: a ${read.data.kind} that is ${read.data.state ?? 'unstated'}`);
  }
  if (s.setup.open_cases.length > 1) why.push('more than one prior case');
  if (
    s.setup.handyman_claimed &&
    !s.setup.open_cases.some((c) => {
      const kind = OpenCase.safeParse(c).data?.kind;
      return kind === 'job' || kind === 'quote';
    })
  )
    why.push('a claimed handyman with no accepted job or quote to claim');
  if (s.setup.consent !== undefined && !Consent.safeParse(s.setup.consent).success)
    why.push('a consent other than an old marketing stop');
  if (s.setup.diary !== undefined && !Diary.safeParse(s.setup.diary).success)
    why.push('a diary other than free days');
  if (s.setup.form !== undefined && !WebForm.safeParse(s.setup.form).success)
    why.push('a form with no message');
  return why;
}

/** When the history must start: early enough for everything the setup puts on record before the clock. */
export function historyStart(s: Scenario): number {
  const at = Date.parse(s.setup.clock);
  const c = s.setup.open_cases[0] ? OpenCase.parse(s.setup.open_cases[0]) : null;
  const starts = [at];
  if (s.setup.consent) starts.push(Date.parse(`${Consent.parse(s.setup.consent).since}T10:00:00Z`));
  if (c?.asked) starts.push(Date.parse(c.asked));
  if (c?.kind === 'case') starts.push(at - DAY);
  if (c?.kind === 'quote') starts.push(c.state === 'expired' ? at - 60 * DAY : at - 2 * DAY);
  if (c?.kind === 'job') starts.push(c.state === 'done' ? at - 30 * DAY : at - DAY);
  // An hour's margin for the enquiry that comes before each of these.
  return Math.min(...starts) - (starts.length > 1 ? HOUR : 0);
}

/** A job category for a line, read from its words: what the matcher and the engine price it under. */
export function categoryOf(words: string, fallback = ''): JobCategory {
  const rules: [RegExp, JobCategory][] = [
    [/\btv\b|television/i, 'tv_mounting'],
    [/\block\b|\blocks\b/i, 'lock_change'],
    [/\bdoors?\b/i, 'door_fitting'],
    [/\btap\b|mixer|plumb|leak|toilet|sink/i, 'plumbing_minor'],
    [/grout|tile|tiling/i, 'tiling'],
    [/gutter|downpipe/i, 'guttering'],
    [/fence|panel/i, 'fencing'],
    [/deck/i, 'carpentry'],
    [/shel(f|ves)/i, 'shelving'],
    [/wardrobe|flat.?pack|assembl/i, 'flat_pack'],
    [/reseal|sealant|silicone/i, 'silicone_sealant'],
    [/worktop|kitchen/i, 'kitchen_fitting'],
    [/paint/i, 'painting'],
    [/plaster|hole/i, 'plastering'],
    [/shed|roof felt/i, 'carpentry'],
  ];
  return (
    rules.find(([re]) => re.test(words))?.[1] ??
    rules.find(([re]) => re.test(fallback))?.[1] ??
    'general_fixing'
  );
}

const pence = (price: string) => Math.round(Number(price.replace(/[£,\s]/g, '')) * 100);

/** The scripted models the seed runs the desk on: the lead says and records what the step tells it. */
export interface SeedStep {
  /** The lead agent's tool calls on the customer's message. */
  lead: { name: string; input: Record<string, unknown> }[];
  /** The work, as the quote agent drafts it and the job list reads it. */
  lines: { title: string; category: JobCategory; hours: number }[];
  job: string;
  postcode: string | null;
}

export function seedClient(step: () => SeedStep): ModelClient {
  const quoting = createFakeModel();
  const said = (value: unknown) => ({ value, basis: 'said', message: 1 });
  const fake = new FakeModelClient({
    router: (call) => (call.system === CASE_ROUTER_SYSTEM ? caseReading(call.user) : routerReading()),
    lead: leadScript((opening) => {
      const tools = step().lead;
      // Moving to ready, the questions the customer has now answered are marked settled first (the
      // lead's own rule): their ids are the ones the case lists as not answered yet.
      const open = [
        ...(/questions the customer has not answered yet: (.*)/.exec(opening)?.[1] ?? '').matchAll(
          /\b(q\d+\.\d+) \(/g,
        ),
      ].map((m) => m[1]!);
      return tools.some((t) => t.name === 'transition') && open.length
        ? [{ name: 'update_brief', input: { category: null, fields: [], settled_questions: open } }, ...tools]
        : tools;
    }),
    composer: () => composerWrites('Thanks.'),
    specialist: (call) => {
      const s = step();
      if (call.system === EXTRACTION_SYSTEM) {
        if (call.user.startsWith('Choose the job category')) return { category: 'odd_jobs' };
        return {
          statements: [{ message: 1, fact: s.job, kind: 'job_detail', recorded_as: 'job_type' }],
          fields: [
            { key: 'job_type', ...said(s.job) },
            { key: 'customer_supplies_materials', ...said('no') },
            ...(s.postcode ? [{ key: 'postcode', ...said(s.postcode) }] : []),
          ],
          flags: [],
          counts: [],
          terms: [],
        };
      }
      if (call.user.startsWith('Customer:'))
        return {
          lines: s.lines.map((l) => ({
            title: l.title,
            category: l.category,
            qty: 1,
            detail: null,
            assumptions: [],
            notIncluded: [],
          })),
          missing: [],
        };
      if (call.system.startsWith(QUOTE_AGENT_SYSTEM))
        return {
          lines: s.lines.map((l) => ({
            line_key: null,
            description: l.title,
            hours: l.hours,
            materials: [],
            confidence: 0.8,
            assumptions: [],
            category: l.category,
            not_included: [],
            scope_steps: ['Do the work', 'Clear away'],
          })),
          open_questions: [],
          no_catalogue_match: [],
          explanation: s.job,
          headline: s.job,
          job_top_line: s.job,
        };
      return { category: null };
    },
  });
  return {
    async structured(call) {
      // Quoting's own fake answers the engine's requests, read with the schema they asked for.
      if (
        call.role === 'specialist' &&
        !call.system.startsWith(QUOTE_AGENT_SYSTEM) &&
        call.system !== EXTRACTION_SYSTEM &&
        !call.user.startsWith('Customer:')
      )
        for (const task of ['price_lines', 'polish_description', 'proposal_summary'] as const) {
          const candidate = await quoting.structured({
            task,
            system: call.system,
            user: call.user,
            schema: call.schema,
            maxTokens: call.maxTokens ?? 4000,
            temperature: 0,
          });
          const fit = call.schema.safeParse(candidate);
          if (fit.success)
            return {
              output: fit.data,
              record: emptyRecord(call.role, call.model, call.effort, 0),
              refused: false,
              error: null,
            };
        }
      return fake.structured(call);
    },
    step: (call) => fake.step(call),
  };
}

/** What the harness lends the seed: its database, clock, webhook, API and the scripted lead's next step. */
export interface SeedKit {
  scenario: Scenario;
  business: SeededBusiness;
  db: Database;
  admin: RealPostgres['admin'];
  photos: ReturnType<typeof memoryObjectStore>;
  payments: ReturnType<typeof createFakePaymentProvider>;
  paymentSecret: string;
  now(): Date;
  /** Move the clock forward to this time. */
  moveTo(ms: number): void;
  /** The customer sends a WhatsApp message, and the desk and the queue answer it. */
  customerSays(text: string): Promise<void>;
  /** The customer submits the website's enquiry form, and the desk and the queue answer it. */
  formSubmitted(form: z.infer<typeof WebForm>): Promise<void>;
  settle(): Promise<void>;
  request(path: string, init?: RequestInit): Promise<Response>;
  partyId(): string | null;
  setStep(step: SeedStep): void;
  /** Say what was seeded, for the report. */
  note(line: string): void;
}

async function ok(res: Response, what: string): Promise<unknown> {
  if (!res.ok) throw new Error(`seeding: ${what} answered ${res.status}: ${await res.text()}`);
  return res.json();
}

/**
 * A question still waiting for Ben from before a flag became only a note. No turn raises
 * this hold now, and the sweep keeps one whose customer is still unanswered for Ben to answer, so the
 * history writes it as the earlier desk did.
 */
async function holdAsBefore(kit: SeedKit, asked: string): Promise<void> {
  const { business } = kit;
  const [row] = await kit.admin<{ id: string }>(
    'select id from case_files where business_id=$1 and party_id=$2 order by created_at desc limit 1',
    [business.businessId, kit.partyId()],
  );
  if (!row) throw new Error('seeding: the question opened no case file');
  await withBusiness(kit.db, business, async (scope) => {
    const stored = (await loadCaseFile(scope, row.id))!;
    const held = holdItem(
      stored.file,
      {
        asked,
        reason: 'question_for_ben: A question for Ben to answer',
        approver: BEN,
        missing: missingFor('lead_flag'),
        turnId: stored.file.turns.find((turn) => turn.direction === 'inbound')!.id,
      },
      { now: kit.now },
    );
    if (!held.ok) throw new Error(`seeding: the question was not held: ${held.reason}`);
    await saveCaseFile(scope, stored, { by: SEED, now: kit.now() });
  });
}

/** Build everything the scenario's setup puts on record, ending at the scenario's own clock. */
export async function seedHistory(kit: SeedKit): Promise<void> {
  const { scenario: s, business } = kit;
  const at = Date.parse(s.setup.clock);
  const as = (who: 'handyman' | 'operator') => ({
    authorization: `Bearer ${who}`,
    [BUSINESS_HEADER]: business.businessId,
    'content-type': 'application/json',
  });
  const api = async (
    key: keyof typeof API_ROUTES,
    who: 'handyman' | 'operator',
    ids: Record<string, string>,
    body?: unknown,
  ) => {
    let path: string = API_ROUTES[key].path;
    for (const [name, value] of Object.entries(ids)) path = path.replace(`:${name}`, value);
    return ok(
      await kit.request(path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: as(who),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      key,
    );
  };

  // ---- the diary: only the free days the scenario names are offered ----------------------------
  if (s.setup.diary !== undefined) {
    const { free } = Diary.parse(s.setup.diary);
    await withBusiness(kit.db, business, async (scope) => {
      const first = new Date(at).toISOString().slice(0, 10);
      for (let i = 0; i < 42; i++) {
        const day = addDays(first, i);
        await setTypedDay(
          scope,
          { partyId: business.parties.contractor, day, isAvailable: free.includes(day), by: SEED },
          kit.now(),
        );
      }
    });
    kit.note(`diary: only ${free.join(', ')} free`);
  }

  // ---- an old marketing stop on the customer's number --------------------------------------------
  if (s.setup.consent !== undefined) {
    const { since } = Consent.parse(s.setup.consent);
    kit.moveTo(Date.parse(`${since}T10:00:00Z`));
    await withBusiness(kit.db, business, async (scope) => {
      const partyId = await createParty(scope, {
        displayName: s.setup.customer.name,
        createdFrom: 'staff',
        by: SEED,
      });
      const identifierId = await addIdentifier(scope, {
        partyId,
        address: { kind: 'phone_e164', value: s.setup.customer.phone },
        source: 'staff',
        by: SEED,
      });
      await recordOptOut(scope, { identifierId, partyId, scope: 'marketing', channel: 'sms', by: SEED });
    });
    kit.note(`a marketing opt-out on the customer's number since ${since}`);
  }

  const raw = s.setup.open_cases[0];
  if (raw === undefined) return;
  const c = OpenCase.parse(raw);
  const job = c.job ?? c.unanswered ?? 'a small job';
  const lines = (c.lines ?? [{ title: job[0]!.toUpperCase() + job.slice(1), price: '' }]).map((l) => ({
    title: l.title,
    detail: l.detail,
    category: categoryOf(`${l.title} ${l.detail ?? ''}`, job),
    pricePence: l.price ? pence(l.price) : null,
  }));
  const said = (value: unknown) => ({ value, confidence: 0.95, evidence_message: 1 });
  // What each listed job's own kind of work needs before the case is ready (the gate's
  // `requiredFields`), in invented words: the seeded quote is priced from the scenario, not these.
  const scopedFields = Object.fromEntries(
    requiredFields(GATE_TAXONOMY, {
      category: 'odd_jobs',
      fields: { job_type: { value: job, confidence: 1 } },
    })
      .filter((f) => !['job_type', 'customer_supplies_materials'].includes(f.key))
      .map((f) => [f.key, said(f.values?.[0] ?? 'as the customer described')]),
  );
  // The lead's seeded replies speak as "we" (ruling 269): one in the first person is refused and
  // held for Ben, so the customer's file would carry holds before the first turn (sweep s016, s047).
  const step = (lead: SeedStep['lead']): SeedStep => ({
    lead,
    job,
    postcode: c.postcode ?? null,
    lines: lines.map((l) => ({
      title: l.title,
      category: l.category,
      hours: Math.max(0.5, Math.round(((l.pricePence ?? 9000) / 4500) * 2) / 2),
    })),
  });
  // A job the customer books needs the address it is at: an invented one, in the customer's words.
  const address =
    c.kind === 'job' && c.postcode
      ? { line1: '12 Example Street', town: 'Nottingham', postcode: c.postcode }
      : null;
  const brief = (ready: boolean) => [
    {
      name: 'update_brief',
      input: {
        category: 'odd_jobs',
        fields: {
          job_type: said(job),
          ...(ready ? { customer_supplies_materials: said('no'), ...scopedFields } : {}),
          ...(c.postcode ? { postcode: said(c.postcode) } : {}),
        },
        ...(address ? { service_address: said(address) } : {}),
      },
    },
  ];
  const enquiry =
    c.unanswered ??
    `Hi, can I get a quote please? ${job}.${address ? ` I'm at ${address.line1}, ${address.town}, ${address.postcode}.` : c.postcode ? ` I'm at ${c.postcode}.` : ''}`;

  // ---- a case still being scoped --------------------------------------------------------------
  if (c.kind === 'case') {
    kit.moveTo(c.asked ? Date.parse(c.asked) : at - DAY);
    kit.setStep(
      step(
        c.unanswered
          ? [
              {
                name: 'flag_human',
                input: { reason: 'question_for_ben', note: 'A question for Ben to answer' },
              },
            ]
          : [...brief(false), leadSend(c.last_desk_message ?? 'We can help with that.')],
      ),
    );
    await kit.customerSays(enquiry);
    if (c.unanswered) await holdAsBefore(kit, c.unanswered);
    kit.note(
      c.unanswered
        ? `an unanswered question held for Ben since ${new Date(kit.now()).toISOString()}`
        : `a case in scoping: "${job}"${c.postcode ? ` at ${c.postcode}` : ''}`,
    );
    kit.moveTo(at);
    return;
  }

  // ---- a quote: the enquiry made ready, drafted by the real lane, then priced to the scenario ---
  const sentAt =
    c.kind === 'quote'
      ? c.state === 'expired'
        ? at - 60 * DAY
        : at - 2 * DAY
      : c.state === 'done'
        ? at - 30 * DAY
        : at - DAY;
  // The enquiry, its brief recorded; then the quote at the scenario's prices, drafted before the
  // case is ready so the lane finds it standing; then the customer's next message makes it ready, and the property, the job's place and the offer follow as they do for any enquiry.
  kit.moveTo(sentAt - 10 * 60_000);
  // The brief completes on the turn that makes it ready: since code moves a scoped case to ready
  // itself (gap 1), a complete brief here would draft before the quote at the scenario's prices.
  kit.setStep(step([...brief(false), leadSend('We can get that priced up for you.')]));
  await kit.customerSays(enquiry);
  const partyId = kit.partyId()!;
  const [jobRow] = await kit.admin<{ id: string }>(
    'select id from jobs where business_id=$1 and customer_party_id=$2 order by created_at desc limit 1',
    [business.businessId, partyId],
  );
  if (!jobRow) throw new Error('seeding: the enquiry opened no job');
  const jobId = jobRow.id;
  const priced = lines.every((l) => l.pricePence !== null);
  if (priced) {
    // The quote agent prices from the hours it reads at the price card, which cannot come to every
    // price a scenario names. While this history is seeded the business drafts with the engine,
    // which keeps the draft that stands; the quote agent is its drafter again before the first turn.
    await withBusiness(kit.db, business, (scope) =>
      setQuotingSetting(scope, 'quoting.drafter', 'engine', SEED),
    );
    const drafted = await withBusiness(kit.db, business, (scope) =>
      draftTestQuote(
        scope,
        jobId,
        lines.map((l) => ({ title: l.title, category: l.category, pricePence: l.pricePence! })),
        kit.now(),
      ),
    );
    if (drafted.amountsPence.some((a, i) => a !== lines[i]!.pricePence))
      kit.note(
        `the engine could not price every line exactly: drafted at ${drafted.amountsPence.map((p) => `£${(p / 100).toFixed(2)}`).join(', ')}`,
      );
  }
  kit.setStep(
    step([
      ...brief(true),
      { name: 'transition', input: { to_stage: 'ready' } },
      leadSend("That's everything we need for your price."),
    ]),
  );
  await kit.customerSays("That's everything, thanks.");
  if (priced) {
    await withBusiness(kit.db, business, (scope) =>
      setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', SEED),
    );
  }
  const [version] = await kit.admin<{ id: string }>(
    `select v.id from quote_versions v join quotes q on q.business_id=v.business_id and q.id=v.quote_id
      where q.business_id=$1 and q.job_id=$2 order by v.version_no desc limit 1`,
    [business.businessId, jobId],
  );
  if (!version) throw new Error('seeding: no quote was drafted');
  if (priced) {
    const amounts = await kit.admin<{ amount: number }>(
      'select (labour_pence + materials_pence + adjustment_pence)::int as amount from quote_lines where business_id=$1 and quote_version_id=$2 order by position',
      [business.businessId, version.id],
    );
    if (amounts.length !== lines.length || amounts.some((a, i) => a.amount !== lines[i]!.pricePence))
      kit.note(
        `the quote standing is not at the scenario's prices: ${amounts.map((a) => `£${(a.amount / 100).toFixed(2)}`).join(', ')}`,
      );
  }
  const linesNote = lines
    .map((l) => `${l.title}${l.pricePence ? ` £${(l.pricePence / 100).toFixed(2)}` : ''}`)
    .join('; ');

  // ---- the handyman holds the job, and Handy's price goes to the customer ----------------------
  // The runner's handyman takes the job, as a claim makes him its lead. He approves nothing.
  const contractor = business.parties.contractor;
  const [held] = await kit.admin<{ contractor_party_id: string }>(
    `select contractor_party_id from assignments
      where business_id=$1 and job_id=$2 and role='lead' and released_at is null`,
    [business.businessId, jobId],
  );
  if (held && held.contractor_party_id !== contractor)
    throw new Error('seeding: the job is held by a handyman the runner has no login for');
  if (!held)
    await withBusiness(kit.db, business, (scope) =>
      assignLead(scope, { jobId, contractorPartyId: contractor, by: partyActor(contractor) }, kit.now()),
    );
  // `draftTestQuote` queues no send, so the scenario's prices go out here. A draft the quote agent
  // wrote has gone already, and this leaves it alone.
  await withBusiness(kit.db, business, (scope) => sendHandyPrice(scope, version.id, kit.now()));
  // A big or complex price waits for Ben's check, so the seeding passes it as he would.
  const [waiting] = await kit.admin<{ held: boolean }>(
    `select (status = 'draft' and pricing->'review' is not null and pricing->'review'->>'releasedAt' is null) as held
       from quote_versions where business_id=$1 and id=$2`,
    [business.businessId, version.id],
  );
  if (waiting?.held)
    await releaseHeldPrice(
      kit.db,
      business,
      { versionId: version.id, byPartyId: business.parties.operator },
      kit.now(),
    );
  await kit.settle();
  const [link] = await kit.admin<{ body: string }>(
    `select t.body from turns t join conversations v on v.business_id=t.business_id and v.id=t.conversation_id
      where t.business_id=$1 and v.party_id=$2 and t.direction='outbound' and t.body like '%/q/%'
      order by t.occurred_at desc limit 1`,
    [business.businessId, partyId],
  );
  const token = link && /\/q\/([A-Za-z0-9_-]+)/.exec(link.body)?.[1];
  if (!token) throw new Error('seeding: the quote link did not reach the customer');
  const page = (route: string, body?: unknown) =>
    kit.request(route.replace(':token', token), {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const settlePayment = async (reference: string) => {
    kit.payments.settlePayment(reference, kit.now());
    const webhook = kit.payments.webhookFor(reference, kit.paymentSecret, kit.now());
    await ok(
      await kit.request(`/webhooks/payments/${business.businessId}`, {
        method: 'POST',
        body: webhook.rawBody,
        headers: { [PAYMENT_SIGNATURE_HEADER]: webhook.signature },
      }),
      'payment webhook',
    );
    await kit.settle();
  };

  if (c.kind === 'quote') {
    if (c.state === 'expired') {
      // Opened then, so its price lock has run out by the scenario's clock.
      await ok(await page(QUOTE_PAGE_ROUTES.open, {}), 'the quote page');
      kit.moveTo(at);
      const view = QuotePageView.parse(await ok(await page(QUOTE_PAGE_ROUTES.view), 'the quote page'));
      if (view.state !== 'expired') kit.note(`the quote page reads ${view.state}, not expired`);
      kit.note(
        `a quote sent and opened ${Math.round((at - sentAt) / DAY)} days before, now expired: ${linesNote}`,
      );
    } else kit.note(`a quote sent: ${linesNote}`);
    if (!s.setup.handyman_claimed) await deskHolds(kit, partyId, jobId);
    kit.moveTo(at);
    return;
  }

  // ---- the customer books a day and pays the deposit on the quote page ---------------------------
  const view = QuotePageView.parse(await ok(await page(QUOTE_PAGE_ROUTES.open, {}), 'the quote page'));
  // Pick a Day: the full-price exact-date tier when the quote offers tiers (not Priority, which
  // carries a premium and starts inside the cancellation period), else the page's own dates.
  const pickADay = view.quote?.dateTiers.find(
    (t) => t.chooser === 'exact_date' && t.discountBps === 0 && t.premiumPence === undefined,
  );
  const offered = (pickADay?.days ?? view.dates).filter((d) => d.slots.length);
  const wanted = c.date ? offered.find((d) => d.day === c.date) : undefined;
  const fromClock = new Date(at).toISOString().slice(0, 10);
  const day =
    c.state === 'done' ? offered[0] : (wanted ?? offered.find((d) => d.day >= fromClock) ?? offered[0]);
  if (!day) throw new Error('seeding: the quote page offered no day to book');
  if (c.date && c.state !== 'done' && day.day !== c.date)
    kit.note(`${c.date} was not offered; booked ${day.day} instead`);
  const started = QuoteCheckoutStarted.parse(
    await ok(
      await page(QUOTE_PAGE_ROUTES.checkout, {
        day: day.day,
        slot: day.slots[0],
        paymentOption: 'deposit_then_balance',
        ...(pickADay ? { tier: pickADay.tier } : {}),
      }),
      'checkout',
    ),
  );
  await settlePayment(started.payUrl.split('/').at(-1)!);

  if (c.state === 'done') {
    // The visit: on his way, arrived, before and after photos of each task, done; then the customer
    // signs it off and pays the balance.
    kit.moveTo(Math.max(kit.now().getTime(), Date.parse(`${day.day}T09:30:00Z`)));
    await api('jobProgress', 'handyman', { jobId }, { step: 'on_my_way' });
    await api('jobProgress', 'handyman', { jobId }, { step: 'arrived' });
    const tasks = await kit.admin<{ id: string }>('select id from tasks where business_id=$1 and job_id=$2', [
      business.businessId,
      jobId,
    ]);
    const bytes = new TextEncoder().encode(`invented task photo ${randomUUID()}`);
    for (const task of tasks)
      for (const kind of ['before', 'after']) {
        const upload = API_ROUTES.jobFileUpload.response.parse(
          await api(
            'jobFileUpload',
            'handyman',
            { jobId },
            {
              kind,
              taskId: task.id,
              contentType: 'image/jpeg',
              byteLength: bytes.byteLength,
              sha256: createHash('sha256').update(bytes).digest('hex'),
            },
          ),
        );
        if (!('uploadUrl' in upload)) throw new Error('seeding: the task photo was not taken');
        await kit.photos.receive(new URL(upload.uploadUrl).pathname.split('/').at(-1)!, bytes, 'image/jpeg');
        await api('jobFileStored', 'handyman', { jobId, documentId: upload.documentId }, {});
      }
    await api('jobComplete', 'handyman', { jobId }, { verdict: 'happy', nothingToReport: true });
    await kit.settle();
    await ok(await page(QUOTE_PAGE_ROUTES.completion, { verdict: 'happy' }), 'the completion sign-off');
    await kit.settle();
    if (c.invoice === 'paid' || c.invoice === undefined) {
      const [invoice] = await kit.admin<{ balance_provider_reference: string | null }>(
        'select balance_provider_reference from invoices where business_id=$1 and job_id=$2',
        [business.businessId, jobId],
      );
      if (invoice?.balance_provider_reference) await settlePayment(invoice.balance_provider_reference);
    }
    kit.note(`a job done on ${day.day} and paid: ${linesNote}`);
  } else kit.note(`a job booked for ${day.day} with the deposit paid: ${linesNote}`);
  if (s.setup.handyman_claimed) kit.note('the handyman holds the conversation');
  else await deskHolds(kit, partyId, jobId);
  kit.moveTo(at);
}

/**
 * The scenario says the desk, not the handyman, answers this customer (`handyman_claimed: false`).
 * The build hands the conversation to the handyman when he accepts the job; the rulings keep a
 * quoted or booked customer with the desk, so the conversation goes back to it.
 */
async function deskHolds(kit: SeedKit, partyId: string, jobId: string): Promise<void> {
  const [conversation] = await kit.admin<{ id: string; control: string }>(
    'select id, control from conversations where business_id=$1 and party_id=$2 order by created_at limit 1',
    [kit.business.businessId, partyId],
  );
  if (!conversation || conversation.control === 'desk') return;
  await withBusiness(kit.db, kit.business, (scope) =>
    setConversationControl(scope, {
      conversationId: conversation.id,
      control: 'desk',
      by: SEED,
      at: kit.now(),
      jobId,
    }),
  );
  kit.note('the conversation is with the desk, not the handyman (handyman_claimed: false)');
}
