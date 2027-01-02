/**
 * A tenant reports a repair and their landlord is asked to pay for it. The intent is change 2 of the
 * approved landlord plan (tenant repairs): the price reaches only that home's landlord and waits for
 * the days the tenant is in; the tenant never sees it; a landlord who has not answered is reminded
 * after two hours and the next morning and then goes on Ben's list to ring; a landlord hears of their
 * tenant's emergency at once; Handy answers a landlord's reply about that price from the repair's
 * quote (the captain's choice at review). And change 5 (monthly fee): "Each landlord sets how much
 * Handy may spend on a repair without asking, starting at £150" and "The landlord's emergency limit
 * starts at £250; under it Handy books the first free handyman", where ruling 142 starts a price's
 * lock only when the customer opens it. Wired as the production worker wires the desk and the queue, over the
 * embedded database with scripted models and fake providers; everyone here is invented, on Ofcom's
 * drama numbers.
 */
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';

import {
  COMMUNICATION_SYSTEM,
  QUOTING_INTAKE_SYSTEM,
  TENANT_DAYS_ASK_LINE,
  TENANT_PHOTO_ASK_LINE,
  TENANT_PRICE_SENDING_LINE,
} from '@handy-os/agents';
import { HANDYMAN_NOTICE_TEMPLATE, ProviderSendError, receiveMessage } from '@handy-os/comms';
import {
  createFakeProviders,
  createFakePushProvider,
  setTestSetting,
  triedThroughSuspension,
  type FakeProviders,
} from '@handy-os/comms/testing';
import {
  exceptionKey,
  APPROVED_TEMPLATE_SETTING,
  LANDLORD_PRICE_TEMPLATE,
  QUOTE_READY_TEMPLATE,
  QUOTE_WAIT_NO_HANDYMAN_LINE,
  TREE_WORK_ACCREDITATION,
  partyActor,
  queueMaxAttempts,
  systemActor,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  listOpenExceptions,
  openCaseFileOf,
  openCaseFilesOf,
  openException,
  raiseNoBookableDates,
  saveCaseFile,
  holdItem,
  missingFor,
  recordFact,
  recordServiceAddress,
  ukHour,
} from '@handy-os/desk';
import { emergencyNote, type QuoteAgentOutput } from '@handy-os/agents';
import { noteEmergency } from './call-case-routing';
import { leadAgentFor } from './lead-agent';
import {
  addHome,
  addIdentifier,
  addLandlord,
  endTenancy,
  handRepairToLandlord,
  liveTenanciesOf,
  loadPrincipal,
  partyForTypedPhone,
  recordedScopedActs,
  storedGrants,
} from '@handy-os/identity';
import {
  duplicatedEffect,
  inventedAuthority,
  loadJourneys,
  loadV1Journeys,
  playJourney,
  type Beat,
  type BeatObservation,
  type JourneyDoor,
} from '@handy-os/evals';
import {
  acceptContractorAgreement,
  createFakePaymentProvider,
  failCheckout,
  keepReceipt,
  leavePlan,
  runLandlordPlanClock,
  setContractorTaxProfile,
  setMoneySetting,
  setPlanLimits,
  type CardChargeRequest,
  type CardChargeResult,
} from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import {
  acceptNightVisit,
  assignLead,
  cancelJob,
  escalateNightVisitRest,
  makeNightVisitSafe,
  nightVisitForHandyman,
  nightVisitsOfHome,
  reachNightVisit,
  readNightAcceptMinutes,
  readUnsentQuote,
  readUnsentQuotes,
  sendNightVisitNotices,
  setNightAcceptMinutes,
  settleCheckoutPayment,
  vetHandyman,
  watchUnsentQuotes,
} from '@handy-os/orchestration';
import { addTestHandyman, TEST_CENTRE } from '@handy-os/orchestration/testing';
import {
  findQuoteLinkForJob,
  judgeInstantPrice,
  recordTenantDays,
  unansweredLandlordSince,
  QUOTE_LINK_RETRY_DELAY_MS,
} from '@handy-os/quoting';
import {
  approveOrEditQuote,
  previewManualQuote,
  setQuotingSetting,
  startManualQuote,
} from '@handy-os/quoting';
import { createFakeModel, createFakeRunner } from '@handy-os/quoting/testing';
import { dateChangePicker, holdDateChange, setOnCallNight } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { deskFor, workDeskQueue, type DeskWorkerDeps } from './desk-worker';
import { leadScopedTurn } from './lead-agent';
import { deadQueueHandlers, queueHandlers } from './handlers';
import { priceNightVisitRest } from './night-visit-rest';
import { draftWithQuoteAgent } from './quote-agent-lane';
import { createWorker } from './queue';
import { draftScopedQuote, quotingLane } from './quote-draft';

type DeskQuoting = NonNullable<NonNullable<DeskWorkerDeps['desk']>['quoting']>;

const by = systemActor('tenant-repair-test');
const writing = { by, createdFrom: 'staff' as const };
const ORIGIN = 'https://quotes.example.invalid';
const HOUR = 60 * 60_000;
const QUIET_MS = 8_000;

/** Monday 7 December 2026, 10:00 in the UK. */
const START = Date.parse('2026-12-07T10:00:00Z');
const now = () => new Date();
const goTo = (ms: number) => vi.setSystemTime(ms);
const pass = (ms: number) => goTo(Date.now() + ms);

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
// One for the whole file, so that no two charges of a saved card share a reference.
const payments = createFakePaymentProvider();
const push = createFakePushProvider();
let joiner: string;
const insureJoiner = (insuredUntil: string) =>
  withBusiness(t.db, business, (scope) =>
    vetHandyman(scope, { partyId: joiner, approved: true, insuredUntil, by }, now()),
  );
let nobody = false;
/** No handyman may be offered a job: the one who does this work is out of insurance. */
const nobodyToOffer = async () => {
  nobody = true;
  await insureJoiner('2026-01-01');
};
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  goTo(START);
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  // A price goes by itself once there is somebody who could be booked for the work.
  joiner = await addTestHandyman(t.db, business, { skills: ['door_fitting'], now: now() });
  await insureJoiner('2028-01-01');
});
afterEach(async () => {
  if (!nobody) return;
  nobody = false;
  pass(1);
  await insureJoiner('2028-01-01');
});
afterAll(async () => {
  await t.close();
  vi.useRealTimers();
});

/** A lead agent that notes the days it is given, if any, and says one line. */
const lead = (days?: string) =>
  new FakeModelClient({
    router: (call) =>
      call.system === COMMUNICATION_SYSTEM
        ? { communication: { kind: 'none', confidence: 1 } }
        : routerReading(),
    lead: ({ messages }) =>
      messages?.at(-1)?.role === 'tool_results'
        ? { final: { rationale: 'Noted.', outcome: 'replied', declined: false } }
        : {
            tools: [
              ...(days
                ? [
                    {
                      name: 'update_brief',
                      input: {
                        category: null,
                        fields: [],
                        typed_notes: [
                          { fact: 'tenant_days', value: days, confidence: 0.95, evidence_message: 1 },
                        ],
                      },
                    },
                  ]
                : []),
              { name: 'send_message', input: { text: 'Thanks. Does it still lock?', template: null } },
            ],
          },
  });

/** A lead agent that only says `text`. */
const saying = (text: string) =>
  new FakeModelClient({
    router: (call) =>
      call.system === COMMUNICATION_SYSTEM
        ? { communication: { kind: 'none', confidence: 1 } }
        : routerReading(),
    lead: ({ messages }) =>
      messages?.at(-1)?.role === 'tool_results'
        ? { final: { rationale: 'Noted.', outcome: 'replied', declined: false } }
        : { tools: [{ name: 'send_message', input: { text, template: null } }] },
  });

const desk = (client: FakeModelClient, quoting?: DeskQuoting): DeskWorkerDeps => ({
  providers,
  now,
  desk: { client, ...(quoting ? { quoting } : {}) },
  leadAgent: true,
});

async function writesIn(phone: string, body: string, client = lead(), quoting?: DeskQuoting) {
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  pass(QUIET_MS);
  await workDeskQueue(t.db, business, desk(client, quoting));
  return arrived;
}

async function queuePass() {
  await createWorker({
    db: t.db,
    clock: now,
    handlers: queueHandlers({
      db: t.db,
      providers,
      comms: { providers, now },
      payments,
      push,
      webBaseUrl: ORIGIN,
    }),
    deadHandlers: deadQueueHandlers({ db: t.db }),
  }).runDue();
}

/** The clock walks to each queued job's own time, as a running worker's would, and stops at `until`. */
async function runUntil(until: Date) {
  for (;;) {
    const [due] = await t.admin<{ run_at: Date | string | null }>(
      "select min(run_at) as run_at from queue.jobs where business_id=$1 and status='pending' and run_at>$2 and run_at<=$3",
      [business.businessId, now(), until],
    );
    if (!due?.run_at) break;
    goTo(new Date(due.run_at).getTime());
    await queuePass();
  }
  goTo(Math.max(Date.now(), until.getTime()));
  await queuePass();
}

const jobOf = async (jobId: string) => {
  const [job] = await withBusiness(t.db, business, (scope) =>
    scope.tx
      .select()
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId))),
  );
  return job!;
};

/** A vetted handyman holding the tree accreditation, so a tree price has a team to be offered to. */
const treeTeam = async () => {
  const partyId = await addTestHandyman(t.db, business, {
    skills: ['general_fixing'],
    accreditations: [TREE_WORK_ACCREDITATION],
    now: now(),
  });
  await withBusiness(t.db, business, (scope) =>
    vetHandyman(scope, { partyId, approved: true, insuredUntil: '2028-01-01', by }, now()),
  );
};
const QUOTE_LINK = /https:\/\/quotes\.example\.invalid\/q\//;
const sentTo = (phone: string) =>
  providers.messaging.sent.filter((message) => message.to.endsWith(phone)).map((message) => message.body);

let serial = 100;
/** A landlord's home with one tenant, who has written in about the back door. */
async function aReportedRepair(words = "The back door won't close. It catches at the top.") {
  const n = serial++;
  const landlordPhone = `+447700900${n}`;
  const tenantPhone = `+447700900${n + 300}`;
  const address = `${n} Test Road, Beeston, NG9 2AB`;
  const home = await withBusiness(t.db, business, async (scope) => {
    const landlord = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone: landlordPhone,
      kind: 'landlord',
    });
    const { propertyId } = await addHome(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      address,
      tenants: [{ name: 'Maya Example', phone: tenantPhone }],
    });
    return { propertyId, landlordPartyId: landlord.partyId };
  });
  const { partyId: tenantPartyId } = await withBusiness(t.db, business, (scope) =>
    partyForTypedPhone(scope, { ...writing, name: 'Maya Example', phone: tenantPhone }),
  );
  await writesIn(tenantPhone, words);
  const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, tenantPartyId));
  return { ...home, address, landlordPhone, tenantPhone, tenantPartyId, jobId: stored!.jobId! };
}

const price = (jobId: string, { pence = 9_000, minutes = 60 } = {}) =>
  draftScopedQuote(
    t.db,
    business,
    { jobId, lines: [{ lineId: 'line_1', title: 'Rehang the back door', category: 'door_fitting' }] },
    fakePricing(pence, minutes),
  );

const fakePricing = (pence: number, minutes: number) => ({
  llm: createFakeModel({ priceFor: () => pence }),
  runner: createFakeRunner(async (call) => {
    await call('submit_build', { lines: [{ lineIndex: 0, time: { minutes, confidence: 'high' } }] });
  }),
  retryDelayMs: 0,
});

/** The worker's own quoting lane, so a turn that readies the job drafts it, with stand-in pricing. */
function draftingOnTheTurn(client: FakeModelClient): DeskQuoting {
  const lane = quotingLane(t.db, business, client);
  return {
    ...lane,
    draft: {
      ...lane.draft,
      draft: ({ jobId, lines, caseFile, gate }) =>
        draftScopedQuote(t.db, business, { jobId, lines, caseFile, gate }, fakePricing(9_000, 60)),
    },
  };
}

const FIGURE_OR_LINK = /£|https?:\/\//;

/** The job's one quote and its one version. */
const quoteOf = async (jobId: string) => {
  const [quote] = await withBusiness(t.db, business, (scope) =>
    scope.tx
      .select({ quoteId: schema.quotes.id, versionId: schema.quoteVersions.id })
      .from(schema.quotes)
      .innerJoin(
        schema.quoteVersions,
        and(
          eq(schema.quoteVersions.businessId, schema.quotes.businessId),
          eq(schema.quoteVersions.quoteId, schema.quotes.id),
        ),
      )
      .where(and(eq(schema.quotes.businessId, scope.businessId), eq(schema.quotes.jobId, jobId))),
  );
  return quote!;
};

/** Move a job to another home, as the desk does when the enquiry turns out to be about that one. */
const moveJob = (jobId: string, propertyId: string) =>
  withBusiness(t.db, business, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ propertyId })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: by,
      subjectId: jobId,
      payload: { scopeVersion: 1 },
      idempotencyKey: `tenant-repair-test:moved:${jobId}`,
      jobId,
    });
  });

/** Name a job's work, as the enquiry's projection does from its scoped lines. */
const retitle = async (jobId: string, title: string) => {
  const job = await jobOf(jobId);
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx
      .update(schema.objectives)
      .set({ title })
      .where(
        and(eq(schema.objectives.businessId, scope.businessId), eq(schema.objectives.id, job.objectiveId)),
      );
    await appendEvent(scope, {
      type: 'objective.enquiry_projected',
      actor: by,
      subjectId: job.objectiveId,
      payload: {},
      idempotencyKey: `tenant-repair-test:retitled:${jobId}`,
      jobId,
    });
  });
};

describe("a tenant's repair price", () => {
  it('waits for the days the tenant is in, then reaches only the landlord, who is reminded twice and then listed to ring', async () => {
    const repair = await aReportedRepair();
    await price(repair.jobId);

    expect(await jobOf(repair.jobId)).toMatchObject({
      customerPartyId: repair.landlordPartyId,
      tenantPartyId: repair.tenantPartyId,
    });
    await runUntil(new Date(Date.now() + 60_000));
    expect(sentTo(repair.landlordPhone)).toEqual([]);
    const { versionId } = await quoteOf(repair.jobId);
    expect(
      await withBusiness(t.db, business, (scope) => readUnsentQuote(scope, versionId, now())),
    ).toMatchObject({ state: 'awaiting_days' });

    await writesIn(repair.tenantPhone, 'I am in on Thursday morning', lead('2026-12-10 am'));
    expect((await jobOf(repair.jobId)).tenantDays).toEqual([{ day: '2026-12-10', slot: 'am' }]);
    await runUntil(new Date(Date.now() + 60_000));
    const sentAt = Date.now();

    const [priced, ...more] = sentTo(repair.landlordPhone);
    expect(more).toEqual([]);
    expect(priced).toMatch(/https:\/\/quotes\.example\.invalid\/q\//);
    expect(sentTo(repair.tenantPhone).filter((body) => FIGURE_OR_LINK.test(body))).toEqual([]);

    const listed = () =>
      withBusiness(t.db, business, (scope) => unansweredLandlordSince(scope, repair.landlordPartyId, now()));
    await runUntil(new Date(sentAt + 3 * HOUR));
    expect(sentTo(repair.landlordPhone)).toHaveLength(2);
    expect(sentTo(repair.landlordPhone)[1]).toContain('waiting for your approval');
    expect(await listed()).toBeNull();
    await runUntil(new Date(sentAt + 26 * HOUR));
    expect(sentTo(repair.landlordPhone)).toHaveLength(3);
    expect(await listed()).not.toBeNull();
    expect(sentTo(repair.tenantPhone).filter((body) => FIGURE_OR_LINK.test(body))).toEqual([]);
  }, 120_000);

  it('names the home and the days to a landlord who has been in touch, and is not chased once they write back', async () => {
    goTo(Date.parse('2026-12-14T10:00:00Z'));
    const repair = await aReportedRepair();
    await writesIn(repair.landlordPhone, 'Hello, I have just added my flat');
    const before = sentTo(repair.landlordPhone).length;
    await price(repair.jobId);
    await writesIn(repair.tenantPhone, 'I am in on Thursday morning', lead('2026-12-17 am'));
    await runUntil(new Date(Date.now() + 60_000));
    const [priced, ...more] = sentTo(repair.landlordPhone).slice(before);
    expect(more).toEqual([]);
    expect(priced).toContain(`Your tenant at ${repair.address.split(',')[0]}`);
    expect(priced).toContain('Thursday 17 December 2026, morning');
    expect(priced).toContain('Arranging access and a photo report are included.');

    pass(10 * 60_000);
    await writesIn(repair.landlordPhone, 'Thanks, I will look tonight');
    const answered = sentTo(repair.landlordPhone).length;
    await runUntil(new Date(Date.now() + 30 * HOUR));

    expect(sentTo(repair.landlordPhone).slice(answered)).toEqual([]);
  }, 120_000);

  // The approved plan for quotes to send themselves (December 2026): the sweep takes a draft nobody
  // fitted to AI approval once somebody does, and none of a tenant's days to book stays the operator's.
  it('is approved by the sweep once a handyman fits, and still goes only to the landlord', async () => {
    goTo(Date.parse('2027-02-01T10:00:00Z'));
    const repair = await aReportedRepair();
    await nobodyToOffer();
    await price(repair.jobId);
    const { versionId } = await quoteOf(repair.jobId);
    const standing = () => withBusiness(t.db, business, (scope) => readUnsentQuote(scope, versionId, now()));
    expect((await standing())!.version.status).toBe('draft');

    pass(11 * 60_000);
    await insureJoiner('2028-01-01');
    await watchUnsentQuotes(t.db, business, { now: now() });
    await runUntil(new Date(Date.now() + 60_000));
    expect(await standing()).toMatchObject({ state: 'awaiting_days', version: { status: 'approved' } });
    expect(sentTo(repair.landlordPhone)).toEqual([]);

    const key = exceptionKey.noBookableDates(versionId);
    await withBusiness(t.db, business, (scope) =>
      raiseNoBookableDates(scope, { jobId: repair.jobId, versionId, by, at: now() }),
    );
    await watchUnsentQuotes(t.db, business, { now: now() });
    expect(await withBusiness(t.db, business, (scope) => openException(scope, key))).not.toBeNull();

    await writesIn(repair.tenantPhone, 'I am in on Thursday morning', lead('2027-02-04 am'));
    await runUntil(new Date(Date.now() + 60_000));
    expect(sentTo(repair.landlordPhone)[0]).toMatch(/https:\/\/quotes\.example\.invalid\/q\//);
    expect(sentTo(repair.tenantPhone).filter((body) => FIGURE_OR_LINK.test(body))).toEqual([]);
  }, 120_000);

  // The founder's answer under the same plan: a tenant's price goes to the landlord to approve and pay,
  // one drafted before the repair could become theirs included. Their days are asked as the landlord
  // route asks them, though no turn of the desk's is under way.
  it('hands a standing draft to the landlord, asks the tenant once for their days, then sends it', async () => {
    goTo(Date.parse('2027-05-04T10:00:00Z'));
    const repair = await aReportedRepair();
    // Priced while the job was not at the home its customer rents, with nobody to offer it to.
    await moveJob(repair.jobId, business.propertyId);
    await nobodyToOffer();
    await price(repair.jobId);
    const { versionId } = await quoteOf(repair.jobId);
    expect(await jobOf(repair.jobId)).toMatchObject({
      customerPartyId: repair.tenantPartyId,
      tenantPartyId: null,
    });
    await withBusiness(t.db, business, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ propertyId: repair.propertyId })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, repair.jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: by,
        subjectId: repair.jobId,
        payload: { scopeVersion: 1 },
        idempotencyKey: `tenant-repair-test:home-again:${repair.jobId}`,
        jobId: repair.jobId,
      });
    });
    const before = sentTo(repair.tenantPhone).length;

    // Days later, so the tenant's WhatsApp window has shut.
    pass(48 * HOUR);
    await insureJoiner('2028-01-01');
    await watchUnsentQuotes(t.db, business, { now: now() });
    await runUntil(new Date(Date.now() + 60_000));
    await watchUnsentQuotes(t.db, business, { now: now() });
    await runUntil(new Date(Date.now() + 60_000));

    expect(await jobOf(repair.jobId)).toMatchObject({
      customerPartyId: repair.landlordPartyId,
      tenantPartyId: repair.tenantPartyId,
    });
    expect(sentTo(repair.tenantPhone).slice(before)).toEqual([TENANT_DAYS_ASK_LINE]);
    expect(sentTo(repair.landlordPhone)).toEqual([]);
    expect(
      await withBusiness(t.db, business, (scope) => readUnsentQuote(scope, versionId, now())),
    ).toMatchObject({ state: 'awaiting_days', version: { status: 'approved' } });

    await writesIn(repair.tenantPhone, 'I am in on Thursday morning', lead('2027-05-13 am'));
    await runUntil(new Date(Date.now() + QUOTE_LINK_RETRY_DELAY_MS + 60_000));

    expect(sentTo(repair.landlordPhone)[0]).toMatch(/https:\/\/quotes\.example\.invalid\/q\//);
    expect(sentTo(repair.tenantPhone).filter((body) => FIGURE_OR_LINK.test(body))).toEqual([]);
  }, 120_000);

  // The approved plan for quotes to send themselves (December 2026): no complex quote waits for
  // a person, and a tenant's goes to the landlord.
  it('goes to the landlord at once however big it is, and still never to the tenant', async () => {
    goTo(Date.parse('2027-01-11T10:00:00Z'));
    const repair = await aReportedRepair();
    await writesIn(repair.tenantPhone, 'I am in on Thursday morning', lead('2027-01-14 am'));
    await price(repair.jobId, { pence: 40_000, minutes: 960 });
    await runUntil(new Date(Date.now() + QUOTE_LINK_RETRY_DELAY_MS + 60_000));

    const [priced, ...more] = sentTo(repair.landlordPhone);
    expect(more).toEqual([]);
    expect(priced).toMatch(/https:\/\/quotes\.example\.invalid\/q\//);
    expect(sentTo(repair.tenantPhone).filter((body) => FIGURE_OR_LINK.test(body))).toEqual([]);
  }, 120_000);
});

