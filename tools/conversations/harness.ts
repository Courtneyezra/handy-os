/**
 * One play of a golden conversation through the production desk path, as the local messaging bench
 * runs it: a signed Twilio webhook into the real API, the worker's desk with the production flags
 * (case router, holding reply, lead agent), the queue's handlers (the quote agent among them), the
 * eleven guards and the one outbound gate, on a private real PostgreSQL with the production
 * migrations. Only the outside world is fake: Twilio send and media, Stripe, documents, object
 * storage, voice, the vision model (each photo's description comes from the scenario) and the clock,
 * which starts at the scenario's `setup.clock` and moves only as the conversation does.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DescribeCall, DescribeResult, ModelClient } from '@handy-os/agents';
import { createApp } from '@handy-os/api';
import { createTwilioCustomerMediaProvider } from '@handy-os/comms';
import {
  createFakeProviders,
  createFakeTranscriber,
  createFakeVoiceProvider,
  signTwilio,
} from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  DESK_INBOUND_TOPIC,
  JOB_CATEGORIES,
  systemActor,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type RealPostgres,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { CUSTOMER_TURN_QUIET_MS } from '@handy-os/desk';
import { JOURNEY_MEDIA_DIR } from '@handy-os/evals';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { createFakeDocumentStore, createFakePaymentProvider, memoryObjectStore } from '@handy-os/money';
import { configuredVroom, setContractorProfile } from '@handy-os/orchestration';
import { setStandingDay } from '@handy-os/scheduling';
import {
  createHandymanNotifier,
  createWorker,
  queueHandlers,
  workDeskQueue,
  PRODUCTION_DESK_FLAGS,
  type DeskWorkerDeps,
  type Worker,
} from '@handy-os/worker';
import type { Reply, TurnObservation } from './checks';
import type { Scenario, Turn } from './scenario';

type Media = { kind: 'photo' | 'video' | 'voice_note'; describe: string };

const ORIGIN = 'https://conversations.example.invalid';
const TWILIO_TOKEN = 'conversations-local-twilio-token';
const TWILIO_ACCOUNT = 'AC' + '0'.repeat(32);
const HANDYMAN_LOGIN = 'conversations_handyman';
/** The messages of a burst arrive this far apart: inside the quiet window, so the desk reads one burst. */
const BURST_GAP_MS = 2_000;
/** The customer's next turn starts this long after the last reply. */
const TURN_GAP_MS = 60_000;
/** A desk retry or a queued job due within this long is waited for; later ones are not part of the turn. */
const SETTLE_HORIZON_MS = 5 * 60_000;
const MAX_SETTLE_ROUNDS = 40;

/** The trusted postcode table the bench used; any other postcode is unplaced and goes to Ben, as production does without `HANDY_POSTCODE_LOCATIONS`. */
const POSTCODES: Record<string, { latitude: number; longitude: number }> = {
  'NG1 1AA': { latitude: 52.9536, longitude: -1.1505 },
  'NG7 2AB': { latitude: 52.9449, longitude: -1.1858 },
  'NG7 1AA': { latitude: 52.9531, longitude: -1.1827 },
  'NG5 1AA': { latitude: 52.987, longitude: -1.1563 },
  'NG2 6AA': { latitude: 52.9376, longitude: -1.1319 },
  'NG9 1AB': { latitude: 52.9257, longitude: -1.2185 },
};
const locatePostcode = (postcode: string) =>
  POSTCODES[postcode.toUpperCase().replace(/\s+/g, ' ').trim()] ?? null;

/** The licensed tap photograph, made unique per attachment so its description can be found again. */
const PHOTO = new Uint8Array(readFileSync(join(JOURNEY_MEDIA_DIR, 'dripping-tap.jpg')));
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const hex = (n: number) => randomBytes(n).toString('hex');

export interface TranscriptLine {
  at: string;
  from: 'customer' | 'ben' | 'handyman' | 'event';
  text: string;
}

export interface Play {
  /** Play one turn and observe what it produced. `next` is the turn after it, for `after_seconds`. Throws `UnplayableTurn`. */
  turn(
    turn: Turn,
    next?: Turn,
  ): Promise<{ observation: Omit<TurnObservation, 'judge'>; error: string | null }>;
  transcript: TranscriptLine[];
  close(): Promise<void>;
}

