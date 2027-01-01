/**
 * The playground's property repair (HAO-1855, part playground-property-flow): the links a party was
 * sent read as pages, the handyman's steps, the household's timeline, and Play whole repair, which runs
 * the ten steps of the plan card in order and stops at the first that fails.
 */
import { createHash } from 'node:crypto';
import { landlordRecapTokenOf, landlordTokenOf, tenantPickTokenOf } from '@handy-os/contracts';
import { isMemoryObjectStore } from '@handy-os/money';
import { confirmJobFile, completeJob, prepareJobFile, reportProgress } from '@handy-os/orchestration';
import type { BenchWriter } from './household';

/** A page a message links to, and the address the bench opens it at (the short price link opens the quote page). */
export interface PageLink {
  kind: 'price' | 'days' | 'recap' | 'homes';
  label: string;
  /** The link as the message carried it. */
  sent: string;
  /** The address of the real page, on the bench's own origin. */
  page: string;
}

const KINDS = {
  price: 'Open price page',
  days: 'Open day-pick page',
  recap: 'Open visit recap',
  homes: 'Open homes',
} as const;

/** Every page link in a message, read from its path alone: the host a link names is never followed. */
export function linksIn(body: string): PageLink[] {
  const found: PageLink[] = [];
  for (const raw of body.match(/https?:\/\/[^\s<>)"]+/g) ?? []) {
    const sent = raw.replace(/[.,;:!?]+$/, '');
    const path = new URL(sent).pathname;
    const price = /^\/q\/([A-Za-z0-9_-]{30,})\/?$/.exec(path)?.[1];
    const kind: PageLink['kind'] | null = price
      ? 'price'
      : tenantPickTokenOf(path)
        ? 'days'
        : landlordRecapTokenOf(path)
          ? 'recap'
          : landlordTokenOf(path)
            ? 'homes'
            : null;
    if (kind) found.push({ kind, label: KINDS[kind], sent, page: price ? `/quote/${price}` : path });
  }
  return found;
}

/** The landlord's own pages, opened signed in: homes, one home and visits. */
export function landlordPages(propertyId: string | null): { label: string; page: string }[] {
  return [
    { label: 'Homes', page: '/my-homes/homes' },
    ...(propertyId ? [{ label: 'A home', page: `/my-homes/homes/${propertyId}` }] : []),
    { label: 'Visits', page: '/my-homes/visits' },
  ];
}

/** The credential the stub sign-in knows a household's landlord by. */
export const loginOf = (phone: string) => `landlord-${phone.replace(/\D/g, '')}`;

const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  ),
);

export type HandymanStep = 'on_my_way' | 'arrived' | 'done';
type Reach = Parameters<typeof reportProgress>;
export interface HandymanDeps {
  db: Reach[0];
  business: Reach[1];
  notices: NonNullable<Reach[3]>;
  store: Parameters<typeof completeJob>[3];
  admin: <T>(sql: string, params: unknown[]) => Promise<T[]>;
}

/** The job a household number is on, as tenant or landlord: the newest. */
export async function jobOf(deps: Pick<HandymanDeps, 'admin' | 'business'>, phone: string) {
  const [job] = await deps.admin<{ id: string }>(
    `select j.id from jobs j join party_identifiers pi
       on pi.business_id = j.business_id and pi.party_id in (j.tenant_party_id, j.customer_party_id)
      and pi.kind = 'phone_e164' and pi.value = $2
      where j.business_id = $1 order by j.created_at desc limit 1`,
    [deps.business.businessId, phone],
  );
  return job?.id ?? null;
}

/**
 * The handyman's tap on the booked job, through the services his app calls. Done first photographs
 * each task before and after, as the job needs, then finishes it.
 */