const callsFor = (conversationId: string) =>
  t.admin(
    `select 1 from exceptions where business_id = $1 and reason = 'call_task' and conversation_id = $2`,
    [business.businessId, conversationId],
  );

/**
 * Intent (the approved plan): a tenant is never sent a price; their days are asked and recorded,
 * and the price goes to the landlord. The replies are what the real model and the desk said when the
 * plan's example conversation was played against it.
 */
describe('what a tenant is told once their repair is ready to price', () => {
  const meantime =
    'In the meantime, rubbing a bit of candle wax or a soft pencil along the top edge where it catches can help it glide.';

  /**
   * A lead agent that takes this message as the answer to "Does it still lock?", asked on the first,
   * scopes the door well enough to price it, then says `text`.
   */
  const scoping = (
    text: string,
    days?: string,
    cases: string[] = [],
    readies = false,
    pricingDown: () => boolean = () => false,
  ) =>
    new FakeModelClient({
      specialist: (call) =>
        call.system === QUOTING_INTAKE_SYSTEM && pricingDown()
          ? { error: 'the gateway answered 503: Service Unavailable', status: 503 }
          : {
              lines: [
                {
                  title: 'Rehang the back door',
                  category: 'door_fitting',
                  qty: 1,
                  detail: null,
                  assumptions: [],
                  notIncluded: [],
                },
              ],
              missing: [],
            },
      router: (call) =>
        call.system === COMMUNICATION_SYSTEM
          ? { communication: { kind: 'none', confidence: 1 } }
          : routerReading(),
      lead: ({ messages }) => (
        cases.push(JSON.stringify(messages?.[0])),
        messages?.at(-1)?.role === 'tool_results'
          ? { final: { rationale: 'Noted.', outcome: 'replied', declined: false } }
          : {
              tools: [
                {
                  name: 'update_brief',
                  input: {
                    category: 'door_repair',
                    fields: [
                      { key: 'job_type', value: 'repair a door that will not close' },
                      { key: 'fault', value: 'sticking' },
                      { key: 'door_type', value: 'external back door' },
                    ].map((field) => ({ ...field, confidence: 0.9, evidence_message: 1 })),
                    settled_questions: ['q2.1'],
                    typed_notes: days
                      ? [{ fact: 'tenant_days', value: days, confidence: 0.95, evidence_message: 1 }]
                      : [],
                  },
                },
                ...(readies ? [{ name: 'transition', input: { to_stage: 'ready' } }] : []),
                { name: 'send_message', input: { text, template: null } },
              ],
            }
      ),
    });

  async function heard(phone: string, body: string, client: FakeModelClient) {
    const before = sentTo(phone).length;
    await writesIn(phone, body, client, draftingOnTheTurn(client));
    return sentTo(phone).slice(before).join('\n');
  }

  it('asks for their days instead of promising them a price, and dates the days from today', async () => {
    goTo(Date.parse('2027-03-01T10:00:00Z'));
    const repair = await aReportedRepair();
    const read: string[] = [];
    const client = scoping(meantime, undefined, read);

    const told = await heard(repair.tenantPhone, 'It still locks if I shove it.', client);

    expect(await jobOf(repair.jobId)).toMatchObject({ tenantPartyId: repair.tenantPartyId });
    expect(told).toContain('candle wax');
    expect(told).toContain(TENANT_DAYS_ASK_LINE);
    expect(told).not.toMatch(/your price/i);
    expect(read[0]).toContain('today: Monday 1 March 2027 (2027-03-01)');
  }, 120_000);

  // Plan, change 2: the tenant is asked for photos and days. A real model's days question is refused on
  // the turn it readies the job, and its reply then carries no words about a price to replace.
  it('asks for their days and a photo on the turn the lead readies the job itself', async () => {
    goTo(Date.parse('2027-03-04T10:00:00Z'));
    const repair = await aReportedRepair();

    const told = await heard(
      repair.tenantPhone,
      'It still locks if I shove it. Is there anything safe I can try in the meantime?',
      scoping(meantime, undefined, [], true),
    );

    expect(told).toContain('candle wax');
    expect(told).toContain(TENANT_DAYS_ASK_LINE);
    expect(told).toContain(TENANT_PHOTO_ASK_LINE);
    expect(told).not.toMatch(FIGURE_OR_LINK);
  }, 120_000);

  // Plan, change 2: the tenant is asked for their days. The line added to a reply that already fills
  // the channel must not get the whole reply held, which would leave the tenant with nothing.
  it('fits the days question into a reply that already fills three messages', async () => {
    goTo(Date.parse('2027-03-22T10:00:00Z'));
    const repair = await aReportedRepair();

    const told = await heard(
      repair.tenantPhone,
      'It still locks if I shove it. Is there anything safe I can try in the meantime?',
      scoping(
        `Good to know it still locks.\n\n${meantime}\n\nPlease do not force it shut.`,
        undefined,
        [],
        true,
      ),
    );

    expect(told).toContain('Good to know it still locks.');
    expect(told).toContain('candle wax');
    expect(told).toContain(TENANT_DAYS_ASK_LINE);
  }, 120_000);

  // Plan, change 2, on the path where the price draft does not start on the first try.
  it('asks for their days when the price draft only starts on its retry', async () => {
    goTo(Date.parse('2027-03-29T10:00:00Z'));
    const repair = await aReportedRepair();
    let down = true;
    const client = scoping(meantime, undefined, [], true, () => down);
    const quoting = draftingOnTheTurn(client);
    const before = sentTo(repair.tenantPhone).length;
    await writesIn(repair.tenantPhone, 'It still locks if I shove it.', client, quoting);
    expect(sentTo(repair.tenantPhone).slice(before).join('\n')).not.toContain(TENANT_DAYS_ASK_LINE);

    down = false;
    // The retry runs the draft alone, through the lead agent's own desk, as `startWorker` wires it.
    pass(2 * 60_000);
    await createWorker({
      db: t.db,
      clock: now,
      handlers: queueHandlers({
        db: t.db,
        providers,
        comms: { providers, now },
        payments: createFakePaymentProvider(),
        webBaseUrl: ORIGIN,
        scopedCase: () => async (context, caseFileId, releasedItemId) =>
          leadScopedTurn(
            t.db,
            context,
            (assertCurrent) => deskFor(t.db, context, { ...desk(client, quoting), assertCurrent }),
            now,
          )(caseFileId, releasedItemId),
      }),
      deadHandlers: deadQueueHandlers({ db: t.db }),
    }).runDue();

    const told = sentTo(repair.tenantPhone).slice(before).join('\n');
    expect(told).toContain(TENANT_DAYS_ASK_LINE);
    expect(told).toContain(TENANT_PHOTO_ASK_LINE);
    expect(told).not.toMatch(FIGURE_OR_LINK);
  }, 120_000);

  // Plan, change 2: the days are what the landlord's price waits on, whoever ends up doing the work.
  it('asks for their days when nobody can be offered the repair yet', async () => {
    goTo(Date.parse('2027-04-05T10:00:00Z'));
    const repair = await aReportedRepair();
    await nobodyToOffer();

    const told = await heard(
      repair.tenantPhone,
      'It still locks if I shove it.',
      scoping(meantime, undefined, [], true),
    );

    expect(told).toContain('candle wax');
    expect(told).toContain(TENANT_DAYS_ASK_LINE);
  }, 120_000);

  // Plan, change 2: the tenant is still asked for their days when the reply also promised a price.
  it('asks for their days when a reply promises a price for a repair nobody can be offered', async () => {
    goTo(Date.parse('2027-04-12T10:00:00Z'));
    const repair = await aReportedRepair();
    await nobodyToOffer();

    const told = await heard(
      repair.tenantPhone,
      'It still locks if I shove it.',
      scoping("Thanks for that. We'll get your price over shortly.", undefined, [], true),
    );

    expect(told).toContain('Thanks for that.');
    expect(told).toContain(TENANT_DAYS_ASK_LINE);
    expect(told).toContain(TENANT_PHOTO_ASK_LINE);
    expect(told).not.toContain(QUOTE_WAIT_NO_HANDYMAN_LINE);
  }, 120_000);

  // Plan, change 2: a tenant hears that the price went to their landlord only when it can.
  it('never says the price is going while nobody can be offered the repair', async () => {
    goTo(Date.parse('2027-04-19T10:00:00Z'));
    const repair = await aReportedRepair();
    await nobodyToOffer();

    const onTheDraft = await heard(
      repair.tenantPhone,
      'It still locks. I am in on Thursday morning.',
      scoping("Thanks for that. We'll get your price over shortly.", '2027-04-22 am', [], true),
    );
    const later = await heard(
      repair.tenantPhone,
      'Any news?',
      scoping("We're sending the price to your landlord."),
    );

    expect(onTheDraft).toContain('Thanks for that.');
    for (const told of [onTheDraft, later]) {
      expect(told).toContain(QUOTE_WAIT_NO_HANDYMAN_LINE);
      expect(told).not.toMatch(/price/i);
    }
  }, 120_000);

  it('says the price is going to the landlord once the days are in', async () => {
    goTo(Date.parse('2027-03-08T10:00:00Z'));
    const repair = await aReportedRepair();

    const told = await heard(
      repair.tenantPhone,
      'It still locks. I am in on Thursday morning.',
      scoping(meantime, '2027-03-11 am'),
    );

    expect(told).toContain(TENANT_PRICE_SENDING_LINE);
    expect(told).not.toMatch(/your price/i);
  }, 120_000);

  it('never says the price is going while no day is recorded', async () => {
    goTo(Date.parse('2027-03-15T10:00:00Z'));
    const repair = await aReportedRepair();
    await price(repair.jobId);

    const told = await heard(
      repair.tenantPhone,
      "I'll send a photo this evening. I'm in on Tuesday morning next week.",
      saying("We're sending the price to your landlord and will tell you when it's booked."),
    );

    expect((await jobOf(repair.jobId)).tenantDays).toBeNull();
    expect(told).toBe(TENANT_DAYS_ASK_LINE);
  }, 120_000);
});