export async function openPlay(scenario: Scenario, client: ModelClient): Promise<Play> {
  let clock = Date.parse(scenario.setup.clock);
  const now = () => new Date(clock);
  const phone = scenario.setup.customer.phone;
  const database: RealPostgres = await realPostgres('handy_conversations');
  try {
    return await preparePlay(scenario, client, database, now, (ms) => (clock += ms), phone);
  } catch (error) {
    await database.close();
    throw error;
  }
}

async function preparePlay(
  scenario: Scenario,
  client: ModelClient,
  database: RealPostgres,
  now: () => Date,
  advance: (ms: number) => void,
  phone: string,
): Promise<Play> {
  const business: SeededBusiness = (await seedTestBusinesses(database.db)).first;
  const context = { businessId: business.businessId };
  // The seed's own outbox is fixture setup, not a customer action (as tools/v1/comms-baseline.ts).
  await database.admin(
    "update event_outbox set status='delivered', delivered_at=now() where business_id=$1",
    [business.businessId],
  );
  // The seed's handyman, given every job category as a skill (the matcher reads a quote's line
  // categories as the skills it needs), the staging demo handyman's Nottingham radius and weekday
  // hours, so a scoped enquiry is offered to someone who can approve its quote. These scenarios test
  // the messaging, not the matching.
  await withBusiness(database.db, context, async (scope) => {
    const by = systemActor('conversations');
    const partyId = business.parties.contractor;
    await setContractorProfile(
      scope,
      {
        partyId,
        skills: [...new Set(JOB_CATEGORIES.map((c) => c.replace(/_minor$/, '')))],
        base: { latitude: 52.9548, longitude: -1.1581 },
        radiusMiles: 30,
        by,
      },
      now(),
    );
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        { partyId, dayOfWeek, startTime: '09:00', endTime: '17:00', isActive: true, by },
        now(),
      );
    await linkLogin(scope, { partyId, provider: 'clerk', subject: HANDYMAN_LOGIN, by }, now());
  });

  // ---- the outside world: recorded, never reached ------------------------------------------------
  const providers = createFakeProviders(hex(3));
  const voice = createFakeVoiceProvider();
  const photos = memoryObjectStore({ durability: 'stored' });
  const documents = createFakeDocumentStore();
  const payments = createFakePaymentProvider({ now });
  const uploaded = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const descriptions = new Map<string, string>();
  const media = {
    store: photos,
    provider: createTwilioCustomerMediaProvider({
      accountSid: TWILIO_ACCOUNT,
      authToken: TWILIO_TOKEN,
      fetch: (async (input: string | URL | Request) => {
        const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
        const sid = /\/Media\/(ME[0-9a-f]{32})$/.exec(url.pathname)?.[1];
        const found = sid ? uploaded.get(sid) : undefined;
        if (url.origin !== 'https://api.twilio.com' || !found)
          return new Response('not found', { status: 404 });
        return new Response(found.bytes, { headers: { 'content-type': found.contentType } });
      }) as typeof fetch,
    }),
  };
  /** The vision model: what the scenario says each attachment shows. */
  const describe = async (call: DescribeCall): Promise<DescribeResult> => {
    const stored = await photos.get(call.path);
    const description = stored ? descriptions.get(sha(stored.bytes)) : undefined;
    return description
      ? { ok: true, description, confidence: 'high', model: 'scenario-vision', usage: null, durationMs: 0 }
      : { ok: false, reason: 'stored_media_unavailable' };
  };
  const bridge = { publicBaseUrl: ORIGIN, voice, providers, transcriber: createFakeTranscriber(null) };

  // ---- the API: the customer's webhook, and the handyman's routes --------------------------------
  const app = createApp({
    auth: {
      db: database.db,
      provider: createStubAuthProvider({
        handyman: {
          provider: 'clerk',
          subject: HANDYMAN_LOGIN,
          expiresAt: new Date(now().getTime() + 365 * 86_400_000),
        },
      }),
      clerkWebhookSigningSecret: null,
      now,
    },
    photos,
    payments,
    providers,
    notices: { providers, now },
    delivery: { providers, publicSiteOrigin: ORIGIN, now },
    calls: { voice, publicBaseUrl: ORIGIN },
    quotePage: {
      payments,
      documents,
      paymentWebhookSecretFor: () => null,
      publicBaseUrl: ORIGIN,
      webBaseUrl: ORIGIN,
      notices: { providers, now },
    },
    channels: {
      publicBaseUrl: ORIGIN,
      webBaseUrl: ORIGIN,
      secretsFor: (id) => (id === business.businessId ? { twilioAuthToken: TWILIO_TOKEN } : null),
      providersFor: () => providers,
      now,
    },
  });

  // ---- the worker: the desk as production runs it, and the queue's handlers ----------------------
  const errors: string[] = [];
  const deskDeps: DeskWorkerDeps = {
    providers,
    locatePostcode,
    media,
    desk: { client, scoping: { describe } },
    publicBaseUrl: ORIGIN,
    bridge,
    now,
    ...PRODUCTION_DESK_FLAGS,
    onError: (error, about) =>
      errors.push(`desk turn ${about.turnId} attempt ${about.attempts}: ${String(error)}`),
  };
  const worker: Worker = createWorker({
    db: database.db,
    clock: now,
    handlers: queueHandlers({
      db: database.db,
      communicationClient: client,
      notifier: createHandymanNotifier(database.db, providers),
      providers,
      payments,
      comms: { providers, now },
      invoicePdf: { documents, publicBaseUrl: ORIGIN },
      completionEvidence: documents,
      bridge,
      quoteAgent: { client, vroom: configuredVroom() },
    }),
    onError: (error) => errors.push(`queue: ${String(error)}`),
    onDead: (job) => errors.push(`queue job dead: ${job.type}: ${job.error}`),
  });

  const transcript: TranscriptLine[] = [];
  let partyId: string | null = null;
  let seenSends = 0;
  let seenCalls = 0;
  /** Inbound turns the desk passed to the handyman who holds the job. */
  const routedToHandyman = new Set<string>();

  /** Work the desk and the queue until nothing is due within the horizon, moving the clock to each next due item. */
  async function settle(): Promise<void> {
    for (let round = 0; round < MAX_SETTLE_ROUNDS; round++) {
      const pass = await workDeskQueue(database.db, context, deskDeps);
      for (const t of pass.turns)
        if (t.outcome.outcome === 'routed') for (const id of t.outcome.turnIds) routedToHandyman.add(id);
      const ran = await worker.runDue();
      const worked =
        pass.turns.some((t) => t.outcome.outcome !== 'waiting') || ran.done + ran.retried + ran.dead > 0;
      if (worked) continue;
      const [next] = await database.admin<{ due: Date | null }>(
        `select least(
           (select min(available_at) from event_outbox where business_id=$1 and topic=$2 and status='pending'),
           (select min(run_at) from queue.jobs where business_id=$1 and status='pending')
         ) as due`,
        [business.businessId, DESK_INBOUND_TOPIC],
      );
      const due = next?.due ? new Date(next.due).getTime() : null;
      if (due === null || due - now().getTime() > SETTLE_HORIZON_MS) return;
      advance(Math.max(1_000, due - now().getTime() + 1));
    }
    errors.push(`the desk and the queue were still busy after ${MAX_SETTLE_ROUNDS} rounds`);
  }

  async function twilio(fields: Record<string, string>): Promise<Response> {
    const path = `/webhooks/twilio/${business.businessId}/messages`;
    const body = new URLSearchParams(fields).toString();
    return app.request(`${ORIGIN}${path}`, {
      method: 'POST',
      body,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': signTwilio(TWILIO_TOKEN, `${ORIGIN}${path}`, body),
      },
    });
  }

  async function customerSends(text: string, attachments: Media[], channel: 'whatsapp' | 'sms') {
    const sid = `${attachments.length ? 'MM' : 'SM'}${hex(16)}`;
    const on = (address: string) => (channel === 'whatsapp' ? `whatsapp:${address}` : address);
    const fields: Record<string, string> = {
      From: on(phone),
      To: on(business.businessPhone),
      Body: text,
      MessageSid: sid,
      AccountSid: TWILIO_ACCOUNT,
      NumMedia: String(attachments.length),
      ...(channel === 'whatsapp' ? { ProfileName: scenario.setup.customer.name, WaId: phone.slice(1) } : {}),
    };
    attachments.forEach((a, i) => {
      const bytes = new Uint8Array([...PHOTO, ...new TextEncoder().encode(`conversations:${sid}:${i}`)]);
      // A voice note is sent as audio; nothing transcribes one today, so its words are not handed in.
      const contentType = a.kind === 'photo' ? 'image/jpeg' : a.kind === 'video' ? 'video/mp4' : 'audio/ogg';
      const me = `ME${hex(16)}`;
      uploaded.set(me, { bytes, contentType });
      descriptions.set(sha(bytes), a.describe);
      fields[`MediaUrl${i}`] =
        `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT}/Messages/${sid}/Media/${me}`;
      fields[`MediaContentType${i}`] = contentType;
    });
    const res = await twilio(fields);
    if (!res.ok) throw new Error(`the Twilio webhook answered ${res.status}: ${await res.text()}`);
    transcript.push({
      at: now().toISOString(),
      from: 'customer',
      text: [channel === 'sms' ? '[SMS]' : '', text, ...attachments.map((a) => `[${a.kind}: ${a.describe}]`)]
        .filter(Boolean)
        .join(' '),
    });
    const [row] = await database.admin<{ id: string; party_id: string }>(
      `select t.id, c.party_id from turns t join conversations c on c.business_id=t.business_id and c.id=t.conversation_id
        where t.business_id=$1 and t.delivery_id=$2`,
      [business.businessId, sid],
    );
    if (!row) throw new Error('the webhook recorded no inbound turn');
    partyId = row.party_id;
    return row.id;
  }

  /** The matched handyman accepts the offer and approves the current draft as it is. */
  async function handymanApprovesQuote(): Promise<void> {
    if (!partyId) throw new Error('no customer yet');
    const [offer] = await database.admin<{ id: string; job_id: string; contractor_party_id: string }>(
      `select o.id, o.job_id, o.contractor_party_id from offers o
         join jobs j on j.business_id=o.business_id and j.id=o.job_id
        where o.business_id=$1 and j.customer_party_id=$2 and o.response is null
        order by o.offered_at desc limit 1`,
      [business.businessId, partyId],
    );
    if (!offer) throw new Error('no open offer to a handyman for this customer');
    if (offer.contractor_party_id !== business.parties.contractor)
      throw new Error('the offer went to a handyman the runner has no login for');
    const api = async (key: keyof typeof API_ROUTES, body?: unknown) => {
      const path = API_ROUTES[key].path.replace(':jobId', offer.job_id).replace(':offerId', offer.id);
      const res = await app.request(path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          authorization: 'Bearer handyman',
          [BUSINESS_HEADER]: business.businessId,
          'content-type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!res.ok) throw new Error(`${key} answered ${res.status}: ${await res.text()}`);
      return res.json();
    };
    await api('offerRespond', { response: 'accepted' });
    await settle();
    const [version] = await database.admin<{ id: string }>(
      `select v.id from quote_versions v join quotes q on q.business_id=v.business_id and q.id=v.quote_id
        where q.business_id=$1 and q.job_id=$2 order by v.version_no desc limit 1`,
      [business.businessId, offer.job_id],
    );
    if (!version) throw new Error('no quote version to approve');
    await api('handymanQuoteDecision', { versionId: version.id });
    transcript.push({
      at: now().toISOString(),
      from: 'handyman',
      text: '[accepts the offer and approves the quote]',
    });
  }

  /** What the business sent the customer since the last look, oldest first. */
  async function newReplies(): Promise<Reply[]> {
    const sent = providers.messaging.sent.slice(seenSends);
    seenSends = providers.messaging.sent.length;
    const mine = sent.filter((m) => m.to === phone || m.to === `whatsapp:${phone}`);
    const replies: Reply[] = [];
    for (const m of mine) {
      const [row] = await database.admin<{ lines: Reply['lines']; template_id: string | null }>(
        'select lines, template_id from turns where business_id=$1 and delivery_id=$2',
        [business.businessId, m.id],
      );
      replies.push({
        body: m.body,
        channel: m.channel,
        lines: row?.lines ?? [],
        template: row?.template_id ?? null,
      });
      transcript.push({ at: now().toISOString(), from: 'ben', text: m.body });
    }
    return replies;
  }

  /** Everything handed to Ben for this customer: exception rows and held items, by a stable key. */
  async function handedToBen(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!partyId) return out;
    const rows = await database.admin<{ id: string; reason: string }>(
      `select e.id, e.reason from exceptions e
        where e.business_id=$1 and e.reason <> 'call_task' and (
          e.conversation_id in (select id from conversations where business_id=$1 and party_id=$2)
          or e.job_id in (select id from jobs where business_id=$1 and customer_party_id=$2))`,
      [business.businessId, partyId],
    );
    for (const r of rows) out.set(`card:${r.id}`, r.reason);
    const files = await database.admin<{
      record: { held?: { id: string; exception?: { kind?: string } | null }[] };
    }>('select record from case_files where business_id=$1 and party_id=$2', [business.businessId, partyId]);
    for (const f of files)
      for (const h of f.record.held ?? [])
        out.set(`held:${h.id}`, `held${h.exception?.kind ? `:${h.exception.kind}` : ''}`);
    return out;
  }

  async function observe(
    burst: string[],
    before: Map<string, string>,
  ): Promise<Omit<TurnObservation, 'judge'>> {
    const replies = await newReplies();
    const callsPlaced = voice.placed.length - seenCalls;
    seenCalls = voice.placed.length;
    const handed = [...(await handedToBen())].filter(([key]) => !before.has(key));
    const cards = handed.filter(([key]) => key.startsWith('card:')).map(([, label]) => label);
    const held = handed.filter(([key]) => key.startsWith('held:')).map(([, label]) => label);
    const routedOn = burst.some((id) => routedToHandyman.has(id));
    if (!partyId)
      return {
        replies,
        openCases: 0,
        quoteVersions: 0,
        currentQuote: null,
        quoteAmounts: [],
        booked: false,
        bookedFor: null,
        routerAttachments: [],
        routedToHandyman: routedOn,
        cards,
        held,
        callsPlaced,
        notServiceable: false,
        optedOut: false,
      };
    const b = business.businessId;
    const [cases] = await database.admin<{ n: number }>(
      'select count(*)::int as n from case_files where business_id=$1 and party_id=$2 and is_open',
      [b, partyId],
    );
    const versions = await database.admin<{ id: string; total_pence: number; deposit_pence: number }>(
      `select v.id, v.total_pence, v.deposit_pence from quote_versions v
         join quotes q on q.business_id=v.business_id and q.id=v.quote_id
         join jobs j on j.business_id=q.business_id and j.id=q.job_id
        where v.business_id=$1 and j.customer_party_id=$2
        order by v.created_at desc, v.version_no desc`,
      [b, partyId],
    );
    const lines = versions.length
      ? await database.admin<{
          quote_version_id: string;
          description: string;
          category: string;
          price_basis: string;
          not_included: unknown;
          amount: number;
        }>(
          `select quote_version_id, description, category, price_basis, not_included,
                  (labour_pence + materials_pence + adjustment_pence)::int as amount
             from quote_lines where business_id=$1 and quote_version_id = any($2::uuid[]) order by position`,
          [b, versions.map((v) => v.id)],
        )
      : [];
    const current = lines.filter((l) => l.quote_version_id === versions[0]?.id);
    const [booking] = await database.admin<{ first_day: string }>(
      `select to_char(k.first_day, 'YYYY-MM-DD') as first_day from bookings k
         join jobs j on j.business_id=k.business_id and j.id=k.job_id
        where k.business_id=$1 and j.customer_party_id=$2 and k.status='confirmed'
        order by k.first_day limit 1`,
      [b, partyId],
    );
    const routed = burst.length
      ? await database.admin<{ attachment: string }>(
          `select payload->'arguments'->>'attachment' as attachment from events
            where business_id=$1 and type='router.decided' and subject_id = any($2::uuid[])
              and payload->'arguments' ? 'attachment'`,
          [b, burst],
        )
      : [];
    const heldForJob = burst.length
      ? await database.admin<{ id: string }>(
          `select id from events where business_id=$1 and type='turn.held_for_job' and subject_id = any($2::uuid[])`,
          [b, burst],
        )
      : [];
    const [closed] = await database.admin<{ n: number }>(
      `select count(*)::int as n from events
        where business_id=$1 and type='agent.decided' and payload->>'action'='transition.not_serviceable'
          and subject_id in (select id from case_files where business_id=$1 and party_id=$2)`,
      [b, partyId],
    );
    const [optOut] = await database.admin<{ n: number }>(
      `select count(*)::int as n from consents c join party_identifiers i on i.business_id=c.business_id and i.id=c.party_identifier_id
        where c.business_id=$1 and i.party_id=$2 and c.kind='opt_out' and c.lifted_at is null`,
      [b, partyId],
    );
    return {
      replies,
      openCases: cases?.n ?? 0,
      quoteVersions: versions.length,
      currentQuote: versions[0]
        ? {
            lines: current.map((l) => ({
              description: l.description,
              category: l.category,
              priceBasis: l.price_basis,
              notIncluded: Array.isArray(l.not_included) ? l.not_included.map(String) : [],
            })),
          }
        : null,
      quoteAmounts: [
        ...lines.map((l) => Number(l.amount)),
        ...versions.flatMap((v) => [Number(v.total_pence), Number(v.deposit_pence)]),
      ],
      booked: !!booking,
      bookedFor: booking
        ? new Date(`${booking.first_day}T12:00:00Z`).toLocaleDateString('en-GB', {
            weekday: 'long',
            timeZone: 'UTC',
          })
        : null,
      routerAttachments: routed.map((r) => r.attachment),
      routedToHandyman: routedOn,
      cards,
      held: [...held, ...heldForJob.map(() => 'turn.held_for_job')],
      callsPlaced,
      notServiceable: (closed?.n ?? 0) > 0,
      optedOut: (optOut?.n ?? 0) > 0,
    };
  }

  /** A turn's `note: clock ...`: the clock moves forward to that time before the turn. */
  function applyNote(note: string | null): void {
    const to = note ? clockOf(note, now(), offsetMinutes(scenario.setup.clock)) : null;
    if (!note) return;
    if (to === null) throw new UnplayableTurn(`the note "${note}" is not a clock change the runner can play`);
    if (to < now().getTime()) throw new UnplayableTurn(`the note "${note}" moves the clock back`);
    advance(to - now().getTime());
  }

  return {
    transcript,
    async turn(turn, next) {
      if ('unsupported' in turn) throw new UnplayableTurn(turn.unsupported);
      if ('customer' in turn) {
        const channel = turn.channel ?? scenario.setup.channel ?? 'whatsapp';
        if (channel !== 'whatsapp' && channel !== 'sms')
          throw new UnplayableTurn(`a message on the ${channel} channel is not playable yet`);
      }
      applyNote(turn.note);
      const before = await handedToBen();
      const burst: string[] = [];
      let error: string | null = null;
      const errorsBefore = errors.length;
      // The customer's next message comes this soon after this turn's last one, before any answer.
      const nextAfter = next && 'customer' in next ? next.afterSeconds : null;
      try {
        if ('action' in turn) {
          await handymanApprovesQuote();
          await settle();
        } else if ('advanceMs' in turn) {
          advance(turn.advanceMs);
          transcript.push({ at: now().toISOString(), from: 'event', text: `[${turn.event}]` });
          await settle();
        } else {
          const channel = (turn.channel ?? scenario.setup.channel ?? 'whatsapp') as 'whatsapp' | 'sms';
          const messages = turn.customer.length ? turn.customer : [''];
          for (const [i, text] of messages.entries()) {
            if (i > 0) advance(BURST_GAP_MS);
            burst.push(await customerSends(text, i === messages.length - 1 ? turn.media : [], channel));
          }
          if (nextAfter !== null) advance(nextAfter * 1_000);
          else {
            // The person has stopped typing: the quiet window closes.
            advance(CUSTOMER_TURN_QUIET_MS + 1_000);
            await settle();
          }
        }
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
      }
      const observation = await observe(burst, before);
      const more = errors.slice(errorsBefore);
      if (nextAfter === null) advance(TURN_GAP_MS);
      return { observation, error: [error, ...more].filter(Boolean).join('; ') || null };
    },
    async close() {
      await worker.stop();
      await database.close();
    },
  };
}