export async function handymanStep(deps: HandymanDeps, jobId: string, step: HandymanStep): Promise<string> {
  const [booked] = await deps.admin<{ id: string }>(
    "select contractor_party_id as id from bookings where business_id = $1 and job_id = $2 and status = 'confirmed' and not offer_hold limit 1",
    [deps.business.businessId, jobId],
  );
  if (!booked) throw new Error('the job has no booked handyman yet');
  const byPartyId = booked.id;
  if (step !== 'done') {
    await reportProgress(deps.db, deps.business, { jobId, byPartyId, step }, deps.notices);
    return step === 'on_my_way' ? 'on the way' : 'arrived';
  }
  const tasks = await deps.admin<{ id: string }>(
    "select id from tasks where business_id = $1 and job_id = $2 and status <> 'cancelled'",
    [deps.business.businessId, jobId],
  );
  for (const task of tasks)
    for (const kind of ['before', 'after'] as const) {
      const prepared = await prepareJobFile(
        deps.db,
        deps.business,
        {
          jobId,
          byPartyId,
          kind,
          taskId: task.id,
          contentType: 'image/png',
          byteLength: PNG.byteLength,
          sha256: createHash('sha256').update(PNG).digest('hex'),
        },
        deps.store,
      );
      if ('durability' in prepared) continue;
      if (!isMemoryObjectStore(deps.store)) throw new Error('the playground keeps photos in memory');
      await deps.store.receive(prepared.url.slice('/object-uploads/'.length), PNG, 'image/png');
      await confirmJobFile(
        deps.db,
        deps.business,
        { jobId, byPartyId, documentId: prepared.documentId },
        deps.store,
      );
    }
  await completeJob(
    deps.db,
    deps.business,
    {
      jobId,
      byPartyId,
      verdict: null,
      reason: null,
      signature: null,
      nothingToReport: true,
      snags: null,
      extras: null,
      accessNotes: null,
    },
    deps.store,
    deps.notices,
  );
  return 'done';
}

/** The changes to a job the timeline draws beside the messages. */
const STORY = {
  'payment.received': 'Payment taken',
  'booking.confirmed': 'Day booked',
  'job.progress_reported': 'Handyman tapped a step',
  'job.completed': 'Handyman finished',
} as const;

export interface TimelineEntry {
  at: string;
  kind: 'message' | 'payment' | 'booking' | 'step';
  who: string;
  text: string;
}

/** The household's one timeline: what the record changed on the job and every message, each party's own, oldest first. */
export async function householdTimeline(
  deps: Pick<HandymanDeps, 'admin' | 'business'>,
  jobId: string | null,
  writers: BenchWriter[],
  messages: { at: string; phone: string; from: 'customer' | 'handy'; body: string }[],
): Promise<TimelineEntry[]> {
  const said: TimelineEntry[] = messages.flatMap((m) => {
    const role = writers.find((w) => w.phone === m.phone)?.role;
    return role
      ? [
          {
            at: m.at,
            kind: 'message' as const,
            who: m.from === 'handy' ? `Handy to ${role}` : role,
            text: m.body,
          },
        ]
      : [];
  });
  const changed = jobId
    ? await deps.admin<{ at: Date; type: keyof typeof STORY; payload: { step?: string } }>(
        'select occurred_at as at, type, payload from events where business_id = $1 and job_id = $2 and type = any($3) order by seq',
        [deps.business.businessId, jobId, Object.keys(STORY)],
      )
    : [];
  const kindOf = (type: string): TimelineEntry['kind'] =>
    type.startsWith('payment') ? 'payment' : type.startsWith('booking') ? 'booking' : 'step';
  return [
    ...said,
    ...changed.map((e) => ({
      at: new Date(e.at).toISOString(),
      kind: kindOf(e.type),
      who: 'record',
      text: `${STORY[e.type]}${e.payload?.step ? `: ${e.payload.step}` : ''}`,
    })),
  ].sort((a, b) => a.at.localeCompare(b.at));
}

/** The ten steps of Play whole repair, in order (the plan card's flow). */
export const REPAIR_STEPS = [
  ['report', 'The tenant reports the fault and Handy answers them'],
  ['days', 'The tenant gives the days they are in'],
  ['price_sent', "The price link reaches the landlord's thread"],
  ['price_page', "The landlord's price page loads"],
  ['approve', 'The landlord approves with the saved card, or pays on the fake card'],
  ['booked', "One of the tenant's days is booked and the payment recorded"],
  ['told', 'The tenant and the landlord are each told'],
  ['on_the_way', 'The handyman is on the way, and the tenant is told'],
  ['arrived', 'The handyman has arrived, and the tenant is told'],
  [
    'done',
    'The handyman is done: the tenant is asked how it went, and the landlord is asked to confirm the work',
  ],
] as const;
export type RepairStepId = (typeof REPAIR_STEPS)[number][0];
export interface StepResult {
  id: RepairStepId;
  label: string;
  ok: boolean;
  detail: string;
}