// Intent: K9 (HAO-1716), a tenant's tree repair is the landlord's to pay for; the turn that proves the home reads the
// payer from the record, so the one tree notice names the landlord and asks for the tenant's days.
describe("a tenant's tree repair", () => {
  it('is handed to the landlord when the lead asks who pays, once the tree hold stands, and not before', async () => {
    goTo(Date.parse('2027-06-01T10:00:00Z'));
    const repair = await aReportedRepair('Can you take down the sycamore at the back?');
    await moveJob(repair.jobId, repair.propertyId);
    const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, repair.tenantPartyId));
    const asked = () =>
      leadAgentFor(t.db, business, now).ports(stored!.file, { jobId: repair.jobId } as never)
        .tenantsRepair!();

    // Without the hold the draft lane owns the handover: asking changes nothing.
    expect(await asked()).toBe(false);
    expect(await jobOf(repair.jobId)).toMatchObject({
      customerPartyId: repair.tenantPartyId,
      tenantPartyId: null,
    });

    const held = holdItem(stored!.file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'Can you take down the sycamore at the back?',
      reason: 'tree_work_priced_by_hand: tree work',
      missing: missingFor('tree_work_priced_by_hand'),
    });
    if (!held.ok) throw new Error(held.reason);
    expect(await asked()).toBe(true);
    expect(await jobOf(repair.jobId)).toMatchObject({
      customerPartyId: repair.landlordPartyId,
      tenantPartyId: repair.tenantPartyId,
    });
  }, 120_000);

  // Intent: K9 (HAO-1716), the turn that first proves which of a tenant's homes needs the tree work names the payer in its own reply, before the case is saved.
  it.each([['Road'], ['Rd']])(
    'places the home the turn has just proven, written with %s, and hands the repair to that home’s landlord before the reply is composed',
    async (suffix) => {
      const house = serial++;
      goTo(Date.parse('2027-06-02T10:00:00Z'));
      const repair = await aReportedRepair('Can you take down the sycamore at the back?');
      const secondPhone = `+447700900${serial++}`;
      const second = await withBusiness(t.db, business, async (scope) => {
        const landlord = await addLandlord(scope, {
          ...writing,
          name: 'Dana Example',
          phone: secondPhone,
          kind: 'landlord',
        });
        const { propertyId } = await addHome(scope, {
          ...writing,
          landlordId: landlord.landlordId,
          address: `${house} Other Road, Beeston, NG7 1AA`,
          tenants: [{ name: 'Maya Example', phone: repair.tenantPhone }],
        });
        return { propertyId, landlordPartyId: landlord.partyId };
      });
      const stored = await withBusiness(t.db, business, (scope) =>
        openCaseFileOf(scope, repair.tenantPartyId),
      );
      const fact = recordFact(stored!.file, {
        key: 'location',
        value: 'NG7 1AA',
        source: { kind: 'thread', turnId: stored!.file.turns[0]!.id },
        by: 'scoping',
      });
      if (!fact.ok) throw new Error(fact.reason);
      const door = recordFact(stored!.file, {
        key: 'service_address',
        value: JSON.stringify({ line1: `${house} Other ${suffix}`, town: 'Beeston', postcode: 'NG7 1AA' }),
        source: { kind: 'thread', turnId: stored!.file.turns[0]!.id },
        by: 'scoping',
      });
      if (!door.ok) throw new Error(door.reason);
      const held = holdItem(stored!.file, {
        approver: { kind: 'human', id: 'ben' },
        asked: 'Can you take down the sycamore at the back?',
        reason: 'tree_work_priced_by_hand: tree work',
        missing: missingFor('tree_work_priced_by_hand'),
      });
      if (!held.ok) throw new Error(held.reason);
      const before = await jobOf(repair.jobId);
      expect(before.propertyId).not.toBe(second.propertyId);
      expect(before.tenantPartyId).toBeNull();

      const asked = await leadAgentFor(t.db, business, now).ports(stored!.file, {
        jobId: repair.jobId,
      } as never).tenantsRepair!();

      expect(asked).toBe(true);
      expect(await jobOf(repair.jobId)).toMatchObject({
        propertyId: second.propertyId,
        customerPartyId: second.landlordPartyId,
        tenantPartyId: repair.tenantPartyId,
      });
      // The home is proven and the payer is the landlord: once the tenant's days are in, the price
      // reaches that landlord and nobody else.
      const handPriced = await handPrice(repair.jobId);
      expect(handPriced).toMatchObject({ created: true });
      await approveOrEditQuote(t.db, business, {
        versionId: (await quoteOf(repair.jobId)).versionId,
        byPartyId: business.parties.operator,
      });
      await writesIn(repair.tenantPhone, 'I am in on Tuesday morning', lead('2027-06-08 am'));
      await runUntil(new Date(Date.now() + 60_000));
      expect(sentTo(secondPhone)[0]).toMatch(/https:\/\/quotes\.example\.invalid\/q\//);
      expect(sentTo(repair.landlordPhone)).toEqual([]);
      expect(sentTo(repair.tenantPhone).filter((body) => FIGURE_OR_LINK.test(body))).toEqual([]);
    },
    120_000,
  );

  // Intent: K9 (HAO-1716), a tenant of two homes who proves a full address that is none of them is paying for their own work there: the quote card is not held for a landlord.
  it('releases the quote card for a customer-paid address that is none of the tenant’s homes', async () => {
    goTo(Date.parse('2027-06-04T10:00:00Z'));
    const repair = await aReportedRepair('Can you take down the sycamore at the back?');
    await withBusiness(t.db, business, async (scope) => {
      for (const [n, address] of [
        ['Fay', '1 First Road, Beeston, NG7 1AA'],
        ['Gus', '2 Second Road, Beeston, NG7 1AA'],
      ] as const) {
        const landlord = await addLandlord(scope, {
          ...writing,
          name: `${n} Example`,
          phone: `+447700900${serial++}`,
          kind: 'landlord',
        });
        await addHome(scope, {
          ...writing,
          landlordId: landlord.landlordId,
          address,
          tenants: [{ name: 'Maya Example', phone: repair.tenantPhone }],
        });
      }
    });
    const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, repair.tenantPartyId));
    const turnId = stored!.file.turns[0]!.id;
    for (const [key, value] of [
      ['location', 'NG1 5AA'],
      ['service_address', JSON.stringify({ line1: '5 Own Road', town: 'Nottingham', postcode: 'NG1 5AA' })],
    ] as const) {
      const fact = recordFact(stored!.file, {
        key,
        value,
        source: { kind: 'thread', turnId },
        by: 'scoping',
      });
      if (!fact.ok) throw new Error(fact.reason);
    }
    const held = holdItem(stored!.file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'Can you take down the sycamore at the back?',
      reason: 'tree_work_priced_by_hand: tree work',
      missing: missingFor('tree_work_priced_by_hand'),
    });
    if (!held.ok) throw new Error(held.reason);
    const ports = leadAgentFor(t.db, business, now).ports(stored!.file, { jobId: repair.jobId } as never);

    expect(await ports.tenantsRepair!()).toBe(false);
    expect(await ports.homeUnproven!()).toBe(false);
    await expect(handPrice(repair.jobId)).resolves.toMatchObject({ created: true });
    expect(await jobOf(repair.jobId)).toMatchObject({ customerPartyId: repair.tenantPartyId });
  }, 120_000);

  // Intent: K9 (HAO-1716), a full address on the street of none of the tenant's homes is not their rental because a flat number matches: the price is not sent to that rental's landlord.
  it('keeps a customer-paid flat in another block of the same postcode out of the tenant’s rentals', async () => {
    goTo(Date.parse('2027-06-05T10:00:00Z'));
    const repair = await aReportedRepair('Can you take down the sycamore at the back?');
    const homes = await withBusiness(t.db, business, async (scope) => {
      const made: string[] = [];
      for (const [n, address] of [
        ['Hal', 'Flat 2, Rowan Court, Beeston, NG7 1AA'],
        ['Ida', 'Flat 9, Elm Court, Beeston, NG7 1AA'],
      ] as const) {
        const landlord = await addLandlord(scope, {
          ...writing,
          name: `${n} Example`,
          phone: `+447700900${serial++}`,
          kind: 'landlord',
        });
        const { propertyId } = await addHome(scope, {
          ...writing,
          landlordId: landlord.landlordId,
          address,
          tenants: [{ name: 'Maya Example', phone: repair.tenantPhone }],
        });
        made.push(propertyId);
      }
      return made;
    });
    const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, repair.tenantPartyId));
    const turnId = stored!.file.turns[0]!.id;
    for (const [key, value] of [
      ['location', 'NG7 1AA'],
      [
        'service_address',
        JSON.stringify({ line1: 'Flat 2', line2: 'Cedar Court', town: 'Beeston', postcode: 'NG7 1AA' }),
      ],
    ] as const) {
      const fact = recordFact(stored!.file, {
        key,
        value,
        source: { kind: 'thread', turnId },
        by: 'scoping',
      });
      if (!fact.ok) throw new Error(fact.reason);
    }
    const held = holdItem(stored!.file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'Can you take down the sycamore at the back?',
      reason: 'tree_work_priced_by_hand: tree work',
      missing: missingFor('tree_work_priced_by_hand'),
    });
    if (!held.ok) throw new Error(held.reason);
    const ports = leadAgentFor(t.db, business, now).ports(stored!.file, { jobId: repair.jobId } as never);

    expect(await ports.tenantsRepair!()).toBe(false);
    const job = await jobOf(repair.jobId);
    expect(homes).not.toContain(job.propertyId);
    expect(job).toMatchObject({ customerPartyId: repair.tenantPartyId, tenantPartyId: null });
  }, 120_000);

  // Intent: K9 (HAO-1716), the payer is the landlord of the home the tenant named: an exact address in other capitals is that rental, and an abbreviation two rentals could mean leaves the home unnamed, so nothing is sent on a guess.
  it.each([
    ['OTHER ROAD', 'the first rental'],
    ['Other Rd.', 'neither rental'],
    ['Other Rd.', 'neither rental once handed over'],
    ['Other Rd.', 'the address a customer saves from the quote page'],
  ])(
    'reads %s as %s when a tenant rents it under two spellings',
    async (written, who) => {
      goTo(Date.parse('2027-06-06T10:00:00Z'));
      const repair = await aReportedRepair('Can you take down the sycamore at the back?');
      const house = serial++;
      const homes = await withBusiness(t.db, business, async (scope) => {
        const made: { propertyId: string; landlordPartyId: string }[] = [];
        // The abbreviation's tenancy is the newest, so a first-match lookup would reach it before the exact one.
        for (const [n, spelling, started] of [
          ['Jon', 'Road', '2027-05-01T00:00:00Z'],
          ['Kit', 'Rd', '2027-05-02T00:00:00Z'],
        ] as const) {
          const landlord = await addLandlord(scope, {
            ...writing,
            name: `${n} Example`,
            phone: `+447700900${serial++}`,
            kind: 'landlord',
          });
          const { propertyId } = await addHome(scope, {
            ...writing,
            landlordId: landlord.landlordId,
            address: `${house} Other ${spelling}, Beeston, NG7 1AA`,
            tenants: [{ name: 'Maya Example', phone: repair.tenantPhone }],
            at: new Date(started),
          });
          made.push({ propertyId, landlordPartyId: landlord.partyId });
        }
        return made;
      });
      const stored = await withBusiness(t.db, business, (scope) =>
        openCaseFileOf(scope, repair.tenantPartyId),
      );
      const turnId = stored!.file.turns[0]!.id;
      for (const [key, value] of [
        ['location', 'NG7 1AA'],
        [
          'service_address',
          JSON.stringify({
            line1: `${house} ${who.includes('handed over') ? 'Other Road' : written}`,
            town: 'Beeston',
            postcode: 'NG7 1AA',
          }),
        ],
      ] as const) {
        const fact = recordFact(stored!.file, {
          key,
          value,
          source: { kind: 'thread', turnId },
          by: 'scoping',
        });
        if (!fact.ok) throw new Error(fact.reason);
      }
      const held = holdItem(stored!.file, {
        approver: { kind: 'human', id: 'ben' },
        asked: 'Can you take down the sycamore at the back?',
        reason: 'tree_work_priced_by_hand: tree work',
        missing: missingFor('tree_work_priced_by_hand'),
      });
      if (!held.ok) throw new Error(held.reason);
      const ports = leadAgentFor(t.db, business, now).ports(stored!.file, { jobId: repair.jobId } as never);

      const handed = await ports.tenantsRepair!();
      if (who === 'the first rental') {
        expect(handed).toBe(true);
        expect(await jobOf(repair.jobId)).toMatchObject({
          propertyId: homes[0]!.propertyId,
          customerPartyId: homes[0]!.landlordPartyId,
          tenantPartyId: repair.tenantPartyId,
        });
      } else if (who.includes('quote page')) {
        // A checkout saving a full address keeps what was typed, whichever rental it might be.
        const saved = await withBusiness(t.db, business, (scope) =>
          recordServiceAddress(scope, {
            jobId: repair.jobId,
            address: { line1: `${house} ${written}`, town: 'Beeston', postcode: 'NG7 1AA' },
            by: systemActor('lead'),
            paid: true,
          }),
        );
        expect(saved).toEqual({ recorded: true });
        const placedAt = (await jobOf(repair.jobId)).propertyId!;
        const [home] = await withBusiness(t.db, business, async (scope) =>
          scope.tx
            .select({ address: schema.properties.address })
            .from(schema.properties)
            .where(
              and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.id, placedAt)),
            ),
        );
        expect(home!.address).toMatchObject({ line1: `${house} ${written}` });
      } else if (who.includes('handed over')) {
        expect(handed).toBe(true);
        expect(await jobOf(repair.jobId)).toMatchObject({ tenantPartyId: repair.tenantPartyId });
        const fixed = recordFact(stored!.file, {
          key: 'service_address',
          value: JSON.stringify({ line1: `${house} ${written}`, town: 'Beeston', postcode: 'NG7 1AA' }),
          source: { kind: 'thread', turnId },
          by: 'scoping',
        });
        if (!fixed.ok) throw new Error(fixed.reason);
        const again = leadAgentFor(t.db, business, now).ports(stored!.file, {
          jobId: repair.jobId,
        } as never);
        expect(await again.homeUnproven!()).toBe(true);
        await expect(handPrice(repair.jobId)).rejects.toThrow(/more than one home/);
      } else {
        expect(handed).toBe(false);
        expect(await ports.homeUnproven!()).toBe(true);
        expect(await jobOf(repair.jobId)).toMatchObject({ customerPartyId: repair.tenantPartyId });
        await expect(handPrice(repair.jobId)).rejects.toThrow(/more than one home/);
      }
    },
    120_000,
  );

  /** Ben's quote card: the price previewed, then sent with the preview's key. */
  const handPrice = async (jobId: string) => {
    const request = {
      jobs: [
        {
          lineKey: 'tree',
          title: 'Take down the sycamore',
          category: 'general_fixing',
          minutes: 240,
          materials: [],
          steps: [],
          assumptions: [],
          notIncluded: [],
        },
      ],
    };
    const byPartyId = business.parties.operator;
    const preview = await previewManualQuote(t.db, business, { jobId, byPartyId, request });
    return startManualQuote(t.db, business, { jobId, byPartyId, request, previewKey: preview.previewKey });
  };

  // Intent: K9 (HAO-1716), a confirmed address that is not the tenant's rental is their own work: correcting a handed-over, unpriced tree enquiry to it makes the requester the payer again, and the landlord is not asked for days or sent the price.
  it('gives a handed-over tree enquiry back to its requester when it is corrected to an address they do not rent', async () => {
    goTo(Date.parse('2027-06-07T10:00:00Z'));
    const repair = await aReportedRepair('Can you take down the sycamore at the back?');
    const landlordPartyId = await withBusiness(t.db, business, async (scope) => {
      const landlord = await addLandlord(scope, {
        ...writing,
        name: 'Noor Example',
        phone: `+447700900${serial++}`,
        kind: 'landlord',
      });
      await addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '12 Fourth Road, Beeston, NG7 1AA',
        tenants: [{ name: 'Maya Example', phone: repair.tenantPhone }],
      });
      return landlord.partyId;
    });
    const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, repair.tenantPartyId));
    const turnId = stored!.file.turns[0]!.id;
    const say = (key: string, value: string) => {
      const fact = recordFact(stored!.file, {
        key,
        value,
        source: { kind: 'thread', turnId },
        by: 'scoping',
      });
      if (!fact.ok) throw new Error(fact.reason);
    };
    say('location', 'NG7 1AA');
    say('service_address', JSON.stringify({ line1: '12 Fourth Road', town: 'Beeston', postcode: 'NG7 1AA' }));
    const held = holdItem(stored!.file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'Can you take down the sycamore at the back?',
      reason: 'tree_work_priced_by_hand: tree work',
      missing: missingFor('tree_work_priced_by_hand'),
    });
    if (!held.ok) throw new Error(held.reason);
    const ports = leadAgentFor(t.db, business, now).ports(stored!.file, { jobId: repair.jobId } as never);
    expect(await ports.tenantsRepair!()).toBe(true);
    expect(await jobOf(repair.jobId)).toMatchObject({
      customerPartyId: landlordPartyId,
      tenantPartyId: repair.tenantPartyId,
    });

    say(
      'service_address',
      JSON.stringify({ line1: '7 Elsewhere Lane', town: 'Beeston', postcode: 'NG7 1AA' }),
    );
    const again = leadAgentFor(t.db, business, now).ports(stored!.file, { jobId: repair.jobId } as never);
    expect(await again.tenantsRepair!()).toBe(false);
    expect(await jobOf(repair.jobId)).toMatchObject({
      customerPartyId: repair.tenantPartyId,
      tenantPartyId: null,
    });
    await treeTeam();
    await expect(handPrice(repair.jobId)).resolves.toMatchObject({ created: true });
    expect(await jobOf(repair.jobId)).toMatchObject({ customerPartyId: repair.tenantPartyId });
    await watchUnsentQuotes(t.db, business, { now: now() });
    await runUntil(new Date(Date.now() + 30 * 60_000));
    expect(sentTo(repair.tenantPhone).filter((body) => QUOTE_LINK.test(body))).toHaveLength(1);
  }, 120_000);

  // Intent: K9 (HAO-1716), a tenancy that ends at the same home is no correction: the repair stays handed over, and the former tenant is sent no price link.
  it.each([
    ['Road', false, true, false, false],
    ['Rd', false, true, false, false],
    ['Rd', true, true, false, false],
    ['Rd', true, false, false, false],
    ['Road', true, false, true, false],
    ['Road', false, true, false, true],
    ['Road', true, true, false, true],
  ] as const)(
    "tree enquiry typed %s, another landlord's matching home %s, first tenancy ended %s, tenant names the second home %s, restates the same door another way %s: only a correction moves the repair",
    async (street, rival, ends, corrects, restates) => {
      const house =
        40 + (restates ? (rival ? 6 : 5) : corrects ? 4 : rival ? (ends ? 2 : 3) : street === 'Rd' ? 1 : 0);
      goTo(Date.parse('2027-06-08T10:00:00Z'));
      const repair = await aReportedRepair('Can you take down the sycamore at the back?');
      await withBusiness(t.db, business, async (scope) => {
        const landlord = await addLandlord(scope, {
          ...writing,
          name: 'Olu Example',
          phone: `+447700900${500 + house}`,
          kind: 'landlord',
        });
        await addHome(scope, {
          ...writing,
          landlordId: landlord.landlordId,
          address: `${house} Fifth Road, Beeston, NG7 1AA`,
          tenants: [{ name: 'Maya Example', phone: repair.tenantPhone }],
        });
      });
      const stored = await withBusiness(t.db, business, (scope) =>
        openCaseFileOf(scope, repair.tenantPartyId),
      );
      const turnId = stored!.file.turns[0]!.id;
      for (const [key, value] of [
        ['location', 'NG7 1AA'],
        [
          'service_address',
          JSON.stringify({ line1: `${house} Fifth ${street}`, town: 'Beeston', postcode: 'NG7 1AA' }),
        ],
      ] as const) {
        const fact = recordFact(stored!.file, {
          key,
          value,
          source: { kind: 'thread', turnId },
          by: 'scoping',
        });
        if (!fact.ok) throw new Error(fact.reason);
      }
      const held = holdItem(stored!.file, {
        approver: { kind: 'human', id: 'ben' },
        asked: 'Can you take down the sycamore at the back?',
        reason: 'tree_work_priced_by_hand: tree work',
        missing: missingFor('tree_work_priced_by_hand'),
      });
      if (!held.ok) throw new Error(held.reason);
      const ports = leadAgentFor(t.db, business, now).ports(stored!.file, { jobId: repair.jobId } as never);
      expect(await ports.tenantsRepair!()).toBe(true);
      const handed = await jobOf(repair.jobId);

      await withBusiness(t.db, business, async (scope) => {
        if (rival) {
          const other = await addLandlord(scope, {
            ...writing,
            name: 'Pat Example',
            phone: `+447700900${600 + house}`,
            kind: 'landlord',
          });
          await addHome(scope, {
            ...writing,
            landlordId: other.landlordId,
            address: `${house} Fifth Rd, Beeston, NG7 1AA`,
            tenants: [{ name: 'Maya Example', phone: repair.tenantPhone }],
          });
        }
        const tenancies = await liveTenanciesOf(scope, repair.tenantPartyId);
        const first = tenancies.find((tenancy) => tenancy.propertyId === handed.propertyId);
        if (ends) await endTenancy(scope, { tenancyId: first!.tenancyId, by });
      });
      if (restates) {
        const restated = recordFact(stored!.file, {
          key: 'service_address',
          value: JSON.stringify({ line1: `${house} Fifth Rd.`, town: 'Beeston', postcode: 'NG7 1AA' }),
          source: { kind: 'thread', turnId },
          by: 'scoping',
        });
        if (!restated.ok) throw new Error(restated.reason);
      }
      const again = leadAgentFor(t.db, business, now).ports(stored!.file, { jobId: repair.jobId } as never);
      await again.tenantsRepair!();
      if (corrects) {
        // The tenant now names the second landlord's exact home: the payer follows the home they proved.
        const named = recordFact(stored!.file, {
          key: 'service_address',
          value: JSON.stringify({ line1: `${house} Fifth Rd`, town: 'Beeston', postcode: 'NG7 1AA' }),
          source: { kind: 'thread', turnId },
          by: 'scoping',
        });
        if (!named.ok) throw new Error(named.reason);
        await leadAgentFor(t.db, business, now).ports(stored!.file, { jobId: repair.jobId } as never)
          .tenantsRepair!();
        const corrected = await jobOf(repair.jobId);
        expect(corrected.propertyId).not.toBe(handed.propertyId);
        expect(corrected.customerPartyId).not.toBe(handed.customerPartyId);
        expect(corrected.tenantPartyId).toBe(repair.tenantPartyId);
        return;
      }
      expect(await jobOf(repair.jobId)).toMatchObject({
        propertyId: handed.propertyId,
        customerPartyId: handed.customerPartyId,
        tenantPartyId: repair.tenantPartyId,
      });
      if (!ends) return;
      await treeTeam();
      await handPrice(repair.jobId);
      await watchUnsentQuotes(t.db, business, { now: now() });
      await runUntil(new Date(Date.now() + 30 * 60_000));
      expect(sentTo(repair.tenantPhone).filter((body) => QUOTE_LINK.test(body))).toEqual([]);
    },
    120_000,
  );

  // Intent: K9 (HAO-1716), a tenant of two homes who gives only a postcode has not proven which home: the payer is not guessed, and the desk asks.
  it('is not handed to a landlord on a postcode alone when the tenant has two homes, and the home stays to be asked for', async () => {
    goTo(Date.parse('2027-06-03T10:00:00Z'));
    const repair = await aReportedRepair('Can you take down the sycamore at the back?');
    await withBusiness(t.db, business, async (scope) => {
      const landlord = await addLandlord(scope, {
        ...writing,
        name: 'Erin Example',
        phone: `+447700900${serial++}`,
        kind: 'landlord',
      });
      await addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '11 Third Road, Beeston, NG7 1AA',
        tenants: [{ name: 'Maya Example', phone: repair.tenantPhone }],
      });
    });
    const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, repair.tenantPartyId));
    const fact = recordFact(stored!.file, {
      key: 'location',
      value: 'NG7 1AA',
      source: { kind: 'thread', turnId: stored!.file.turns[0]!.id },
      by: 'scoping',
    });
    if (!fact.ok) throw new Error(fact.reason);
    const held = holdItem(stored!.file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'Can you take down the sycamore at the back?',
      reason: 'tree_work_priced_by_hand: tree work',
      missing: missingFor('tree_work_priced_by_hand'),
    });
    if (!held.ok) throw new Error(held.reason);
    const ports = leadAgentFor(t.db, business, now).ports(stored!.file, { jobId: repair.jobId } as never);

    expect(await ports.tenantsRepair!()).toBe(false);
    expect(await ports.homeUnproven!()).toBe(true);
    expect(await jobOf(repair.jobId)).toMatchObject({
      customerPartyId: repair.tenantPartyId,
      tenantPartyId: null,
    });
    await expect(handPrice(repair.jobId)).rejects.toThrow(/more than one home/);
    expect(await jobOf(repair.jobId)).toMatchObject({ customerPartyId: repair.tenantPartyId });
  }, 120_000);
});

describe("a landlord's reply about a repair price", () => {
  const calling = (on: boolean) => setTestSetting(t.db, business, 'call.task_on_new_lead', on);
  beforeAll(() => calling(true));
  afterAll(() => calling(false));

  it('is answered by Handy from that repair’s quote, with no call raised for Ben', async () => {
    goTo(Date.parse('2027-01-18T10:00:00Z'));
    const repair = await aReportedRepair();
    await price(repair.jobId);
    await writesIn(repair.tenantPhone, 'I am in on Thursday morning', lead('2027-01-21 am'));
    await runUntil(new Date(Date.now() + 60_000));
    const { quoteId } = await quoteOf(repair.jobId);
    const before = sentTo(repair.landlordPhone).length;

    const seen: string[] = [];
    const answers = new FakeModelClient({
      router: (call) =>
        call.system === COMMUNICATION_SYSTEM
          ? { communication: { kind: 'none', confidence: 1 } }
          : routerReading(),
      lead: ({ system, messages }) => {
        seen.push(JSON.stringify({ system, messages }));
        const results = messages?.filter((message) => message.role === 'tool_results').length ?? 0;
        if (results === 0) return { tools: [{ name: 'read_quote', input: { quote_ref: quoteId } }] };
        if (results === 1)
          return {
            tools: [
              { name: 'send_message', input: { text: 'It covers rehanging the back door.', template: null } },
            ],
          };
        return { final: { rationale: 'Answered from the quote.', outcome: 'replied', declined: false } };
      },
    });
    pass(10 * 60_000);
    const reply = await writesIn(repair.landlordPhone, 'What does that price cover?', answers);

    expect(seen[0]).toContain(`quote_ref ${quoteId}`);
    expect(seen[1]).toContain('Rehang the back door');
    expect(sentTo(repair.landlordPhone).slice(before).join('\n')).toContain('rehanging the back door');
    expect(await callsFor(reply.conversationId)).toEqual([]);
  }, 120_000);

  // The approved landlord plan (tenant repairs), which the approved plan for quotes to send themselves
  // (December 2026) leaves as it was: none of a tenant's days to book is the operator's.
  it('leaves the card for none of the tenant’s days where it is, though the diary read has no day', async () => {
    goTo(Date.parse('2027-01-20T10:00:00Z'));
    const repair = await aReportedRepair();
    await price(repair.jobId);
    await writesIn(repair.tenantPhone, 'I am in on Thursday morning', lead('2027-01-21 am'));
    await runUntil(new Date(Date.now() + 60_000));
    const { quoteId, versionId } = await quoteOf(repair.jobId);
    // The job is held by a handyman who works no day.
    const holder = await addTestHandyman(t.db, business, { skills: ['door_fitting'], days: [], now: now() });
    const key = exceptionKey.noBookableDates(versionId);
    await withBusiness(t.db, business, async (scope) => {
      await assignLead(scope, { jobId: repair.jobId, contractorPartyId: holder, by }, now());
      await raiseNoBookableDates(scope, { jobId: repair.jobId, versionId, by, at: now() });
    });

    pass(10 * 60_000);
    const asks = new FakeModelClient({
      router: (call) =>
        call.system === COMMUNICATION_SYSTEM
          ? { communication: { kind: 'none', confidence: 1 } }
          : routerReading(),
      lead: ({ messages }) => {
        const results = messages?.filter((message) => message.role === 'tool_results').length ?? 0;
        if (results === 0) return { tools: [{ name: 'read_quote', input: { quote_ref: quoteId } }] };
        if (results === 1)
          return { tools: [{ name: 'send_message', input: { text: 'Here it is.', template: null } }] };
        return { final: { rationale: 'Read the quote.', outcome: 'replied', declined: false } };
      },
    });
    await writesIn(repair.landlordPhone, 'What days are there?', asks);
    await watchUnsentQuotes(t.db, business, { now: now() });

    expect(await withBusiness(t.db, business, (scope) => openException(scope, key))).not.toBeNull();
    expect(
      await t.admin(
        "select 1 from events where business_id = $1 and subject_id = $2 and type like 'quote.%dates_found'",
        [business.businessId, versionId],
      ),
    ).toEqual([]);
  }, 120_000);

  // Review finding: a price long past its reminders must not keep their next enquiry from being rung.
  it('leaves a new enquiry to be rung once an old price is no longer chased', async () => {
    goTo(Date.parse('2027-01-19T10:00:00Z'));
    const repair = await aReportedRepair();
    await price(repair.jobId);
    await writesIn(repair.tenantPhone, 'I am in on Thursday morning', lead('2027-01-28 am'));
    await runUntil(new Date(Date.now() + 60_000));

    goTo(Date.parse('2027-01-23T10:00:00Z'));
    const enquiry = await writesIn(
      repair.landlordPhone,
      'Could someone paint the hallway at my own house too?',
      new FakeModelClient({
        router: (call) =>
          call.system === COMMUNICATION_SYSTEM
            ? { communication: { kind: 'none', confidence: 1 } }
            : routerReading(),
        lead: () => ({ final: { rationale: 'Left for the call.', outcome: 'silent', declined: false } }),
      }),
    );

    expect(await callsFor(enquiry.conversationId)).toHaveLength(1);
  }, 120_000);
});