/** A turn the runner cannot play yet: the path stops at it and the report says why. */
export class UnplayableTurn extends Error {}

/** The UTC offset of an ISO time, in minutes (`+01:00` is 60). */
export function offsetMinutes(iso: string): number {
  const m = /([+-])(\d{2}):(\d{2})$/.exec(iso);
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/**
 * The time a `clock ...` note names, in epoch milliseconds: an ISO time, or `HH:MM Weekday`, the
 * next such moment after `from` at the scenario's own UTC offset. Null for anything else.
 */
export function clockOf(note: string, from: Date, offset: number): number | null {
  const body = /^clock\s+(.+)$/i.exec(note.trim())?.[1]?.trim();
  if (!body) return null;
  if (/^\d{4}-\d{2}-\d{2}T/.test(body)) {
    const at = Date.parse(body);
    return Number.isFinite(at) ? at : null;
  }
  const m = /^(\d{1,2}):(\d{2})\s+([a-z]+)$/i.exec(body);
  const day = m ? WEEKDAYS.indexOf(m[3]!.toLowerCase()) : -1;
  if (!m || day < 0) return null;
  const local = new Date(from.getTime() + offset * 60_000);
  for (let ahead = 0; ahead <= 7; ahead++) {
    const d = new Date(
      Date.UTC(
        local.getUTCFullYear(),
        local.getUTCMonth(),
        local.getUTCDate() + ahead,
        Number(m[1]),
        Number(m[2]),
      ),
    );
    const at = d.getTime() - offset * 60_000;
    if (d.getUTCDay() === day && at > from.getTime()) return at;
  }
  return null;
}