/** What Play whole repair needs of the running bench; the server supplies each. */
export interface RepairDeps {
  /** The tenant's own words at each of the two turns, and the scripted desk's reply for each. */
  say(turn: 1 | 2): Promise<void>;
  /** Waits until a number has been sent at least `n` messages and, if asked, `until` holds of them; throws after a while. */
  sentTo(phone: string, n: number, until?: (bodies: string[]) => boolean): Promise<string[]>;
  tenant: BenchWriter;
  landlord: BenchWriter;
  /** Loads the page at this address as the browser would; returns the status. */
  open(path: string): Promise<number>;
  /** The landlord approves or pays on the price page's own routes, and returns what the booking says. */
  approve(priceLink: PageLink): Promise<string>;
  booking(): Promise<{ booked: boolean; paid: boolean }>;
  step(step: HandymanStep): Promise<string>;
}

const BOOKED = /\b(?:booked (?:with|for)|(?:has|have) booked)\b/i;
const WORDS = {
  on_my_way: /on the way/i,
  arrived: /has arrived/i,
} as const;

/** Runs each step in order and stops at the first that fails or throws, naming it. */
export async function playRepair(deps: RepairDeps): Promise<StepResult[]> {
  const results: StepResult[] = [];
  let price: PageLink | undefined;
  let approved = '';
  // A landlord's thread carries every tenant's repair, so only what arrives from here on counts.
  const before = new Map<string, number>();
  for (const who of [deps.tenant, deps.landlord])
    before.set(who.phone, (await deps.sentTo(who.phone, 0)).length);
  const fresh = (phone: string, bodies: string[]) => bodies.slice(before.get(phone) ?? 0);
  /** Waits for a message to a party that says `words`; a miss names what the thread holds instead. */
  const told = async (who: BenchWriter, words: RegExp) => {
    const bodies = await deps
      .sentTo(who.phone, 0, (b) => fresh(who.phone, b).some((m) => words.test(m)))
      .catch(() => null);
    if (!bodies)
      throw new Error(
        `no message to the ${who.role} says ${words}; their thread has ${fresh(
          who.phone,
          await deps.sentTo(who.phone, 0),
        )
          .map((m) => `"${m.slice(0, 60)}"`)
          .join(', ')}`,
      );
  };
  const both = async (words: RegExp) => {
    await told(deps.tenant, words);
    await told(deps.landlord, words);
    return 'both told';
  };
  const check: Record<RepairStepId, () => Promise<string>> = {
    report: async () => {
      await deps.say(1);
      await deps.sentTo(deps.tenant.phone, 1);
      return 'Handy replied';
    },
    days: async () => {
      await deps.say(2);
      await deps.sentTo(deps.tenant.phone, 2);
      return 'Handy replied';
    },
    price_sent: async () => {
      await told(deps.landlord, /\/q\//);
      price = fresh(deps.landlord.phone, await deps.sentTo(deps.landlord.phone, 0))
        .flatMap(linksIn)
        .find((l) => l.kind === 'price');
      return price!.sent;
    },
    price_page: async () => {
      const status = await deps.open(price!.page);
      if (status !== 200) throw new Error(`the price page answered ${status}`);
      return price!.page;
    },
    approve: async () => {
      approved = await deps.approve(price!);
      return approved;
    },
    booked: async () => {
      // The booking is written by the worker after the price page answers, so it arrives a moment later.
      let b = await deps.booking();
      for (let i = 0; i < 150 && !b.booked; i++) {
        await new Promise((r) => setTimeout(r, 200));
        b = await deps.booking();
      }
      if (!b.booked) throw new Error('no day is booked');
      // A plan's saved card is charged on the plan's own bill, so only a fake-card payment leaves a payment here.
      if (/^paid/.test(approved) && !b.paid) throw new Error('no payment is recorded');
      return b.paid ? 'booked and paid' : 'booked';
    },
    told: () => both(BOOKED),
    on_the_way: async () => {
      await deps.step('on_my_way');
      await told(deps.tenant, WORDS.on_my_way);
      return 'the tenant was told';
    },
    arrived: async () => {
      await deps.step('arrived');
      await told(deps.tenant, WORDS.arrived);
      return 'the tenant was told';
    },
    done: async () => {
      await deps.step('done');
      await told(deps.tenant, /has finished/i);
      await told(deps.landlord, /repair .* is finished|is finished\. See the photos/i);
      return 'the tenant was asked how it went and the landlord was asked to confirm the work';
    },
  };
  for (const [id, label] of REPAIR_STEPS) {
    try {
      results.push({ id, label, ok: true, detail: await check[id]() });
    } catch (error) {
      results.push({ id, label, ok: false, detail: error instanceof Error ? error.message : String(error) });
      break;
    }
  }
  return results;
}