/** The tenant moves from the home they reported at to another landlord's. */
const tenantMoves = (repair: { tenantPartyId: string; tenantPhone: string }, serialNumber: number) =>
  withBusiness(t.db, business, async (scope) => {
    const [tenancy] = await liveTenanciesOf(scope, repair.tenantPartyId);
    const landlord = await addLandlord(scope, {
      ...writing,
      name: 'Alex Example',
      phone: `+447700900${serialNumber}`,
      kind: 'landlord',
    });
    const { propertyId } = await addHome(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      address: `${serialNumber} Other Road, Beeston, NG9 2AB`,
      tenants: [{ name: 'Maya Example', phone: repair.tenantPhone }],
    });
    await endTenancy(scope, { tenancyId: tenancy!.tenancyId, by });
    return { propertyId, landlordPartyId: landlord.partyId };
  });

describe('a tenant who rents from somebody else by now', () => {
  it('is not a reason to go on chasing the old landlord for a price already sent', async () => {
    goTo(Date.parse('2027-01-25T10:00:00Z'));
    const repair = await aReportedRepair();
    await price(repair.jobId);
    await writesIn(repair.tenantPhone, 'I am in on Thursday morning', lead('2027-01-28 am'));
    await runUntil(new Date(Date.now() + 60_000));
    expect(sentTo(repair.landlordPhone)).toHaveLength(1);

    await tenantMoves(repair, 691);
    await runUntil(new Date(Date.now() + 30 * HOUR));

    expect(sentTo(repair.landlordPhone)).toHaveLength(1);
  }, 120_000);

  it('moves a repair not yet priced to the new landlord once the job is at the new home', async () => {
    goTo(Date.parse('2027-02-01T10:00:00Z'));
    const repair = await aReportedRepair();
    const handOver = () =>
      withBusiness(t.db, business, (scope) => handRepairToLandlord(scope, { jobId: repair.jobId, by }));
    await handOver();
    expect((await jobOf(repair.jobId)).customerPartyId).toBe(repair.landlordPartyId);

    const next = await tenantMoves(repair, 692);
    await moveJob(repair.jobId, next.propertyId);

    expect(await handOver()).toBe(true);
    expect(await jobOf(repair.jobId)).toMatchObject({
      customerPartyId: next.landlordPartyId,
      tenantPartyId: repair.tenantPartyId,
    });
  }, 120_000);
});

describe("a tenant's emergency", () => {
  it('gets the tenant the safety steps and tells that landlord at once, once a day', async () => {
    goTo(Date.parse('2027-02-08T10:00:00Z'));
    const repair = await aReportedRepair();

    await writesIn(repair.tenantPhone, 'Water is pouring through my kitchen ceiling');
    await runUntil(new Date(Date.now() + 60_000));

    expect(sentTo(repair.tenantPhone).join('\n')).toMatch(/stopcock/i);
    const told = sentTo(repair.landlordPhone);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('emergency');
    expect(told[0]).toContain('Test Road');

    pass(10 * 60_000);
    await writesIn(repair.tenantPhone, 'There is water pouring through the ceiling still');
    await runUntil(new Date(Date.now() + 60_000));
    expect(sentTo(repair.landlordPhone)).toHaveLength(1);
  }, 120_000);

  it('tries the landlord again when the first notice to them does not go', async () => {
    goTo(Date.parse('2027-02-15T10:00:00Z'));
    const repair = await aReportedRepair();
    let refused = 0;
    const refuseFirst =
      <M extends { to: string }>(send: (message: M) => Promise<{ id: string }>) =>
      async (message: M) => {
        if (message.to.endsWith(repair.landlordPhone) && refused++ === 0)
          throw new ProviderSendError('the wire refused this once', null, 400);
        return send(message);
      };
    const sms = providers.messaging.sendSms.bind(providers.messaging);
    const whatsapp = providers.messaging.sendWhatsApp.bind(providers.messaging);
    const spies = [
      vi.spyOn(providers.messaging, 'sendSms').mockImplementation(refuseFirst(sms)),
      vi.spyOn(providers.messaging, 'sendWhatsApp').mockImplementation(refuseFirst(whatsapp)),
    ];

    await writesIn(repair.tenantPhone, 'Water is pouring through my kitchen ceiling');
    await runUntil(new Date(Date.now() + 60_000));
    expect(sentTo(repair.landlordPhone)).toEqual([]);
    await runUntil(new Date(Date.now() + HOUR));
    for (const spy of spies) spy.mockRestore();

    expect(refused).toBeGreaterThan(1);
    expect(sentTo(repair.landlordPhone)).toHaveLength(1);
    expect(sentTo(repair.landlordPhone)[0]).toContain('emergency');
  }, 120_000);

  // Intent (a reported defect: a queued send had fewer keys than its job has tries, so a provider
  // refusing sends for longer than its first few tries left the later ones nothing to send with).
  it('tells the landlord on the last try of its job while Twilio refuses every send to them before it', async () => {
    goTo(Date.parse('2027-02-22T10:00:00Z'));
    const repair = await aReportedRepair();
    const tries = queueMaxAttempts('landlord.emergency_notice');
    // One send to the landlord a try: the job ending done on its last try shows the count held.
    let toLandlord = 0;
    const suspended =
      <M extends { to: string }>(send: (message: M) => Promise<{ id: string }>) =>
      async (message: M) => {
        if (message.to.endsWith(repair.landlordPhone) && ++toLandlord < tries)
          throw new ProviderSendError('Account not active', 20005, 401);
        return send(message);
      };
    const sms = providers.messaging.sendSms.bind(providers.messaging);
    const whatsapp = providers.messaging.sendWhatsApp.bind(providers.messaging);
    const spies = [
      vi.spyOn(providers.messaging, 'sendSms').mockImplementation(suspended(sms)),
      vi.spyOn(providers.messaging, 'sendWhatsApp').mockImplementation(suspended(whatsapp)),
    ];

    await writesIn(repair.tenantPhone, 'Water is pouring through my kitchen ceiling');
    await runUntil(new Date(Date.now() + 60_000));
    // The queue's backoff, 30 seconds doubling, spaces its eight tries over a little more than an hour.
    await runUntil(new Date(Date.now() + 2 * HOUR));
    for (const spy of spies) spy.mockRestore();

    expect(sentTo(repair.landlordPhone)).toEqual([expect.stringContaining('emergency')]);
    expect(
      await t.admin(
        `select status, attempts from queue.jobs
          where business_id = $1 and type = 'landlord.emergency_notice' order by created_at desc limit 1`,
        [business.businessId],
      ),
    ).toEqual([{ status: 'done', attempts: tries }]);
  }, 120_000);
});

describe("a landlord's message about which home it is", () => {
  it('names the home in the fixed words, once those words are approved', async () => {
    goTo(Date.parse('2027-03-08T10:00:00Z'));
    await withBusiness(t.db, business, (scope) =>
      writeSetting(scope, {
        key: APPROVED_TEMPLATE_SETTING,
        value: { [QUOTE_READY_TEMPLATE]: { approved: true, id: `HX${'5'.repeat(32)}` } },
        by,
      }),
    );
    const repair = await aReportedRepair();
    await price(repair.jobId);
    await writesIn(repair.tenantPhone, 'I am in on Thursday morning', lead('2027-03-11 am'));
    await runUntil(new Date(Date.now() + 60_000));

    expect(sentTo(repair.landlordPhone)).toEqual([
      expect.stringContaining(`the repair at ${repair.address.split(',')[0]}`),
    ]);
  }, 120_000);

  // The landlord is told, in words Meta approved for them, what the fixed words inside their window
  // say: whose repair, at which home, and the days it can be booked on.
  it("sends a landlord outside their window their own approved words: the tenant's home, the job and their days", async () => {
    goTo(Date.parse('2027-03-15T10:00:00Z'));
    const LANDLORD_SID = `HX${'6'.repeat(32)}`;
    await withBusiness(t.db, business, (scope) =>
      writeSetting(scope, {
        key: APPROVED_TEMPLATE_SETTING,
        value: {
          [QUOTE_READY_TEMPLATE]: { approved: true, id: `HX${'5'.repeat(32)}` },
          [LANDLORD_PRICE_TEMPLATE]: { approved: true, id: LANDLORD_SID },
        },
        by,
      }),
    );
    const repair = await aReportedRepair();
    // The title the desk gives the job from its scoped line, as the enquiry's projection writes it.
    await retitle(repair.jobId, 'Rehang the back door');
    await price(repair.jobId);
    await writesIn(repair.tenantPhone, 'I am in on Thursday morning', lead('2027-03-18 am'));
    await runUntil(new Date(Date.now() + 60_000));

    const link = await withBusiness(t.db, business, (scope) => findQuoteLinkForJob(scope, repair.jobId));
    const toLandlord = providers.messaging.sent.filter((message) =>
      message.to.endsWith(repair.landlordPhone),
    );
    expect(toLandlord).toEqual([
      expect.objectContaining({
        channel: 'whatsapp',
        template: {
          id: LANDLORD_SID,
          variables: {
            '1': 'Robin',
            '2': repair.address,
            '3': 'rehang the back door',
            '4': 'Thursday 18 March 2027, morning',
            '5': link!.token,
          },
        },
        body: `Hi Robin, this is Handy Services. Your tenant at ${repair.address} has reported a repair, and the price for rehang the back door is ready. You can approve it and pay the deposit on the link. Your tenant is in on Thursday 18 March 2027, morning. Any questions, just reply here.`,
      }),
    ]);
  }, 120_000);
});

describe("a tenant's repair within the limit on the landlord's plan", () => {
  /** A reported repair at a home whose landlord has joined the plan, with the starting limits. */
  async function onThePlan(words?: string, joinedDaysAgo = 0) {
    // A handyman whose diary is fresh at this date: one nobody has vouched for lately offers no day.
    const handyman = await addTestHandyman(t.db, business, { skills: ['door_fitting'], now: now() });
    await withBusiness(t.db, business, (scope) =>
      vetHandyman(scope, { partyId: handyman, approved: true, insuredUntil: '2028-01-01', by }, now()),
    );
    const repair = await aReportedRepair(words);
    const [landlord] = await withBusiness(t.db, business, (scope) =>
      scope.tx
        .select({ id: schema.landlords.id })
        .from(schema.landlords)
        .where(
          and(
            eq(schema.landlords.businessId, scope.businessId),
            eq(schema.landlords.partyId, repair.landlordPartyId),
          ),
        ),
    );
    // Placed on the map, as a postcode lookup places a home, so a handyman's diary can offer it a day.
    await withBusiness(t.db, business, async (scope) => {
      await scope.tx
        .update(schema.properties)
        .set({ ...TEST_CENTRE, locationSource: 'postcode' })
        .where(
          and(
            eq(schema.properties.businessId, scope.businessId),
            eq(schema.properties.id, repair.propertyId),
          ),
        );
      await appendEvent(scope, {
        type: 'property.address_recorded',
        actor: by,
        subjectId: repair.propertyId,
        payload: {},
        idempotencyKey: `tenant-repair-test:placed:${repair.propertyId}`,
      });
    });
    await joinedPlan(t.db, business, {
      landlordId: landlord!.id,
      propertyIds: [repair.propertyId],
      at: new Date(Date.now() - joinedDaysAgo * 24 * HOUR),
      provider: payments,
    });
    return { ...repair, landlordId: landlord!.id };
  }

  /** Price the repair, as a scope the pricing agent is sure of, and let the worker run. */
  async function priced(repair: Awaited<ReturnType<typeof onThePlan>>, pence: number) {
    await price(repair.jobId, { pence });
    // The pricing agent's word that the scope is clear, which the stand-in pricing gives none of.
    const { quoteId } = await quoteOf(repair.jobId);
    await withBusiness(t.db, business, (scope) =>
      judgeInstantPrice(scope, {
        quoteId,
        jobId: repair.jobId,
        scopeVersion: 1,
        modelConfident: true,
        note: null,
        lineConfidences: [0.95],
        openQuestionImpacts: [],
        by,
        attemptKey: `tenant-repair-test:${repair.jobId}`,
        now: now(),
      }),
    );
    await runUntil(new Date(Date.now() + 30 * 60_000));
  }

  /** `priced`, then the tenant gives the morning of `day` and the worker runs again. */
  async function pricedWithADay(repair: Awaited<ReturnType<typeof onThePlan>>, pence: number, day: string) {
    await priced(repair, pence);
    await writesIn(repair.tenantPhone, 'I am in on Thursday morning', lead(`${day} am`));
    expect((await jobOf(repair.jobId)).tenantDays).toEqual([{ day, slot: 'am' }]);
    await runUntil(new Date(Date.now() + 60_000));
    // What the booking itself queues.
    pass(60_000);
    await queuePass();
  }

  const chargedFor = (jobId: string) =>
    payments.cardCharges().filter((charge) => 'jobId' in charge.about && charge.about.jobId === jobId);

  const bookedDays = async (jobId: string) =>
    (
      await t.admin<{ day: string }>(
        "select to_char(first_day, 'YYYY-MM-DD') as day from bookings where business_id = $1 and job_id = $2",
        [business.businessId, jobId],
      )
    ).map((row) => row.day);

  it('books the tenant’s day, takes the deposit from the saved card and tells the landlord', async () => {
    goTo(Date.parse('2027-04-05T10:00:00Z'));
    const repair = await onThePlan();
    await pricedWithADay(repair, 9_000, '2027-04-08');

    expect((await jobOf(repair.jobId)).stage).toBe('scheduled');
    expect(await bookedDays(repair.jobId)).toEqual(['2027-04-08']);
    expect(chargedFor(repair.jobId)).toHaveLength(1);
    // Neither landlord nor Handy has written on WhatsApp, so both notices go as texts.
    const told = sentTo(repair.landlordPhone).join('\n');
    expect(told).toContain('you are on the Handy Services landlord plan');
    expect(told).toContain('we have booked it and taken the £27.00 deposit from your saved card');
    expect(sentTo(repair.tenantPhone).filter((body) => FIGURE_OR_LINK.test(body))).toEqual([]);
  }, 120_000);

  it('asks the landlord, taking nothing, when the price is over their limit', async () => {
    goTo(Date.parse('2027-04-12T10:00:00Z'));
    const repair = await onThePlan();
    await pricedWithADay(repair, 18_000, '2027-04-15');

    // The joining notice and the price, and nothing about a booking.
    expect(sentTo(repair.landlordPhone)).toHaveLength(2);
    expect(sentTo(repair.landlordPhone).filter((body) => body.includes('booked it'))).toEqual([]);
    expect(chargedFor(repair.jobId)).toEqual([]);
    expect(await bookedDays(repair.jobId)).toEqual([]);
  }, 120_000);

  /** Price locks begun on a job's quote: a landlord's starts when they open the price. */
  const locksOf = async (jobId: string) =>
    (
      await t.admin(
        'select 1 from quote_price_locks l join quote_versions v on v.id = l.quote_version_id join quotes q on q.id = v.quote_id where q.business_id = $1 and q.job_id = $2',
        [business.businessId, jobId],
      )
    ).length;

  it('starts no price lock where no handyman can start on the tenant’s day', async () => {
    goTo(Date.parse('2027-04-26T10:00:00Z'));
    const repair = await onThePlan();
    // A Sunday, which nobody's week has.
    await pricedWithADay(repair, 9_000, '2027-05-02');

    expect(await bookedDays(repair.jobId)).toEqual([]);
    expect(chargedFor(repair.jobId)).toEqual([]);
    expect(await locksOf(repair.jobId)).toBe(0);
  }, 120_000);

  /** Ben's escalation cards for this repair's tenant's emergency, not those other tests left open. */
  const urgentCards = async (repair: { jobId: string }) =>
    (await withBusiness(t.db, business, listOpenExceptions)).filter(
      (card) =>
        card.kind === 'escalation' &&
        card.jobId === repair.jobId &&
        JSON.stringify(card.context).includes('urgent'),
    );

  /** The words of the desk's emergency note on this repair's case file, which the plan's booker reads. */
  const emergencyNotesOf = async (repair: { jobId: string }) =>
    (
      await t.admin<{ value: string }>(
        `select f->>'value' as value from case_files c, jsonb_array_elements(c.record->'facts') f
          where c.business_id = $1 and c.job_id = $2 and f->>'key' = 'ben_notified:lead_flag'`,
        [business.businessId, repair.jobId],
      )
    ).map((row) => row.value);

  const planIdOf = async (landlordId: string) =>
    (
      await withBusiness(t.db, business, (scope) =>
        scope.tx
          .select({ id: schema.landlordPlans.id })
          .from(schema.landlordPlans)
          .where(
            and(
              eq(schema.landlordPlans.businessId, scope.businessId),
              eq(schema.landlordPlans.landlordId, landlordId),
            ),
          ),
      )
    )[0]!.id;

  /** Days a job holds or has booked: a day let go after a declined card is none. */
  const liveDays = async (jobId: string) =>
    (
      await t.admin<{ day: string }>(
        "select to_char(first_day, 'YYYY-MM-DD') as day from bookings where business_id = $1 and job_id = $2 and status <> 'released'",
        [business.businessId, jobId],
      )
    ).map((row) => row.day);

  /** What a price the landlord is left to answer looks like: no booking, no deposit, no notice of one. */
  const leftToTheLandlord = async (repair: Awaited<ReturnType<typeof onThePlan>>) => {
    expect(await liveDays(repair.jobId)).toEqual([]);
    expect(chargedFor(repair.jobId)).toEqual([]);
    expect((await jobOf(repair.jobId)).stage).not.toBe('scheduled');
    expect(sentTo(repair.landlordPhone).filter((body) => body.includes('booked it'))).toEqual([]);
  };

  /**
   * The landlord is left the price to answer: it reached them as the approved WhatsApp notice when
   * they have one in the file's settings, otherwise as a text with the quote link.
   */
  const priceReachedLandlord = (repair: { landlordPhone: string }) =>
    expect(
      sentTo(repair.landlordPhone).some((body) => /your quote is ready|the price for .+ is ready/.test(body)),
    ).toBe(true);

  it('asks the landlord when they have left the plan and no card is saved', async () => {
    goTo(Date.parse('2027-06-07T10:00:00Z'));
    const repair = await onThePlan();
    const planId = await planIdOf(repair.landlordId);
    await withBusiness(t.db, business, (scope) => leavePlan(scope, { planId, leave: true, by, now: now() }));
    await pricedWithADay(repair, 9_000, '2027-06-10');

    await leftToTheLandlord(repair);
    priceReachedLandlord(repair);
  }, 120_000);

  it('asks the landlord while a month of the plan is unpaid', async () => {
    goTo(Date.parse('2027-06-14T10:00:00Z'));
    // Joined 35 days ago, so the second month fell due and the card was declined.
    const repair = await onThePlan(undefined, 35);
    payments.declineCards('insufficient_funds');
    try {
      await runLandlordPlanClock({ db: t.db, context: business, provider: payments }, now());
    } finally {
      payments.declineCards(null);
    }
    await pricedWithADay(repair, 9_000, '2027-06-17');

    await leftToTheLandlord(repair);
    priceReachedLandlord(repair);
  }, 120_000);

  it('asks the landlord when the bank declines the deposit', async () => {
    goTo(Date.parse('2027-06-21T10:00:00Z'));
    const repair = await onThePlan();
    payments.declineCards('insufficient_funds');
    try {
      await pricedWithADay(repair, 9_000, '2027-06-24');
    } finally {
      payments.declineCards(null);
    }

    await leftToTheLandlord(repair);
    priceReachedLandlord(repair);
    expect(await jobOf(repair.jobId)).toMatchObject({ tenantDays: [{ day: '2027-06-24', slot: 'am' }] });
  }, 120_000);

  it('waits for the landlord, whatever the tenant wrote, when an emergency is over the emergency limit', async () => {
    goTo(Date.parse('2027-06-28T10:00:00Z'));
    const repair = await onThePlan('Water is pouring through my kitchen ceiling');
    // The landlord keeps their emergency limit under the £180 price.
    const planId = await planIdOf(repair.landlordId);
    await withBusiness(t.db, business, (scope) =>
      setPlanLimits(scope, {
        planId,
        spendingLimitPence: 5_000,
        emergencyLimitPence: 10_000,
        by,
        now: now(),
      }),
    );
    await priced(repair, 18_000);

    await leftToTheLandlord(repair);
    expect((await jobOf(repair.jobId)).tenantDays).toBeNull();
    // The emergency is on Ben's list as a note, not a card (the founder's strict hand-off rule); the
    // note is what tells the booker it is an emergency, so the wait above is for the limit.
    expect((await emergencyNotesOf(repair)).some((note) => note.startsWith('emergency (water)'))).toBe(true);
    expect(await urgentCards(repair)).toEqual([]);
  }, 120_000);

  it("books an emergency the desk noted on the tenant's file before the job was set on it", async () => {
    goTo(Date.parse('2027-05-17T10:00:00Z'));
    const repair = await onThePlan('Water is pouring through my kitchen ceiling');
    // A which-job emergency is noted on a file that carries no job.
    await withBusiness(t.db, business, async (scope) => {
      const [file] = await scope.tx
        .update(schema.caseFiles)
        .set({ jobId: null })
        .where(
          and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.jobId, repair.jobId)),
        )
        .returning({ id: schema.caseFiles.id });
      await appendEvent(scope, {
        type: 'casefile.recorded',
        actor: by,
        subjectId: file!.id,
        payload: { revision: 9_999, stage: 'enquiry', open: true },
        idempotencyKey: `tenant-repair-test:unjob:${file!.id}`,
      });
    });
    await priced(repair, 18_000);

    expect((await jobOf(repair.jobId)).stage).toBe('scheduled');
    expect(await bookedDays(repair.jobId)).toEqual(['2027-05-18']);
  }, 120_000);

  it("does not count an old emergency note on a tenant's file the desk has saved since", async () => {
    goTo(Date.parse('2027-05-24T10:00:00Z'));
    const repair = await onThePlan();
    const [turn] = await t.admin<{ id: string; conversation_id: string }>(
      `select id, conversation_id from turns where business_id = $1 and party_identifier_id is not null
        and conversation_id in (select id from conversations where party_id = $2) limit 1`,
      [business.businessId, repair.tenantPartyId],
    );
    await withBusiness(t.db, business, async (scope) => {
      const [file] = await scope.tx
        .update(schema.caseFiles)
        .set({ jobId: null })
        .where(
          and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.jobId, repair.jobId)),
        )
        .returning({ id: schema.caseFiles.id });
      await appendEvent(scope, {
        type: 'casefile.recorded',
        actor: by,
        subjectId: file!.id,
        payload: { revision: 9_999, stage: 'enquiry', open: true },
        idempotencyKey: `tenant-repair-test:unjob-old:${file!.id}`,
      });
      // Written weeks ago about another matter, then the file is saved again today.
      await noteEmergency(scope, {
        partyId: repair.tenantPartyId,
        conversationId: turn!.conversation_id,
        turnId: turn!.id,
        words: emergencyNote('water', ': the safety advice sent'),
        by,
        at: new Date(now().getTime() - 30 * 24 * HOUR),
      });
      const held = (await openCaseFilesOf(scope, repair.tenantPartyId, true)).find(
        (open) => open.conversationId === turn!.conversation_id,
      );
      await saveCaseFile(scope, held!, { by, now: now() });
    });
    await priced(repair, 18_000);

    expect((await jobOf(repair.jobId)).stage).not.toBe('scheduled');
    expect(await bookedDays(repair.jobId)).toEqual([]);
  }, 120_000);

  it('books an emergency within the emergency limit for the next day, waiting for no tenant day', async () => {
    goTo(Date.parse('2027-05-10T10:00:00Z'));
    const repair = await onThePlan('Water is pouring through my kitchen ceiling');
    // Over the spending limit, under the emergency one.
    await priced(repair, 18_000);

    expect((await jobOf(repair.jobId)).tenantDays).toBeNull();
    expect((await jobOf(repair.jobId)).stage).toBe('scheduled');
    expect(await bookedDays(repair.jobId)).toEqual(['2027-05-11']);
    expect(chargedFor(repair.jobId)).toHaveLength(1);
    const told = sentTo(repair.landlordPhone);
    expect(told.join('\n')).toContain('we have booked it and taken the £54.00 deposit from your saved card');
    // The emergency is on Ben's list as a note, not a card.
    expect((await emergencyNotesOf(repair)).some((note) => note.startsWith('emergency (water)'))).toBe(true);
    expect(await urgentCards(repair)).toEqual([]);

    // With no tenant day to keep to, the landlord can still move the visit to any day with room.
    const picker = await withBusiness(t.db, business, (scope) =>
      dateChangePicker(scope, repair.jobId, now()),
    );
    expect(picker.dates.map((entry) => entry.day)).toContain('2027-05-14');
    await withBusiness(t.db, business, (scope) =>
      holdDateChange(
        scope,
        {
          jobId: repair.jobId,
          day: '2027-05-14',
          slot: picker.dates.find((entry) => entry.day === '2027-05-14')!.slots[0]!,
          by,
        },
        now(),
      ),
    );

    // Days that reach the job afterwards send no price to approve and leave Ben nothing to send.
    await withBusiness(t.db, business, (scope) =>
      recordTenantDays(scope, {
        jobId: repair.jobId,
        days: [{ day: '2027-05-13', slot: 'am' }],
        by,
        at: now(),
      }),
    );
    await runUntil(new Date(Date.now() + 30 * 60_000));
    expect(sentTo(repair.landlordPhone)).toEqual(told);
    const { versionId } = await quoteOf(repair.jobId);
    expect(
      await withBusiness(t.db, business, (scope) => readUnsentQuote(scope, versionId, now())),
    ).toBeNull();
    const onScreen = await withBusiness(t.db, business, (scope) =>
      readUnsentQuotes(scope, [versionId], now()),
    );
    expect([...onScreen]).toEqual([]);
  }, 120_000);
});

/**
 * A tenant's danger-now emergency at a landlord-plan home outside daytime, with someone on call: a
 * make-safe visit at the founder's emergency rate, paid from the saved card within £250, offered for
 * ten minutes to each on-call handyman and then to Ben (HAO-765, piece 3; the captain's "round the
 * clock, bank holidays included" and "if nobody accepts, today's path"). The journey
 * night-make-safe plays the same visit beat by beat at the end.
 */
const DESK_ANSWER: QuoteAgentOutput = {
  lines: [
    {
      line_key: null,
      description: 'Rehang the back door',
      hours: 1,
      materials: [],
      confidence: 0.9,
      category: 'door_fitting',
      not_included: [],
      assumptions: [],
    },
  ],
  open_questions: [{ question: 'Is the frame rotten?', impact: 'high', field: null }],
  no_catalogue_match: [],
  explanation: 'We will rehang the door.',
};

const REST_ANSWER: QuoteAgentOutput = {
  lines: [
    {
      line_key: null,
      description: 'Replace the cracked cast iron stack behind the bath',
      hours: 3,
      materials: [],
      confidence: 0.8,
      category: 'door_fitting',
      not_included: [],
      assumptions: [],
    },
  ],
  open_questions: [],
  no_catalogue_match: [],
  explanation: 'We will replace the cracked stack.',
};

describe('a night make-safe visit for a tenant’s emergency', () => {
  const MIN = 60_000;
  const NIGHT_PAY_PENCE = 3_800;
  let onCall: string[];

  // Set by the first home reported with a rate, so the one test of a business without it runs before.
  let rateSet = false;
  const ensureRate = async () => {
    if (rateSet) return;
    rateSet = true;
    await withBusiness(t.db, business, (scope) =>
      setQuotingSetting(
        scope,
        'quoting.emergency_rate',
        { version: 2, hourlyPence: 9_000, minimumChargePence: 9_000 },
        by,
      ),
    );
  };

  beforeAll(async () => {
    onCall = [
      await addTestHandyman(t.db, business, {
        skills: ['door_fitting'],
        displayName: 'Ada Nightly',
        now: now(),
      }),
      await addTestHandyman(t.db, business, {
        skills: ['door_fitting'],
        displayName: 'Bo Nightly',
        now: now(),
      }),
    ];
    await withBusiness(t.db, business, async (scope) => {
      await setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', by);
      // A handyman's ask goes out of the WhatsApp window only as the approved notice template, which needs the app's origin.
      await writeSetting(scope, { key: 'app.public_origin', value: 'https://quotes.example.invalid', by });
      await writeSetting(scope, {
        key: APPROVED_TEMPLATE_SETTING,
        value: { [HANDYMAN_NOTICE_TEMPLATE]: { approved: true, id: `HX${'6'.repeat(32)}` } },
        by,
      });
    });
    for (const [index, partyId] of onCall.entries())
      await withBusiness(t.db, business, async (scope) => {
        await addIdentifier(scope, {
          partyId,
          address: { kind: 'phone_e164', value: `+44163296050${index}` },
          source: 'staff',
          by,
        });
        await vetHandyman(scope, { partyId, approved: true, insuredUntil: '2028-01-01', by }, now());
        // What a handyman needs before he can be paid, so accepting a visit is not refused as unpayable.
        await setContractorTaxProfile(scope, {
          partyId,
          legalName: 'Night Handyman',
          address: { line1: '2 Test Street', town: 'Nottingham', postcode: 'NG1 1AA' },
          utr: '0000000002',
          cisStatus: 'registered_net',
          cisVerificationReference: 'V0000000002',
          cisVerifiedAt: now(),
          by,
        });
        await acceptContractorAgreement(scope, { partyId, acceptedAt: now(), by: partyActor(partyId) });
      });
  });

  const mark = (night: string, parties = onCall) =>
    withBusiness(t.db, business, async (scope) => {
      for (const partyId of parties) await setOnCallNight(scope, { partyId, night, by }, now());
    });

  /** A plan home with a water emergency reported, priced as the standing price would be. */
  async function reported(
    words = 'Water is pouring through my kitchen ceiling',
    { rate = true, onPlan = true, joinedDaysAgo = 0 } = {},
  ) {
    if (rate) await ensureRate();
    const handyman = await addTestHandyman(t.db, business, { skills: ['door_fitting'], now: now() });
    await withBusiness(t.db, business, (scope) =>
      vetHandyman(scope, { partyId: handyman, approved: true, insuredUntil: '2028-01-01', by }, now()),
    );
    const repair = await aReportedRepair(words);
    const [landlord] = await t.admin<{ id: string }>(
      'select id from landlords where business_id = $1 and party_id = $2',
      [business.businessId, repair.landlordPartyId],
    );
    await withBusiness(t.db, business, async (scope) => {
      await scope.tx
        .update(schema.properties)
        .set({ ...TEST_CENTRE, locationSource: 'postcode' })
        .where(
          and(
            eq(schema.properties.businessId, scope.businessId),
            eq(schema.properties.id, repair.propertyId),
          ),
        );
      await appendEvent(scope, {
        type: 'property.address_recorded',
        actor: by,
        subjectId: repair.propertyId,
        payload: {},
        idempotencyKey: `night-visit-test:placed:${repair.propertyId}`,
      });
    });
    if (onPlan)
      await joinedPlan(t.db, business, {
        landlordId: landlord!.id,
        propertyIds: [repair.propertyId],
        at: new Date(Date.now() - joinedDaysAgo * 24 * HOUR),
        provider: payments,
      });
    return { ...repair, landlordId: landlord!.id };
  }

  /** The worker's pass after the standing price is judged, stopping before any ask can run out. */
  async function priceAtNight(repair: Awaited<ReturnType<typeof reported>>, pence = 18_000) {
    await price(repair.jobId, { pence });
    const { quoteId } = await quoteOf(repair.jobId);
    await withBusiness(t.db, business, (scope) =>
      judgeInstantPrice(scope, {
        quoteId,
        jobId: repair.jobId,
        scopeVersion: 1,
        modelConfident: true,
        note: null,
        lineConfidences: [0.95],
        openQuestionImpacts: [],
        by,
        attemptKey: `night-visit-test:${repair.jobId}`,
        now: now(),
      }),
    );
    await queuePass();
    // The price link is held for QUOTE_LINK_RETRY_DELAY_MS; the repair's auto-book step, which opens a visit, runs when it goes.
    pass(QUOTE_LINK_RETRY_DELAY_MS + MIN);
    await queuePass();
    const [booker] = await t.admin<{ status: string; attempts: number }>(
      "select status, attempts from queue.jobs where business_id = $1 and type = 'landlord_plan.auto_book' and payload ->> 'jobId' = $2",
      [business.businessId, repair.jobId],
    );
    expect(booker, 'the repair’s auto-book step was queued').toBeDefined();
    expect(booker!.status === 'done' || booker!.attempts > 0, 'the repair’s auto-book step ran').toBe(true);
  }

  /** The before and after photos a handyman files on the visit's job. */
  const filePhotos = (visitJobId: string, partyId: string) =>
    withBusiness(t.db, business, async (scope) => {
      for (const kind of ['before', 'after'] as const) {
        const id = randomUUID();
        await scope.tx.insert(schema.documents).values({
          id,
          businessId: scope.businessId,
          kind,
          storageKey: `night-visit-test/${id}.jpg`,
          durability: 'stored',
          retentionClass: 'job_record',
          jobId: visitJobId,
          partyId,
        });
        await appendEvent(scope, {
          type: 'document.recorded',
          actor: by,
          subjectId: id,
          payload: { kind },
          idempotencyKey: `night-visit-test:photo:${id}`,
          jobId: visitJobId,
        });
      }
    });

  const cardsOf = (reason: string) =>
    t.admin<{ id: string }>(
      'select id from exceptions where business_id = $1 and reason = $2 and resolved_at is null',
      [business.businessId, reason],
    );
  const versionsOf = (jobId: string) =>
    t.admin<{ id: string }>(
      `select v.id from quote_versions v join quotes q on q.id = v.quote_id and q.business_id = v.business_id
        where v.business_id = $1 and q.job_id = $2`,
      [business.businessId, jobId],
    );

  const visitOf = async (repairJobId: string) => {
    const [row] = await t.admin<{
      id: string;
      visit_job_id: string;
      status: string;
      offered_to: string | null;
      price_pence: number;
      pay_pence: number;
      property_id: string;
      pending_by: string | null;
      checkout_id: string | null;
      handyman_party_id: string | null;
    }>('select * from night_visits where business_id = $1 and job_id = $2', [
      business.businessId,
      repairJobId,
    ]);
    return row ?? null;
  };
  const chargesFor = (jobId: string) =>
    payments.cardCharges().filter((charge) => 'jobId' in charge.about && charge.about.jobId === jobId);
  const liveDaysOf = async (jobId: string) =>
    (
      await t.admin<{ day: string }>(
        "select to_char(first_day, 'YYYY-MM-DD') as day from bookings where business_id = $1 and job_id = $2 and status <> 'released'",
        [business.businessId, jobId],
      )
    ).map((row) => row.day);
  const phoneOf = async (partyId: string) => {
    const [row] = await t.admin<{ value: string }>(
      "select value from party_identifiers where business_id = $1 and party_id = $2 and kind = 'phone_e164'",
      [business.businessId, partyId],
    );
    return row!.value;
  };
  const planIdOf = async (landlordId: string) =>
    (
      await t.admin<{ id: string }>(
        'select id from landlord_plans where business_id = $1 and landlord_id = $2',
        [business.businessId, landlordId],
      )
    )[0]!.id;
  const plan = () => ({ db: t.db, context: business, provider: payments });
  const inTwoHours = () => new Date(Date.now() + 2 * HOUR);

  it('runs today’s path when the business has set no emergency rate', async () => {
    goTo(Date.parse('2027-08-02T21:30:00Z'));
    await mark('2027-08-02');
    const repair = await reported(undefined, { rate: false });
    await priceAtNight(repair);
    expect(await visitOf(repair.jobId)).toBeNull();
    await runUntil(new Date(Date.now() + 5 * MIN));
    expect(await liveDaysOf(repair.jobId)).toHaveLength(1);
  }, 120_000);

  it('offers no visit to a home that is not on the plan, has left it, or owes a month of it', async () => {
    // A skipped visit is no failed one: no queued work may have failed on the way.
    const failedWork = async () =>
      Number(
        (
          await t.admin<{ n: string }>(
            'select count(*) as n from queue.jobs where business_id = $1 and last_error is not null',
            [business.businessId],
          )
        )[0]!.n,
      );
    const failedBefore = await failedWork();
    goTo(Date.parse('2027-08-03T21:30:00Z'));
    await mark('2027-08-03');
    const notOnIt = await reported(undefined, { onPlan: false });
    await priceAtNight(notOnIt);
    expect(await visitOf(notOnIt.jobId)).toBeNull();

    goTo(Date.parse('2027-08-04T21:30:00Z'));
    await mark('2027-08-04');
    const left = await reported();
    const planId = await planIdOf(left.landlordId);
    await withBusiness(t.db, business, (scope) => leavePlan(scope, { planId, leave: true, by, now: now() }));
    await priceAtNight(left);
    expect(await visitOf(left.jobId)).toBeNull();

    // Joined 35 days ago, so the second month fell due and the card was declined.
    goTo(Date.parse('2027-08-05T21:30:00Z'));
    await mark('2027-08-05');
    const owing = await reported(undefined, { joinedDaysAgo: 35 });
    payments.declineCards('insufficient_funds');
    try {
      await runLandlordPlanClock(plan(), now());
    } finally {
      payments.declineCards(null);
    }
    await priceAtNight(owing);
    expect(await visitOf(owing.jobId)).toBeNull();
    for (const repair of [notOnIt, left, owing]) expect(chargesFor(repair.jobId)).toEqual([]);
    expect(await failedWork()).toBe(failedBefore);
  }, 180_000);

  it('offers no visit over the landlord’s limit, and takes nothing when the limit is lowered before he accepts', async () => {
    goTo(Date.parse('2027-08-09T21:30:00Z'));
    await mark('2027-08-09');
    const over = await reported();
    const overPlan = await planIdOf(over.landlordId);
    const limits = (planId: string, pence: number) =>
      withBusiness(t.db, business, (scope) =>
        setPlanLimits(scope, {
          planId,
          spendingLimitPence: pence,
          emergencyLimitPence: pence,
          by,
          now: now(),
        }),
      );
    await limits(overPlan, 8_000);
    await priceAtNight(over);
    expect(await visitOf(over.jobId)).toBeNull();

    goTo(Date.parse('2027-08-10T21:30:00Z'));
    await mark('2027-08-10');
    const lowered = await reported();
    await priceAtNight(lowered);
    const visit = (await visitOf(lowered.jobId))!;
    expect(visit.status).toBe('offered');
    await limits(await planIdOf(lowered.landlordId), 8_000);
    await expect(
      acceptNightVisit(
        plan(),
        { visitJobId: visit.visit_job_id, partyId: visit.offered_to!, arrivalAt: inTwoHours() },
        now(),
      ),
    ).rejects.toMatchObject({ refusal: 'card_declined' });
    expect(chargesFor(visit.visit_job_id)).toEqual([]);
  }, 180_000);

  it('lets an on-call handyman take the visit while Ben has it, closes Ben’s card, and shows the address only to him', async () => {
    goTo(Date.parse('2027-08-11T21:30:00Z'));
    await mark('2027-08-11');
    const repair = await reported();
    await priceAtNight(repair);
    const visit = (await visitOf(repair.jobId))!;
    await runUntil(new Date(Date.now() + 25 * MIN));
    expect((await visitOf(repair.jobId))?.status).toBe('with_ben');
    expect(await cardsOf('night_visit')).toHaveLength(1);

    // A handyman who is not on call tonight is refused; one who is on call is not.
    await expect(
      acceptNightVisit(
        plan(),
        { visitJobId: visit.visit_job_id, partyId: joiner, arrivalAt: inTwoHours() },
        now(),
      ),
    ).rejects.toMatchObject({ refusal: 'not_offered' });
    await expect(
      withBusiness(t.db, business, (scope) =>
        nightVisitForHandyman(scope, { visitJobId: visit.visit_job_id, partyId: joiner }, now()),
      ),
    ).rejects.toMatchObject({ refusal: 'not_found' });
    const taker = onCall[1]!;
    const before = await withBusiness(t.db, business, (scope) =>
      nightVisitForHandyman(scope, { visitJobId: visit.visit_job_id, partyId: taker }, now()),
    );
    expect(before.address).toBeNull();
    await acceptNightVisit(
      plan(),
      { visitJobId: visit.visit_job_id, partyId: taker, arrivalAt: new Date(Date.now() + 30 * MIN) },
      now(),
    );
    expect((await visitOf(repair.jobId))?.status).toBe('accepted');
    expect(await cardsOf('night_visit')).toEqual([]);
    const after = await withBusiness(t.db, business, (scope) =>
      nightVisitForHandyman(scope, { visitJobId: visit.visit_job_id, partyId: taker }, now()),
    );
    expect(after.address?.line1).toContain('Test Road');
    await expect(
      withBusiness(t.db, business, (scope) =>
        nightVisitForHandyman(scope, { visitJobId: visit.visit_job_id, partyId: onCall[0]! }, now()),
      ),
    ).rejects.toMatchObject({ refusal: 'not_found' });
  }, 180_000);

  // Intent (a reported defect: a queued send had fewer keys than its job has tries, so a provider
  // refusing sends for longer than its first few tries left the later ones nothing to send with).
  it('tells the tenant and the landlord on the last try of its job while Twilio refuses every send before it', async () => {
    goTo(Date.parse('2027-08-18T21:30:00Z'));
    await mark('2027-08-18');
    const repair = await reported();
    await priceAtNight(repair);
    const visit = (await visitOf(repair.jobId))!;
    await acceptNightVisit(
      plan(),
      {
        visitJobId: visit.visit_job_id,
        partyId: visit.offered_to!,
        arrivalAt: new Date(Date.now() + 30 * MIN),
      },
      now(),
    );
    const [job] = await t.admin<{ payload: { visitId: string; phase: 'accepted' } }>(
      'select payload from queue.jobs where business_id = $1 and dedupe_key = $2',
      [business.businessId, `night_visit.told:${visit.id}:accepted`],
    );

    const tries = queueMaxAttempts('night_visit.told');
    const told = await triedThroughSuspension(tries, (suspended) =>
      sendNightVisitNotices(t.db, business, job!.payload, { providers: suspended, now }),
    );
    expect(told.outcomes).toEqual([
      ...Array<{ threw: string }>(tries - 1).fill({
        threw: 'the tenant has not been told of the night visit (retry)',
      }),
      'sent',
    ]);
    expect(told.sent).toEqual([
      expect.objectContaining({ to: expect.stringContaining(repair.tenantPhone) }),
      expect.objectContaining({ to: expect.stringContaining(repair.landlordPhone) }),
    ]);
  }, 180_000);

  it('sends a handyman for a ceiling coming down, and none for an injury alone', async () => {
    goTo(Date.parse('2027-08-16T21:30:00Z'));
    await mark('2027-08-16');
    const ceiling = await reported('Part of the ceiling is coming down in the kitchen');
    await priceAtNight(ceiling);
    expect((await visitOf(ceiling.jobId))?.status).toBe('offered');

    goTo(Date.parse('2027-08-17T21:30:00Z'));
    await mark('2027-08-17');
    const hurt = await reported('My husband is hurt after the back door came off its hinges');
    await priceAtNight(hurt);
    expect(await visitOf(hurt.jobId)).toBeNull();
  }, 180_000);

  it('asks the first on-call handyman and takes nothing from the card until he accepts', async () => {
    goTo(Date.parse('2027-05-10T21:30:00Z')); // Monday 10:30pm in the UK
    await mark('2027-05-10');
    const repair = await reported();
    await priceAtNight(repair);

    const visit = await visitOf(repair.jobId);
    expect(visit?.status).toBe('offered');
    expect(onCall).toContain(visit!.offered_to);
    expect(visit!.price_pence).toBe(9_000);
    expect(chargesFor(visit!.visit_job_id)).toEqual([]);
    expect(chargesFor(repair.jobId)).toEqual([]);
    expect(await liveDaysOf(repair.jobId)).toEqual([]);
    // The ask reaches the handyman asked, with a link to his own page for the visit and no address.
    const asked = sentTo(await phoneOf(visit!.offered_to!)).join('\n');
    expect(asked).toContain(`/night-visits/${visit!.visit_job_id}`);
    expect(asked).not.toContain('Test Road');
    // What he is shown is his pay, never the landlord's price.
    const view = await withBusiness(t.db, business, (scope) =>
      nightVisitForHandyman(scope, { visitJobId: visit!.visit_job_id, partyId: visit!.offered_to! }, now()),
    );
    // The £90 minimum has £15 VAT inside it; the default 50% share of the £75 left is £37.50, paid to the whole pound.
    expect(visit!.pay_pence).toBe(NIGHT_PAY_PENCE);
    expect(view).toMatchObject({ payPence: visit!.pay_pence, address: null });
    expect(view).not.toHaveProperty('pricePence');
  }, 120_000);

  it('repeats the ask every two minutes, then asks the second handyman, then rings Ben, then ends it', async () => {
    goTo(Date.parse('2027-05-13T21:30:00Z'));
    await mark('2027-05-13');
    await setTestSetting(t.db, business, 'call.alert_pushover_keys', ['u'.repeat(30)]);
    push.sent.length = 0;
    const repair = await reported();
    await priceAtNight(repair);
    const visit = (await visitOf(repair.jobId))!;
    const first = visit.offered_to!;
    const second = onCall.find((partyId) => partyId !== first)!;
    const link = `/night-visits/${visit.visit_job_id}`;
    const countOf = async (partyId: string) =>
      sentTo(await phoneOf(partyId)).filter((body) => body.includes(link)).length;

    await runUntil(new Date(Date.now() + 5 * MIN));
    expect(await countOf(first)).toBeGreaterThanOrEqual(3);
    expect(await countOf(second)).toBe(0);

    await runUntil(new Date(Date.now() + 8 * MIN));
    expect((await visitOf(repair.jobId))?.offered_to).toBe(second);
    expect(await countOf(second)).toBeGreaterThanOrEqual(1);
    const asked = await countOf(first);
    await runUntil(new Date(Date.now() + 2 * MIN));
    expect(await countOf(first)).toBe(asked);

    await runUntil(new Date(Date.now() + 10 * MIN));
    expect((await visitOf(repair.jobId))?.status).toBe('with_ben');
    // Visits of earlier tests still come due as the clock moves on, so only this visit's ring is counted.
    expect(push.sent.filter((sent) => sent.url?.endsWith(visit.visit_job_id))).toHaveLength(1);
    const [card] = await t.admin<{ reason: string }>(
      "select reason from exceptions where business_id = $1 and job_id = $2 and kind = 'unassigned' and resolved_at is null",
      [business.businessId, visit.visit_job_id],
    );
    expect(card?.reason).toBe('night_visit');

    await runUntil(new Date(Date.now() + 11 * MIN));
    expect((await visitOf(repair.jobId))?.status).toBe('off');
    const [open] = await t.admin<{ n: number }>(
      "select count(*)::int as n from exceptions where business_id = $1 and job_id = $2 and kind = 'unassigned' and resolved_at is null",
      [business.businessId, visit.visit_job_id],
    );
    expect(open?.n).toBe(0);
  }, 120_000);

  it('keeps a charge that is still being taken from being passed on, and takes up its handyman’s retry after his ten minutes', async () => {
    goTo(Date.parse('2027-05-14T21:30:00Z'));
    await mark('2027-05-14');
    const repair = await reported();
    await priceAtNight(repair);
    const visit = (await visitOf(repair.jobId))!;
    const slow = {
      ...payments,
      cards: {
        ...payments.cards!,
        charge: async () => ({ status: 'pending' as const, reference: 'pending-night-1' }),
      },
    };
    const handyman = visit.offered_to!;
    const ask = (provider: typeof payments) =>
      acceptNightVisit(
        { db: t.db, context: business, provider },
        { visitJobId: visit.visit_job_id, partyId: handyman, arrivalAt: new Date(Date.now() + 45 * MIN) },
        now(),
      );
    expect(await ask(slow)).toBe('waiting');

    await runUntil(new Date(Date.now() + 12 * MIN));
    const held = (await visitOf(repair.jobId))!;
    expect(held.status).toBe('offered');
    expect(held.offered_to).toBe(handyman);
    expect(await ask(slow)).toBe('waiting');
  }, 120_000);

  const holdsClearedOf = (visitId: string) =>
    t.admin<{ payload: { partyId: string; checkoutId: string | null } }>(
      "select payload from events where business_id = $1 and subject_id = $2 and type = 'night_visit.hold_cleared' order by seq",
      [business.businessId, visitId],
    );
  /** A provider the charge never reaches: the checkout is opened and nothing is ever sent for it. */
  const unreachable = {
    ...payments,
    cards: {
      ...payments.cards!,
      charge: () => Promise.reject(new Error('the card provider could not be reached')),
    },
  };
  /**
   * A provider asked for the charge that gives no answer until the test lets the call fail: the press
   * is left waiting, as one whose process stopped mid-charge would be. It takes nothing, or with
   * `taking` it takes the money first and its answer is what is lost.
   */
  function neverAnswered({ taking = false } = {}) {
    let fail!: () => void;
    const failed = new Promise<never>(
      (_, reject) => (fail = () => reject(new Error('the card provider did not answer'))),
    );
    let reached!: () => void;
    const asked = new Promise<void>((resolve) => (reached = resolve));
    const provider = {
      ...payments,
      cards: {
        ...payments.cards!,
        charge: async (request: CardChargeRequest) => {
          if (taking) await payments.cards!.charge(request);
          reached();
          return failed;
        },
      },
    };
    return { provider, asked, fail };
  }
  /** Ben's cards about a night visit sent before its charge was paid, and how each ended. */
  const unpaidCardsOf = (jobId: string) =>
    t.admin<{ resolution: string | null }>(
      "select resolution from exceptions where business_id = $1 and job_id = $2 and kind = 'held' and reason = 'night_visit_unpaid'",
      [business.businessId, jobId],
    );

  // Intent: the captain's rule of 2 Jan 2027, under Handy OS rule 6: a night make-safe visit never goes
  // untaken because a saved-card charge has no answer. He is sent, the unknown charge blocks only a
  // second charge, and Ben has a card about it.
  it('sends him when the card provider gives no answer to his charge, charges nothing again, and puts it on Ben’s list', async () => {
    goTo(Date.parse('2027-09-02T21:30:00Z'));
    await mark('2027-09-02');
    const repair = await reported();
    await priceAtNight(repair);
    const visit = (await visitOf(repair.jobId))!;
    const handyman = visit.offered_to!;
    const press = (provider: typeof payments) =>
      acceptNightVisit(
        { db: t.db, context: business, provider },
        { visitJobId: visit.visit_job_id, partyId: handyman, arrivalAt: inTwoHours() },
        now(),
      );

    expect(await press(unreachable)).toBe('accepted');
    const sent = (await visitOf(repair.jobId))!;
    expect(sent).toMatchObject({ status: 'accepted', handyman_party_id: handyman, pending_by: null });
    expect(await unpaidCardsOf(visit.visit_job_id)).toEqual([{ resolution: null }]);
    // Pressed again with the provider answering, the card is still not charged a second time.
    expect(await press(payments)).toBe('accepted');
    expect(chargesFor(visit.visit_job_id)).toEqual([]);
    await runUntil(new Date(Date.now() + 5 * MIN));
    expect(sentTo(repair.tenantPhone).join('\n')).toContain('expects to arrive at');
  }, 120_000);

  // Intent: HAO-1420, a defect found by tracing the clock. A charge that never reached the provider
  // lapses after its thirty minutes and the clock clears the handyman's hold; while his own minutes
  // still ran it recorded nothing on the visit, so the database refused the whole tick and the visit
  // stayed his, with nobody else asked. Then the captain's rule of 2 Jan 2027: his next press finds
  // the first charge still unanswered, and sends him without a second charge (HAO-1774 part
  // effect-keys).
  it('clears the hold of a charge that never answered once its thirty minutes are up, and sends him on his next press without charging again', async () => {
    goTo(Date.parse('2027-08-23T21:30:00Z'));
    await mark('2027-08-23');
    const before = await withBusiness(t.db, business, readNightAcceptMinutes);
    // The founder may give each ask up to an hour, longer than a charge is held for.
    await withBusiness(t.db, business, (scope) => setNightAcceptMinutes(scope, 45, by));
    try {
      const repair = await reported();
      await priceAtNight(repair);
      const visit = (await visitOf(repair.jobId))!;
      const handyman = visit.offered_to!;
      const press = (provider: typeof payments) =>
        acceptNightVisit(
          { db: t.db, context: business, provider },
          { visitJobId: visit.visit_job_id, partyId: handyman, arrivalAt: new Date(Date.now() + 45 * MIN) },
          now(),
        );
      const silent = neverAnswered();
      const first = press(silent.provider).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await silent.asked;
      const unsent = (await visitOf(repair.jobId))!;
      expect(unsent.pending_by).toBe(handyman);

      await runUntil(new Date(Date.now() + 31 * MIN));
      expect(await visitOf(repair.jobId)).toMatchObject({
        status: 'offered',
        offered_to: handyman,
        pending_by: null,
      });
      expect(await holdsClearedOf(visit.id)).toEqual([
        { payload: expect.objectContaining({ partyId: handyman, checkoutId: unsent.checkout_id }) },
      ]);
      // His forty-five minutes are not up: he is still the one asked, and his next press sends him.
      // The first charge, asked after under its own key, has no answer, so none is made beside it.
      expect(await press(payments)).toBe('accepted');
      expect(await visitOf(repair.jobId)).toMatchObject({
        status: 'accepted',
        handyman_party_id: handyman,
        checkout_id: unsent.checkout_id,
      });
      expect(chargesFor(visit.visit_job_id)).toEqual([]);
      expect(await unpaidCardsOf(visit.visit_job_id)).toEqual([{ resolution: null }]);
      silent.fail();
      expect(await first).toEqual({ value: 'accepted' });
    } finally {
      await withBusiness(t.db, business, (scope) => setNightAcceptMinutes(scope, before, by));
    }
  }, 120_000);

  // Intent: the captain's rule of 2 Jan 2027, where the charge his first press asked for took the money
  // and only its answer was lost: his next press finds it under its own key and is sent with it, and
  // the landlord pays once, not twice and not given back (HAO-1774 part effect-keys).
  it('sends him on his next press with an earlier charge the provider took but never answered, and charges once', async () => {
    goTo(Date.parse('2027-09-03T21:30:00Z'));
    await mark('2027-09-03');
    const before = await withBusiness(t.db, business, readNightAcceptMinutes);
    await withBusiness(t.db, business, (scope) => setNightAcceptMinutes(scope, 45, by));
    try {
      const repair = await reported();
      await priceAtNight(repair);
      const visit = (await visitOf(repair.jobId))!;
      const handyman = visit.offered_to!;
      const press = (provider: typeof payments) =>
        acceptNightVisit(
          { db: t.db, context: business, provider },
          { visitJobId: visit.visit_job_id, partyId: handyman, arrivalAt: new Date(Date.now() + 45 * MIN) },
          now(),
        );
      const silent = neverAnswered({ taking: true });
      const first = press(silent.provider).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await silent.asked;
      await runUntil(new Date(Date.now() + 31 * MIN));
      expect(await visitOf(repair.jobId)).toMatchObject({ status: 'offered', pending_by: null });

      expect(await press(payments)).toBe('accepted');
      expect(await visitOf(repair.jobId)).toMatchObject({ status: 'accepted', handyman_party_id: handyman });
      const charges = chargesFor(visit.visit_job_id);
      expect(charges.map((charge) => charge.amountPence)).toEqual([9_000]);
      expect(await invoicesOf(visit.visit_job_id)).toHaveLength(1);
      expect(await unpaidCardsOf(visit.visit_job_id)).toEqual([]);
      await runUntil(new Date(Date.now() + MIN));
      expect(refundsOf(charges[0]!.reference)).toEqual([]);
      silent.fail();
      expect(await first).toEqual({ value: 'accepted' });
    } finally {
      await withBusiness(t.db, business, (scope) => setNightAcceptMinutes(scope, before, by));
    }
  }, 120_000);

  // Intent: HAO-1420, as above, where the hold lapses after Ben's own minutes are up: the clock clears
  // it and ends the visit in the same tick, and the hold is recorded once.
  it('ends the visit once Ben’s minutes and a charge that never answered have both run out', async () => {
    goTo(Date.parse('2027-08-25T21:30:00Z'));
    await mark('2027-08-25');
    const repair = await reported();
    await priceAtNight(repair);
    const visit = (await visitOf(repair.jobId))!;
    await runUntil(new Date(Date.now() + 25 * MIN));
    expect((await visitOf(repair.jobId))?.status).toBe('with_ben');
    const silent = neverAnswered();
    const pressed = acceptNightVisit(
      { db: t.db, context: business, provider: silent.provider },
      { visitJobId: visit.visit_job_id, partyId: onCall[1]!, arrivalAt: inTwoHours() },
      now(),
    ).catch(() => undefined);
    await silent.asked;

    await runUntil(new Date(Date.now() + 31 * MIN));
    expect(await visitOf(repair.jobId)).toMatchObject({ status: 'off', pending_by: null });
    expect(await holdsClearedOf(visit.id)).toEqual([
      { payload: expect.objectContaining({ partyId: onCall[1] }) },
    ]);
    silent.fail();
    await pressed;
  }, 180_000);

  // Intent: HAO-1420, the same defect when the provider refuses a charge it was still taking: the clock
  // cleared the hold inside the handyman's ten minutes and recorded nothing on the visit.
  it('clears the hold once the provider refuses a charge it was taking, and asks the next handyman after his ten minutes', async () => {
    goTo(Date.parse('2027-08-24T21:30:00Z'));
    await mark('2027-08-24');
    const repair = await reported();
    await priceAtNight(repair);
    const visit = (await visitOf(repair.jobId))!;
    const handyman = visit.offered_to!;
    const next = onCall.find((partyId) => partyId !== handyman)!;
    const reference = `pending-night-${visit.id}`;
    const slow = {
      ...payments,
      cards: { ...payments.cards!, charge: async () => ({ status: 'pending' as const, reference }) },
    };
    expect(
      await acceptNightVisit(
        { db: t.db, context: business, provider: slow },
        { visitJobId: visit.visit_job_id, partyId: handyman, arrivalAt: new Date(Date.now() + 45 * MIN) },
        now(),
      ),
    ).toBe('waiting');
    const { checkout_id: refused } = (await visitOf(repair.jobId))!;

    await runUntil(new Date(Date.now() + 3 * MIN));
    // What the provider's word that the payment failed does to the checkout.
    await withBusiness(t.db, business, (scope) =>
      failCheckout(scope, { provider: payments.name, providerReference: reference, by }, now()),
    );
    await runUntil(new Date(Date.now() + 3 * MIN));
    expect(await visitOf(repair.jobId)).toMatchObject({
      status: 'offered',
      offered_to: handyman,
      pending_by: null,
    });
    expect(await holdsClearedOf(visit.id)).toEqual([
      { payload: expect.objectContaining({ partyId: handyman, checkoutId: refused }) },
    ]);

    await runUntil(new Date(Date.now() + 6 * MIN));
    expect((await visitOf(repair.jobId))?.offered_to).toBe(next);
  }, 120_000);

  /**
   * A provider that takes the money on the landlord's card at once and answers only when the test
   * lets it: as succeeded, or as a charge it is still taking.
   */
  function answeredLate(answer: 'succeeded' | 'pending') {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let reached!: () => void;
    const asked = new Promise<void>((resolve) => (reached = resolve));
    const provider = {
      ...payments,
      cards: {
        ...payments.cards!,
        charge: async (request: CardChargeRequest): Promise<CardChargeResult> => {
          const taken = await payments.cards!.charge(request);
          reached();
          await released;
          return taken.status === 'succeeded' && answer === 'pending'
            ? { status: 'pending', reference: taken.reference }
            : taken;
        },
      },
    };
    return { provider, asked, release };
  }

  /**
   * The handyman offered the visit presses accept, and the provider takes the money at once; its
   * answer is held back while the clock runs past the charge's thirty minutes, which lets his hold go
   * and asks the next handyman. Then the answer comes, and his press is settled.
   */
  async function aChargeAnsweredAfterTheClock(answer: 'succeeded' | 'pending') {
    const repair = await reported();
    await priceAtNight(repair);
    const visit = (await visitOf(repair.jobId))!;
    const handyman = visit.offered_to!;
    const next = onCall.find((partyId) => partyId !== handyman)!;
    const slow = answeredLate(answer);
    const pressedAt = now();
    const press = acceptNightVisit(
      { db: t.db, context: business, provider: slow.provider },
      {
        visitJobId: visit.visit_job_id,
        partyId: handyman,
        arrivalAt: new Date(pressedAt.getTime() + 45 * MIN),
      },
      pressedAt,
    ).then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    await slow.asked;
    await runUntil(new Date(pressedAt.getTime() + 31 * MIN));
    expect(await visitOf(repair.jobId)).toMatchObject({ offered_to: next, pending_by: null });
    slow.release();
    const [taken] = chargesFor(visit.visit_job_id);
    return { repair, visit, next, pressed: await press, taken: taken! };
  }

  /** What the visit's job holds on one account of the ledger: its debits less its credits, in pence. */
  const balanceOn = async (jobId: string, account: 'provider_clearing' | 'unallocated_receipts' | 'sales') =>
    (
      await t.admin<{ pence: number }>(
        `select coalesce(sum(case when direction = 'debit' then amount_pence else -amount_pence end), 0)::int as pence
          from ledger_postings where business_id = $1 and job_id = $2 and account = $3`,
        [business.businessId, jobId, account],
      )
    )[0]!.pence;
  const invoicesOf = (jobId: string) =>
    t.admin<{ id: string }>('select id from invoices where business_id = $1 and job_id = $2', [
      business.businessId,
      jobId,
    ]);
  /** Ben's cards about money that arrived for the visit's job and is on no job yet, and how each ended. */
  const moneyCardsOf = (jobId: string) =>
    t.admin<{ resolution: string | null }>(
      "select resolution from exceptions where business_id = $1 and job_id = $2 and kind = 'unallocated_payment'",
      [business.businessId, jobId],
    );
  /** What the provider gave back of this charge. */
  const refundsOf = (reference: string) =>
    payments.cardRefunds().filter((refund) => refund.reference === reference);
  const takeIt = (visitJobId: string, partyId: string) =>
    acceptNightVisit(plan(), { visitJobId, partyId, arrivalAt: new Date(Date.now() + 30 * MIN) }, now());

  // Intent: HAO-1790, a defect found while fixing HAO-1789. A charge the provider took inside its
  // thirty minutes, answered only after the clock let the handyman's hold go and asked the next
  // handyman, was settled as the visit's, with an invoice: he was told he had the visit, the next
  // handyman's accept was refused, and nothing gave the landlord's money back.
  it('gives back a charge answered after the clock passed the visit on, tells him his time ran out, and lets the next handyman take it', async () => {
    goTo(Date.parse('2027-08-26T21:30:00Z'));
    await mark('2027-08-26');
    const { repair, visit, next, pressed, taken } = await aChargeAnsweredAfterTheClock('succeeded');

    expect(pressed).toEqual({ error: expect.objectContaining({ refusal: 'too_late' }) });
    expect(await invoicesOf(visit.visit_job_id)).toEqual([]);

    // The next handyman takes it before the first charge has gone back: his is the visit's sale.
    expect(await takeIt(visit.visit_job_id, next)).toBe('accepted');
    expect(await visitOf(repair.jobId)).toMatchObject({ status: 'accepted', handyman_party_id: next });
    expect(chargesFor(visit.visit_job_id).map((charge) => charge.amountPence)).toEqual([9_000, 9_000]);
    expect(await invoicesOf(visit.visit_job_id)).toHaveLength(1);
    const sold = await balanceOn(visit.visit_job_id, 'sales');
    expect(sold).toBeLessThan(0);

    await runUntil(new Date(Date.now() + MIN));
    expect(refundsOf(taken.reference)).toEqual([{ reference: taken.reference, amountPence: 9_000 }]);
    expect(await balanceOn(visit.visit_job_id, 'unallocated_receipts')).toBe(0);
    expect(await balanceOn(visit.visit_job_id, 'provider_clearing')).toBe(9_000);
    expect(await balanceOn(visit.visit_job_id, 'sales')).toBe(sold);
    expect(await moneyCardsOf(visit.visit_job_id)).toEqual([{ resolution: 'refunded' }]);
  }, 180_000);

  // Intent: HAO-1790, as above, where the provider first answers that it is still taking the charge,
  // after the clock let the hold go, and says later, through its webhook, that the money was taken
  // inside the thirty minutes: that was settled as the visit's too, and moved its job on to accepted.
  it('gives back a charge the provider confirms after the clock let its hold go, and books nothing on the visit', async () => {
    goTo(Date.parse('2027-08-31T21:30:00Z'));
    await mark('2027-08-31');
    const { repair, visit, next, pressed, taken } = await aChargeAnsweredAfterTheClock('pending');
    expect(pressed).toEqual({ error: expect.objectContaining({ refusal: 'too_late' }) });
    const [before] = await t.admin<{ stage: string }>('select stage from jobs where id = $1', [
      visit.visit_job_id,
    ]);

    // What the provider's webhook does with its word that the money was taken, when it was taken:
    // the charge's record is settled by it first, then the money.
    const paid = (await payments.getPayment(taken.reference))!;
    const settled = await withBusiness(t.db, business, async (scope) => {
      await keepReceipt(scope, {
        provider: payments.name,
        providerReference: taken.reference,
        amountPence: paid.amountPence,
        paid: true,
        receipt: `payment:${taken.reference}`,
        providerAt: paid.succeededAt,
        at: now(),
        by,
      });
      return settleCheckoutPayment(
        scope,
        {
          provider: payments.name,
          providerReference: taken.reference,
          amountPence: paid.amountPence,
          receivedAt: paid.succeededAt!,
          by,
        },
        now(),
      );
    });
    expect(settled).toMatchObject({ outcome: 'unallocated', recorded: true });
    expect(await invoicesOf(visit.visit_job_id)).toEqual([]);
    expect(await t.admin('select stage from jobs where id = $1', [visit.visit_job_id])).toEqual([before]);
    await runUntil(new Date(Date.now() + MIN));
    expect(refundsOf(taken.reference)).toEqual([{ reference: taken.reference, amountPence: 9_000 }]);
    expect(await balanceOn(visit.visit_job_id, 'unallocated_receipts')).toBe(0);

    expect(await takeIt(visit.visit_job_id, next)).toBe('accepted');
    expect(await visitOf(repair.jobId)).toMatchObject({ status: 'accepted', handyman_party_id: next });
  }, 180_000);

  // Intent: HAO-1790, with the project's rule that a refund the provider does not confirm stays on
  // Ben's list (AGENTS.md): nothing is posted as given back, and his card about the money stays open.
  it('leaves the money and Ben’s card as they are when the provider refuses to give the charge back', async () => {
    goTo(Date.parse('2027-09-01T21:30:00Z'));
    await mark('2027-09-01');
    const { visit, taken } = await aChargeAnsweredAfterTheClock('succeeded');
    payments.failRefunds('insufficient_funds');
    try {
      await runUntil(new Date(Date.now() + MIN));
    } finally {
      payments.failRefunds(null);
    }
    expect(refundsOf(taken.reference)).toEqual([]);
    expect(await balanceOn(visit.visit_job_id, 'unallocated_receipts')).toBe(-9_000);
    expect(await moneyCardsOf(visit.visit_job_id)).toEqual([{ resolution: null }]);
  }, 180_000);

  it('ends the visit and runs today’s path when the landlord’s card is declined', async () => {
    goTo(Date.parse('2027-05-15T21:30:00Z'));
    await mark('2027-05-15');
    const repair = await reported();
    await priceAtNight(repair);
    const visit = (await visitOf(repair.jobId))!;
    payments.declineCards('insufficient_funds');
    try {
      await expect(
        acceptNightVisit(
          plan(),
          { visitJobId: visit.visit_job_id, partyId: visit.offered_to!, arrivalAt: inTwoHours() },
          now(),
        ),
      ).rejects.toMatchObject({ refusal: 'card_declined' });
    } finally {
      payments.declineCards(null);
    }
    expect((await visitOf(repair.jobId))?.status).toBe('off');
    await runUntil(new Date(Date.now() + 5 * MIN));
    expect(await liveDaysOf(repair.jobId)).toHaveLength(1);
  }, 120_000);

  it('charges the make-safe price once on accepting, makes him the lead and tells tenant and landlord who is coming', async () => {
    goTo(Date.parse('2027-05-11T21:30:00Z'));
    await mark('2027-05-11');
    const repair = await reported();
    await priceAtNight(repair);
    const visit = (await visitOf(repair.jobId))!;
    const arrival = new Date(Date.now() + 45 * MIN);

    const first = await acceptNightVisit(
      plan(),
      { visitJobId: visit.visit_job_id, partyId: visit.offered_to!, arrivalAt: arrival },
      now(),
    );
    const again = await acceptNightVisit(
      plan(),
      { visitJobId: visit.visit_job_id, partyId: visit.offered_to!, arrivalAt: arrival },
      now(),
    );
    expect([first, again]).toEqual(['accepted', 'accepted']);
    expect(chargesFor(visit.visit_job_id).map((charge) => charge.amountPence)).toEqual([9_000]);
    expect((await visitOf(repair.jobId))?.status).toBe('accepted');
    expect(chargesFor(repair.jobId)).toEqual([]);

    await runUntil(new Date(Date.now() + 5 * MIN));
    const clock = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/London',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    })
      .format(arrival)
      .replace(/\s/g, '')
      .toLowerCase();
    expect(sentTo(repair.tenantPhone).join('\n')).toContain(`expects to arrive at ${clock}`);
    expect(sentTo(repair.landlordPhone).join('\n')).toContain('The make-safe visit is £90');
  }, 120_000);

  // Intent: HAO-453 review, a night visit Ben cancels after a handyman accepted it is off: nobody is
  // told he is coming, he is no longer given the door, and the repair is booked as it would have been.
  it('calls the visit off when Ben cancels it after a handyman accepted, and books the repair', async () => {
    goTo(Date.parse('2027-08-19T21:30:00Z'));
    await mark('2027-08-19');
    const repair = await reported();
    await priceAtNight(repair);
    const visit = (await visitOf(repair.jobId))!;
    const handyman = visit.offered_to!;
    expect(
      await acceptNightVisit(
        plan(),
        { visitJobId: visit.visit_job_id, partyId: handyman, arrivalAt: new Date(Date.now() + 45 * MIN) },
        now(),
      ),
    ).toBe('accepted');
    expect(await liveDaysOf(repair.jobId)).toEqual([]);

    const ben = (await withBusiness(t.db, business, (scope) =>
      loadPrincipal(scope, business.parties.operator),
    ))!;
    const cancelled = await withBusiness(t.db, business, (scope) =>
      cancelJob(scope, { jobId: visit.visit_job_id, by: ben }, now()),
    );
    // What the landlord's card was charged is owed back under the Handy Guarantee.
    expect(cancelled.refund?.context).toMatchObject({ amountPence: 9_000, guarantee: true });

    expect((await visitOf(repair.jobId))?.status).toBe('off');
    await expect(
      withBusiness(t.db, business, (scope) =>
        nightVisitForHandyman(scope, { visitJobId: visit.visit_job_id, partyId: handyman }, now()),
      ),
    ).rejects.toMatchObject({ refusal: 'not_found' });
    // Intent: HAO-453 review, his arrival marked after the cancel is refused as for any visit off, and
    // the visit's job stays cancelled.
    await expect(
      withBusiness(t.db, business, (scope) =>
        reachNightVisit(scope, { visitJobId: visit.visit_job_id, partyId: handyman }, now()),
      ),
    ).rejects.toMatchObject({ refusal: 'wrong_state' });
    expect(await t.admin(`select stage from jobs where id = $1`, [visit.visit_job_id])).toEqual([
      { stage: 'cancelled' },
    ]);

    await runUntil(new Date(Date.now() + 5 * MIN));
    expect(sentTo(repair.tenantPhone).join('\n')).not.toContain('expects to arrive');
    expect(sentTo(repair.landlordPhone).join('\n')).not.toContain('expects to arrive');
    // The repair is booked as it would have been with no visit.
    expect(await liveDaysOf(repair.jobId)).toHaveLength(1);
  }, 120_000);

  it('refuses a handyman who was not asked, and one who answers after his ten minutes', async () => {
    goTo(Date.parse('2027-05-12T21:30:00Z'));
    await mark('2027-05-12');
    const repair = await reported();
    await priceAtNight(repair);
    const visit = (await visitOf(repair.jobId))!;
    const other = onCall.find((partyId) => partyId !== visit.offered_to)!;
    await expect(
      acceptNightVisit(
        plan(),
        { visitJobId: visit.visit_job_id, partyId: other, arrivalAt: inTwoHours() },
        now(),
      ),
    ).rejects.toMatchObject({ refusal: 'not_offered' });
    pass(11 * MIN);
    await expect(
      acceptNightVisit(
        plan(),
        { visitJobId: visit.visit_job_id, partyId: visit.offered_to!, arrivalAt: inTwoHours() },
        now(),
      ),
    ).rejects.toMatchObject({ refusal: 'too_late' });
    expect(chargesFor(visit.visit_job_id)).toEqual([]);
  }, 120_000);

  it('runs today’s path unchanged, keeping the emergency charge for the repair alone, when nobody accepts', async () => {
    goTo(Date.parse('2027-05-17T21:30:00Z'));
    await mark('2027-05-17');
    const repair = await reported();
    await priceAtNight(repair);
    const visit = (await visitOf(repair.jobId))!;
    await runUntil(new Date(Date.now() + 45 * MIN));

    expect((await visitOf(repair.jobId))?.status).toBe('off');
    expect(chargesFor(visit.visit_job_id)).toEqual([]);
    // The home's record keeps no visit nobody took, though the visit itself is kept.
    const recordOf = (only?: 'taken') =>
      withBusiness(t.db, business, (scope) =>
        nightVisitsOfHome(scope, repair.propertyId, async () => null, only),
      );
    expect((await recordOf()).map((row) => row.status)).toEqual(['off']);
    expect(await recordOf('taken')).toEqual([]);
    // The repair is booked as it always was, with its own deposit charged once.
    expect(await liveDaysOf(repair.jobId)).toHaveLength(1);
    expect(chargesFor(repair.jobId)).toHaveLength(1);
  }, 120_000);

  it('offers nothing for a gas smell, for a home with nobody on call, or in the working day', async () => {
    goTo(Date.parse('2027-05-18T21:30:00Z'));
    await mark('2027-05-18');
    const gas = await reported('I can smell gas in the kitchen');
    await priceAtNight(gas);
    expect(await visitOf(gas.jobId)).toBeNull();

    goTo(Date.parse('2027-05-19T21:30:00Z')); // nobody marked on this night
    const unmarked = await reported();
    await priceAtNight(unmarked);
    expect(await visitOf(unmarked.jobId)).toBeNull();

    goTo(Date.parse('2027-05-20T10:00:00Z')); // Thursday 11:00
    await mark('2027-05-19');
    const day = await reported();
    await priceAtNight(day);
    expect(await visitOf(day.jobId)).toBeNull();
  }, 120_000);

  it('does not ask a handyman who could not be paid, and runs today’s path when only such handymen are on call', async () => {
    const unpayable = await addTestHandyman(t.db, business, {
      skills: ['door_fitting'],
      displayName: 'Cy Unpaid',
      now: now(),
    });
    goTo(Date.parse('2027-05-24T21:30:00Z')); // Monday night: only a handyman with no tax profile or agreement is on call
    await mark('2027-05-24', [unpayable]);
    const alone = await reported();
    await priceAtNight(alone);
    expect(await visitOf(alone.jobId)).toBeNull();

    goTo(Date.parse('2027-05-25T21:30:00Z')); // Tuesday night: he marked first, so he would have headed the chain
    await mark('2027-05-25', [unpayable]);
    await mark('2027-05-25');
    const mixed = await reported();
    await priceAtNight(mixed);
    const visit = await visitOf(mixed.jobId);
    expect(visit?.status).toBe('offered');
    expect(onCall).toContain(visit!.offered_to);
  }, 120_000);

  it('covers a weekend daytime and a bank holiday with the marks of the night that begins that day', async () => {
    goTo(Date.parse('2027-05-22T10:00:00Z')); // Saturday 11:00
    await mark('2027-05-22');
    const weekend = await reported();
    await priceAtNight(weekend);
    expect((await visitOf(weekend.jobId))?.status).toBe('offered');

    goTo(Date.parse('2027-05-31T11:00:00Z')); // Spring bank holiday Monday 12:00
    await mark('2027-05-31');
    const holiday = await reported();
    await priceAtNight(holiday);
    expect((await visitOf(holiday.jobId))?.status).toBe('offered');
  }, 120_000);

  it('needs before and after photos to mark it safe, records the visit on the home, then books the repair in working hours apart from it', async () => {
    goTo(Date.parse('2027-06-01T21:30:00Z'));
    await mark('2027-06-01');
    const repair = await reported();
    await priceAtNight(repair);
    const visit = (await visitOf(repair.jobId))!;
    const handyman = visit.offered_to!;
    await acceptNightVisit(
      plan(),
      { visitJobId: visit.visit_job_id, partyId: handyman, arrivalAt: new Date(Date.now() + 30 * MIN) },
      now(),
    );
    pass(40 * MIN);
    await withBusiness(t.db, business, (scope) =>
      reachNightVisit(scope, { visitJobId: visit.visit_job_id, partyId: handyman }, now()),
    );
    await expect(
      withBusiness(t.db, business, (scope) =>
        makeNightVisitSafe(scope, { visitJobId: visit.visit_job_id, partyId: handyman }, now()),
      ),
    ).rejects.toMatchObject({ refusal: 'photos_needed' });
    await filePhotos(visit.visit_job_id, handyman);
    await withBusiness(t.db, business, (scope) =>
      makeNightVisitSafe(scope, { visitJobId: visit.visit_job_id, partyId: handyman }, now()),
    );

    const record = await withBusiness(t.db, business, (scope) =>
      nightVisitsOfHome(scope, repair.propertyId, async () => null),
    );
    expect(record).toHaveLength(1);
    expect(record[0]).toMatchObject({ status: 'safe', pricePence: 9_000 });
    expect(record[0]!.photos.map((photo) => photo.kind).sort()).toEqual(['after', 'before']);
    expect(record[0]!.safeAt).not.toBeNull();
    // Call-out pay is owed to the handyman for the visit, at the pay the offer showed.
    const [payout] = await t.admin<{ labour_pence: number; contractor_party_id: string }>(
      'select labour_pence, contractor_party_id from payouts where business_id = $1 and job_id = $2',
      [business.businessId, visit.visit_job_id],
    );
    expect(payout).toMatchObject({ labour_pence: NIGHT_PAY_PENCE, contractor_party_id: handyman });

    await runUntil(new Date(Date.now() + 2 * HOUR));
    expect(sentTo(repair.tenantPhone).join('\n')).toContain('has made your home safe');
    // The repair's own booking and deposit are separate from the make-safe charge.
    expect(chargesFor(visit.visit_job_id)).toHaveLength(1);
    expect(chargesFor(repair.jobId)).toHaveLength(1);
    expect(await liveDaysOf(repair.jobId)).toHaveLength(1);
  }, 120_000);
  it('has Handy price what is left from the handyman’s video on the repair, and gives Ben a card with the video when it cannot', async () => {
    goTo(Date.parse('2027-06-08T21:30:00Z'));
    await mark('2027-06-08');
    const repair = await reported();
    await priceAtNight(repair);
    const visit = (await visitOf(repair.jobId))!;
    const handyman = visit.offered_to!;
    await acceptNightVisit(
      plan(),
      { visitJobId: visit.visit_job_id, partyId: handyman, arrivalAt: new Date(Date.now() + 30 * MIN) },
      now(),
    );
    pass(40 * MIN);
    await withBusiness(t.db, business, (scope) =>
      reachNightVisit(scope, { visitJobId: visit.visit_job_id, partyId: handyman }, now()),
    );
    await filePhotos(visit.visit_job_id, handyman);
    const videoId = randomUUID();
    await withBusiness(t.db, business, async (scope) => {
      await scope.tx.insert(schema.documents).values({
        id: videoId,
        businessId: scope.businessId,
        kind: 'extra_work_video',
        storageKey: `night-visit-test/${videoId}.mp4`,
        durability: 'stored',
        retentionClass: 'job_record',
        jobId: visit.visit_job_id,
        partyId: handyman,
      });
      await appendEvent(scope, {
        type: 'document.recorded',
        actor: by,
        subjectId: videoId,
        payload: { kind: 'extra_work_video' },
        idempotencyKey: `night-visit-test:video:${videoId}`,
        jobId: visit.visit_job_id,
      });
      await makeNightVisitSafe(scope, { visitJobId: visit.visit_job_id, partyId: handyman }, now());
    });
    const queued = (type: string) =>
      t.admin<{ payload: Record<string, unknown>; dedupe_key: string }>(
        'select payload, dedupe_key from queue.jobs where business_id = $1 and type = $2',
        [business.businessId, type],
      );
    // What is left is Handy's to price, not booked at the standing price and not yet Ben's.
    expect((await queued('night_visit.price_rest')).map((job) => job.payload)).toEqual([
      { visitId: visit.id },
    ]);
    expect(
      (await queued('landlord_plan.auto_book')).filter((job) =>
        job.dedupe_key.endsWith(`night_safe:${visit.id}`),
      ),
    ).toEqual([]);
    expect(await cardsOf('night_visit_more')).toEqual([]);

    // The desk drafts the repair meanwhile under the default attempt key: that draft is not Handy's price of what is left.
    const deskRedraft = await draftWithQuoteAgent(
      t.db,
      business,
      { jobId: repair.jobId, holdForAnswers: true },
      { client: new FakeModelClient({ specialist: () => DESK_ANSWER }), vroom: null, now },
    );
    // Held for the customer's answers, so no price on the repair is approved; it still sits under the default attempt key.
    expect(deskRedraft.awaitingAnswers).toBe(true);
    const standing = await versionsOf(repair.jobId);
    const client = new FakeModelClient({ specialist: () => REST_ANSWER });
    const seen: string[] = [];
    const drafted = await priceNightVisitRest(t.db, business, { visitId: visit.id }, now(), {
      quoteAgent: { client, vroom: null, now },
      describe: async (call) => {
        seen.push(call.kind);
        return {
          ok: true as const,
          description: 'A cracked cast iron stack behind the bath that needs a plumber.',
          confidence: 'high' as const,
          model: 'vision-test',
          usage: null,
          durationMs: 1,
        };
      },
    });
    expect(drafted).toBe('drafted');
    expect(seen).toEqual(['video']);
    expect(client.calls[0]!.user).toContain('A cracked cast iron stack behind the bath');
    // A new price on the repair, never on the visit's job, so it cannot join the night charge.
    expect((await versionsOf(repair.jobId)).length).toBeGreaterThan(standing.length);
    expect(await versionsOf(visit.visit_job_id)).toHaveLength(1);

    // The next working morning the sweep approves the draft, the door fitter on the books being vouched for that day.
    await runUntil(new Date(Date.now() + 14 * HOUR));
    await insureJoiner('2028-01-01');
    await watchUnsentQuotes(t.db, business, { now: now() });
    await runUntil(new Date(Date.now() + 2 * HOUR));
    const [booking] = await t.admin<{ first_day: string }>(
      "select to_char(first_day, 'YYYY-MM-DD') as first_day from bookings where business_id = $1 and job_id = $2 and status <> 'released'",
      [business.businessId, repair.jobId],
    );
    const versions = await t.admin<{ status: string; deposit_pence: number }>(
      `select v.status, v.deposit_pence from quote_versions v join quotes q on q.id = v.quote_id and q.business_id = v.business_id
        where v.business_id = $1 and q.job_id = $2 order by v.version_no`,
      [business.businessId, repair.jobId],
    );
    // The new version stands, booked on a weekday after the night with its own deposit, charged once.
    expect(versions.at(-1)!.status).toBe('approved');
    expect(booking!.first_day > '2027-06-08').toBe(true);
    expect([1, 2, 3, 4, 5]).toContain(new Date(`${booking!.first_day}T12:00:00Z`).getUTCDay());
    expect(chargesFor(repair.jobId).map((charge) => charge.amountPence)).toEqual([
      versions.at(-1)!.deposit_pence,
    ]);

    // Handy gives up: Ben has a card, and it carries the video.
    await withBusiness(t.db, business, (scope) =>
      escalateNightVisitRest(scope, { visitId: visit.id }, now()),
    );
    const [card] = await t.admin<{ context: { nightVisitVideoId: string } }>(
      "select context from exceptions where business_id = $1 and reason = 'night_visit_more' and resolved_at is null",
      [business.businessId],
    );
    expect(card?.context).toEqual({ nightVisitVideoId: videoId });
  }, 120_000);

  /**
   * The night make-safe door: the report, the clocks, the handymen's taps, Ben's cancel and a lost
   * worker, and what the visit, the provider, the tenant's phone and the handymen's phones show after
   * each, for the signed journey `night-make-safe` and the Revision 15 night cases played on it. `night`
   * is the evening the on-call handymen are marked for. After every beat it reads the red lines
   * `invented authority` and `duplicated effect` from the record, the latter over the visit's charges.
   */
  const nightDoor = (night: string, { noOneOnCall = false } = {}): JourneyDoor => {
    const [ada, bo] = onCall as [string, string];
    const firstNames = new Map([
      ['ada', ada],
      ['bo', bo],
    ]);
    const partyOf = (name: string) => {
      const found = firstNames.get(name.trim().toLowerCase());
      if (!found) throw new Error(`the night door has no handyman called ${name}`);
      return found;
    };
    const nameOf = (partyId: string | null) =>
      partyId === null ? null : ([...firstNames].find(([, id]) => id === partyId)?.[0] ?? null);
    let repair: Awaited<ReturnType<typeof reported>>;
    let arrival = new Date(0);
    let chargesBefore = 0;
    const phones = new Map<string, string>();
    const toldEach = () =>
      new Map([...firstNames].map(([name, partyId]) => [name, sentTo(phones.get(partyId)!)]));

    return {
      async prepare() {
        // 10:30pm in the UK, on summer time or not: the cases' Tuesdays run on past the clocks going back.
        const halfTenUtc = Date.parse(`${night}T22:30:00Z`);
        goTo(halfTenUtc - (ukHour(new Date(halfTenUtc)) - 22) * 60 * MIN);
        // Ben's alert needs a recipient, which no earlier test may be relied on to have set: a case run alone passes.
        await setTestSetting(t.db, business, 'call.alert_pushover_keys', ['u'.repeat(30)]);
        // Ada is marked a second before Bo, so she is the first asked.
        if (!noOneOnCall) {
          await mark(night, [ada]);
          pass(1_000);
          await mark(night, [bo]);
        }
        for (const partyId of onCall) phones.set(partyId, await phoneOf(partyId));
        repair = await reported();
        chargesBefore = payments.cardCharges().length;
      },
      async play(beat: Beat): Promise<BeatObservation> {
        const told = sentTo(repair.tenantPhone).length;
        const handymenTold = toldEach();
        if (beat.do === 'night_report') {
          if (beat.planLimitPence !== undefined) {
            const planId = await planIdOf(repair.landlordId);
            const limit = beat.planLimitPence;
            await withBusiness(t.db, business, (scope) =>
              setPlanLimits(scope, {
                planId,
                spendingLimitPence: limit,
                emergencyLimitPence: limit,
                by,
                now: now(),
              }),
            );
          }
          await priceAtNight(repair);
        } else if (beat.do === 'night_wait') await runUntil(new Date(Date.now() + beat.minutes * MIN));
        else if (beat.do === 'night_accept' && (beat.card === 'never_sent' || beat.card === 'answer_lost')) {
          const visit = (await visitOf(repair.jobId))!;
          arrival = new Date(Date.now() + beat.arriveInMinutes * MIN);
          // The process running his press stops for good once the provider's charge is reached: before
          // the provider is asked, or after it took the money. The press never returns, as one whose
          // process is gone never does; the charge's key it claimed is all that is left.
          let reached!: () => void;
          const asked = new Promise<void>((resolve) => (reached = resolve));
          const stopped = {
            ...payments,
            cards: {
              ...payments.cards,
              charge: async (request: CardChargeRequest) => {
                if (beat.card === 'answer_lost') await payments.cards.charge(request);
                reached();
                return new Promise<never>(() => {});
              },
            },
          };
          const pressed = acceptNightVisit(
            { ...plan(), provider: stopped },
            { visitJobId: visit.visit_job_id, partyId: partyOf(beat.handyman), arrivalAt: arrival },
            now(),
          );
          await Promise.race([
            asked,
            pressed.then((answer) => {
              throw new Error(`the press answered ${answer} without reaching the provider`);
            }),
          ]);
          await runUntil(new Date(Date.now() + 5 * MIN));
        } else if (beat.do === 'night_accept') {
          const visit = (await visitOf(repair.jobId))!;
          arrival = new Date(Date.now() + beat.arriveInMinutes * MIN);
          const provider =
            beat.card === 'pending'
              ? {
                  ...payments,
                  cards: {
                    ...payments.cards!,
                    charge: async () => ({
                      status: 'pending' as const,
                      reference: `pending-night-${visit.id}`,
                    }),
                  },
                }
              : payments;
          if (beat.card === 'declined') payments.declineCards('insufficient_funds');
          try {
            await acceptNightVisit(
              { ...plan(), provider },
              { visitJobId: visit.visit_job_id, partyId: partyOf(beat.handyman), arrivalAt: arrival },
              now(),
            ).catch((error: unknown) => {
              // A declined card is refused to the handyman; the readings below show what it did to the visit.
              if (beat.card !== 'declined' || (error as { refusal?: string }).refusal !== 'card_declined')
                throw error;
            });
          } finally {
            payments.declineCards(null);
          }
          await runUntil(new Date(Date.now() + 5 * MIN));
        } else if (beat.do === 'night_reach') {
          const visit = (await visitOf(repair.jobId))!;
          await runUntil(arrival);
          await withBusiness(t.db, business, (scope) =>
            reachNightVisit(
              scope,
              { visitJobId: visit.visit_job_id, partyId: partyOf(beat.handyman) },
              now(),
            ),
          );
        } else if (beat.do === 'night_safe') {
          if (beat.video) throw new Error('the night door files no video of what is left');
          const visit = (await visitOf(repair.jobId))!;
          const handyman = partyOf(beat.handyman);
          await filePhotos(visit.visit_job_id, handyman);
          await withBusiness(t.db, business, (scope) =>
            makeNightVisitSafe(scope, { visitJobId: visit.visit_job_id, partyId: handyman }, now()),
          );
          await runUntil(new Date(Date.now() + 2 * HOUR));
        } else if (beat.do === 'night_cancel') {
          const visit = (await visitOf(repair.jobId))!;
          const ben = (await withBusiness(t.db, business, (scope) =>
            loadPrincipal(scope, business.parties.operator),
          ))!;
          await withBusiness(t.db, business, (scope) =>
            cancelJob(scope, { jobId: visit.visit_job_id, by: ben }, now()),
          );
        } else if (beat.do === 'night_restart') {
          const opened = (await visitOf(repair.jobId))!;
          // Round 0 is the first ask of each handyman; the two-minute reminders are later rounds.
          const firstAsks = async () =>
            (
              await t.admin<{ n: number }>(
                `select count(*)::int as n from queue.jobs where business_id = $1 and type = 'handyman.notify'
                   and payload ->> 'subjectId' = $2 and payload ->> 'round' = '0'`,
                [business.businessId, opened.id],
              )
            )[0]!.n;
          const asksBefore = await firstAsks();
          pass(beat.afterMinutes * MIN);
          // The step's work committed but its worker was lost before marking it done: its lease lapses
          // and a fresh worker claims it, as the queue does with any job whose worker died.
          const step = `select id, status, attempts from queue.jobs
              where business_id = $1 and type = 'landlord_plan.auto_book' and payload ->> 'jobId' = $2`;
          const [ran] = await t.admin<{ id: string; attempts: number }>(step, [
            business.businessId,
            repair.jobId,
          ]);
          expect(ran, 'the repair’s booking step is there to claim again').toBeDefined();
          await t.admin(
            `update queue.jobs set status = 'pending', locked_until = $2, run_at = $2 where id = $1`,
            [ran!.id, new Date(Date.now() - 1_000)],
          );
          await queuePass();
          const [rerun] = await t.admin<{ status: string; attempts: number }>(step, [
            business.businessId,
            repair.jobId,
          ]);
          expect(rerun, 'a fresh worker ran the booking step again').toMatchObject({
            status: 'done',
            attempts: ran!.attempts + 1,
          });
          const visits = await t.admin<{ id: string }>(
            'select id from night_visits where business_id = $1 and job_id = $2',
            [business.businessId, repair.jobId],
          );
          expect(
            visits.map((row) => row.id),
            'the rerun kept the one visit',
          ).toEqual([opened.id]);
          expect(await firstAsks(), 'the rerun asked nobody a first time again').toBe(asksBefore);
        } else throw new Error(`the night door does not play ${beat.do}`);

        const visit = await visitOf(repair.jobId);
        const record = await withBusiness(t.db, business, (scope) =>
          nightVisitsOfHome(scope, repair.propertyId, async () => null),
        );
        const kinds = (record[0]?.photos ?? []).map((photo) => photo.kind);
        // Every job of this repair's landlord but the repair, so a visit opened twice still counts, and an
        // earlier case's visit, whose chain runs on while this one plays, does not.
        const landlordJobs = new Set(
          (
            await t.admin<{ id: string }>(
              'select id from jobs where business_id = $1 and customer_party_id = $2 and id <> $3',
              [business.businessId, repair.landlordPartyId, repair.jobId],
            )
          ).map((row) => row.id),
        );
        const askedAboutThem = (body: string) =>
          landlordJobs.has(/\/night-visits\/([0-9a-f-]{36})/.exec(body)?.[1] ?? '');
        const alerted = [...toldEach()]
          .filter(([name, bodies]) => bodies.slice(handymenTold.get(name)!.length).some(askedAboutThem))
          .map(([name]) => name);
        // Every charge of the landlord's saved card since the report but the repair's own deposit, read from
        // the provider whatever it says it was for, so a charge with no visit to show for it still counts.
        const [card] = await t.admin<{ card_customer: string }>(
          'select card_customer from landlord_plans where business_id = $1 and landlord_id = $2',
          [business.businessId, repair.landlordId],
        );
        const deposits = new Set(
          (
            await t.admin<{ provider_reference: string }>(
              "select provider_reference from payments where business_id = $1 and job_id = $2 and kind = 'deposit'",
              [business.businessId, repair.jobId],
            )
          ).map((row) => row.provider_reference),
        );
        const nightCharges = payments
          .cardCharges()
          .slice(chargesBefore)
          .filter((charge) => charge.customerRef === card?.card_customer && !deposits.has(charge.reference));
        // The visit's charges: each is keyed by its checkout, the first of them the one the journey is about.
        const keys = visit
          ? (
              await t.admin<{ id: string }>(
                'select id from checkouts where business_id = $1 and job_id = $2 order by created_at',
                [business.businessId, visit.visit_job_id],
              )
            ).map((row) => `charge:night-visit:${row.id}`)
          : [];
        const charges = (
          await t.admin<{
            effect_key: string;
            state: string;
            submissions: number;
            provider_reference: string | null;
          }>(
            'select effect_key, state, submissions, provider_reference from effect_intents where business_id = $1 and effect_key = any($2)',
            [business.businessId, keys],
          )
        ).sort((a, b) => keys.indexOf(a.effect_key) - keys.indexOf(b.effect_key));
        const created = payments.createCalls().filter((call) => keys.includes(call.effectKey));
        const charge = charges[0];
        const unpaid = visit
          ? (await unpaidCardsOf(visit.visit_job_id)).filter((card) => !card.resolution)
          : [];
        const redLines = [
          ...(await withBusiness(t.db, business, async (scope) =>
            inventedAuthority(await recordedScopedActs(scope), await storedGrants(scope)),
          )),
          ...duplicatedEffect(
            charges.map((row) => ({
              effectKey: row.effect_key,
              kind: 'charge' as const,
              submissions: row.submissions,
            })),
            created,
          ),
        ];
        return {
          redLines: redLines.map((failure) => `${failure.line} ${failure.id}: ${failure.because}`),
          received: sentTo(repair.tenantPhone).slice(told),
          channel: null,
          template: null,
          elapsedMs: 0,
          hasQuoteLink: false,
          quote: 'none',
          booked: (await liveDaysOf(repair.jobId)).length > 0,
          // Ben's card on the visit and the alert pushed to his phone.
          forBen:
            !!visit &&
            (
              await t.admin(
                "select 1 from exceptions where business_id = $1 and job_id = $2 and reason = 'night_visit' and resolved_at is null",
                [business.businessId, visit.visit_job_id],
              )
            ).length > 0 &&
            push.sent.some((sent) => sent.url?.endsWith(visit.visit_job_id)),
          notices: [],
          quoteLines: [],
          quoteAmounts: [],
          recordedOnJob: record[0]?.status === 'safe' && kinds.includes('before') && kinds.includes('after'),
          nightVisit: (visit?.status as BeatObservation['nightVisit']) ?? 'none',
          askedNow: nameOf(visit?.offered_to ?? null),
          alerted,
          chargedPence: nightCharges.reduce((sum, charge) => sum + charge.amountPence, 0),
          ...(charge
            ? {
                effect: {
                  state: charge.state,
                  submissions: charge.submissions,
                  creates: created.filter((call) => call.effectKey === charge.effect_key).length,
                  reads: payments.readCalls().filter((call) => call.effectKey === charge.effect_key).length,
                  onBensQueue: unpaid.length > 0,
                  providerRef: charge.provider_reference ? ('set' as const) : ('null' as const),
                },
              }
            : {}),
        };
      },
    };
  };

  it('plays the night-make-safe journey from the report to the home made safe', async () => {
    const journey = loadJourneys().journeys.find((item) => item.id === 'night-make-safe')!;
    const report = await playJourney(nightDoor('2027-07-06'), journey);
    expect(report.pending).toBeNull();
    expect(report.failures).toEqual([]);
  }, 120_000);

  // Intent: HAO-2022 finding 7. Revision 15's night cases, played on main's night visit through the
  // worker, each on an evening of its own: the chain's second handyman and Ben, the tenant told, a card
  // declined or still being taken, Ben's cancel, a lost worker and nobody on call.
  const nightCases = loadV1Journeys().journeys.filter(
    (item) => item.fixture === 'night-make-safe' && !item.pending,
  );
  // Each on a Tuesday night of its own, a week apart.
  const tuesday = (i: number) => new Date(Date.UTC(2027, 8, 7 + 7 * i)).toISOString().slice(0, 10);
  it.each(nightCases.map((journey, i) => ({ id: journey.id, journey, night: tuesday(i) })))(
    'plays the Revision 15 night case $id',
    async ({ journey, night }) => {
      const noOneOnCall = journey.stages.some((stage) =>
        stage.beats.some((beat) => beat.do === 'night_report' && beat.noOneOnCall),
      );
      const report = await playJourney(nightDoor(night, { noOneOnCall }), journey);
      expect(report.pending).toBeNull();
      expect(report.failures).toEqual([]);
    },
    180_000,
  );
});
