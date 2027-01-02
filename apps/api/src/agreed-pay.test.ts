/**
 * The pay a handyman agreed to take a job at (the agreed pay record, part 1 of the plan "Plan the
 * handyman's agreed pay record"): written once when the job becomes his and again when the customer
 * approves new work while he holds it, read by every screen, paid at sign-off, and never moved by the
 * time the job really took. The pure sum is in packages/money/src/agreed-pay.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor, type ServiceOption } from '@handy-os/contracts';
import { DEFAULT_PAY_TIERS } from '@handy-os/domain';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { MIGRATIONS_FOLDER, seedTestBusinesses, type SeededBusinesses } from '@handy-os/db/testing';
import { payChangeState, payChangeWords, recordedPayChange } from '@handy-os/comms';
import { holdingExceptions, resolveException } from '@handy-os/desk';
import { assignRole, loadPrincipal } from '@handy-os/identity';
import {
  agreePay,
  approvePayout,
  backfillAgreedPay,
  issueInvoice,
  liveAgreedPay,
  liveAgreedPayOf,
  reversePayout,
  reviseAgreedPay,
} from '@handy-os/money';
import { addCompletionPhoto, addValidatedCompletion, pay, REPAIR_LINES } from '@handy-os/money/testing';
import { assignLead, releaseLead } from '@handy-os/orchestration';
import {
  confirmBooking,
  holdSlot,
  loadJobBooking,
  placeTeamPart,
  releaseBooking,
  setStandingDay,
} from '@handy-os/scheduling';
import { optionPurchaseCause, setMoneySetting } from '@handy-os/money';
import {
  acceptOfferedQuote,
  approveForPicks,
  addServiceOptionLinesAfterBooking,
  approveOrEditQuote,
  setQuotingSetting,
} from '@handy-os/quoting';
import {
  approveLeftJobPartFromDesk,
  deskJobMoney,
  deskPayouts,
  jobPay,
  recordManualFromDesk,
  signOffFromDesk,
} from './job-money';
import { seedQuoteFixture } from './quote-fixtures';
import { handymanWork } from './views/handyman';

const client = new PGlite();
const db = drizzle(client, { schema });
let seeded: SeededBusinesses;
beforeAll(async () => {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  seeded = await seedTestBusinesses(db);
  await first((scope) => setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', BY));
});
afterAll(() => client.close());

const BY = systemActor('test');
const NOW = new Date('2026-10-12T10:00:00Z');
const first = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(db, seeded.first, work);
const joel = () => seeded.first.parties.contractor;
const callum = () => seeded.first.parties.vatContractor;
const rows = async <T>(query: string, params: unknown[] = []) =>
  ((await client.query(query, params)) as { rows: T[] }).rows;

/** A quoted job nobody holds yet: the engine's draft for a tap and shelves, approved by the system. */
const unheldJob = async () => {
  const fixture = await seedQuoteFixture(db, seeded.first, { handyman: joel(), lead: false });
  await first((scope) => approveForPicks(scope, fixture.versionId, NOW));
  return fixture;
};

const take = (jobId: string, partyId: string, at = NOW) =>
  first((scope) =>
    assignLead(scope, { jobId, contractorPartyId: partyId, by: BY }, at, { tellCustomer: false }),
  );

const release = (jobId: string, at: Date) =>
  first((scope) => releaseLead(scope, jobId, BY, at, 'reassigned'));

/** Everything sign-off waits for, short of Ben pressing it. */
async function readyToSignOff(jobId: string) {
  await first(async (scope) => {
    const invoice = await issueInvoice(scope, {
      jobId,
      lines: REPAIR_LINES,
      paymentOption: 'deposit_then_balance',
      by: BY,
    });
    await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, NOW);
    await pay(scope, invoice.invoiceId, invoice.balancePence, NOW);
    await addCompletionPhoto(scope, jobId);
    await addValidatedCompletion(scope, jobId);
    await scope.tx.update(schema.jobs).set({ stage: 'done' }).where(eq(schema.jobs.id, jobId));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: BY,
      subjectId: jobId,
      payload: { from: 'quoted', to: 'done' },
      idempotencyKey: `test:done:${jobId}`,
      jobId,
    });
  });
}

const signOff = (jobId: string) =>
  first(async (scope) => {
    const principal = await loadPrincipal(scope, seeded.first.parties.operator);
    return signOffFromDesk(scope, principal!, jobId, NOW);
  });

const payAgreedEvents = (jobId: string) =>
  rows<{ payload: Record<string, unknown> }>(
    `select payload from events where type = 'pay.agreed' and job_id = $1 order by seq`,
    [jobId],
  );

/** £90 and £120 of labour, VAT inside, at the 50% share the version was approved with: £87.50 to the whole pound. */
const AGREED = 8_800;

/** The same two lines at pay tiers version 1. */
const TIER_PAY = 10_400;

/** A lead who held the job before the record existed: an assignment and its event, no pay row. */
const legacyLead = (jobId: string, partyId: string) =>
  first(async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: partyId,
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: BY,
      subjectId: id,
      payload: { jobId, contractorPartyId: partyId, role: 'lead' },
      idempotencyKey: `test:legacy:${id}`,
      jobId,
    });
  });

/** Hold or release the job's lead with no event: the state an older build left, with no row written for what followed. */
const setLeadReleased = async (jobId: string, releasedAt: string | null) => {
  await client.exec('ALTER TABLE assignments DISABLE TRIGGER require_event');
  await client.query(
    `update assignments set released_at = $2::timestamptz, released_reason = case when $2::timestamptz is null then null else 'reassigned' end where job_id = $1 and role = 'lead'`,
    [jobId, releasedAt],
  );
  await client.exec('ALTER TABLE assignments ENABLE TRIGGER require_event');
};

/** The version's own pay rule changed after he agreed: its snapshot of his share. */
const changeShare = async (versionId: string, percent: number) => {
  // A direct write, as the quote's own writer would not change an approved version's share.
  await client.exec('ALTER TABLE quote_versions DISABLE TRIGGER require_event');
  await client.query(
    `update quote_versions set pricing = jsonb_set(pricing, '{handymanLabourSharePercent}', $2::jsonb) where id = $1`,
    [versionId, JSON.stringify(percent)],
  );
  await client.exec('ALTER TABLE quote_versions ENABLE TRIGGER require_event');
};

/** The version pays by pay tiers version 1 instead of the share it was approved with. */
const payByTiers = async (versionId: string) => {
  await client.exec('ALTER TABLE quote_versions DISABLE TRIGGER require_event');
  await client.query(
    `update quote_versions set pricing = (pricing - 'handymanLabourSharePercent') || jsonb_build_object('payTiers', $2::jsonb) where id = $1`,
    [versionId, JSON.stringify(DEFAULT_PAY_TIERS)],
  );
  await client.exec('ALTER TABLE quote_versions ENABLE TRIGGER require_event');
};

/** The time the job really took, as its Feed post records it once he has finished. */
const recordMinutes = (jobId: string, minutes: number) =>
  first(async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.feedPosts).values({
      id,
      businessId: scope.businessId,
      kind: 'job',
      jobId,
      customerPartyId: seeded.first.parties.customer,
      doneByPartyId: joel(),
      title: 'Fix the tap and put up shelves',
      actualMinutes: minutes,
      postedBy: BY,
    });
    await appendEvent(scope, {
      type: 'feed_post.posted',
      actor: BY,
      subjectId: id,
      payload: { kind: 'job', jobId, parts: 0, media: 0 },
      idempotencyKey: `test:feed:${id}`,
      jobId,
    });
  });

describe('writing the agreed pay', () => {
  it('agrees the version’s pay tiers when the job becomes his, and pays that figure at sign-off', async () => {
    const { jobId, versionId } = await unheldJob();
    await payByTiers(versionId);
    await take(jobId, joel());
    const row = await first((scope) => liveAgreedPayOf(scope, jobId));
    expect(row).toMatchObject({ payRule: 'tiers', payRuleVersion: 1, basis: 'assigned' });
    expect(row!.totalPence).toBe(TIER_PAY);
    // The business's tiers move on, and the job takes three hours: the version's snapshot of version 1 is what he agreed to.
    await first((scope) =>
      setQuotingSetting(
        scope,
        'quoting.pay_tiers',
        {
          ...DEFAULT_PAY_TIERS,
          version: 2,
          // Every tier now pays far more, so a re-read of the tiers would move his figure.
          tiers: Object.fromEntries(
            Object.entries(DEFAULT_PAY_TIERS.tiers).map(([tier, rule]) => [
              tier,
              {
                shareBps: 9_000,
                floorHourlyPence: rule.floorHourlyPence * 3,
                visitMinimumPence: rule.visitMinimumPence * 3,
              },
            ]),
          ) as typeof DEFAULT_PAY_TIERS.tiers,
        },
        BY,
      ),
    );
    await recordMinutes(jobId, 180);
    expect(await first((scope) => backfillAgreedPay(scope, NOW))).toEqual({ written: 0 });
    expect((await first((scope) => liveAgreedPayOf(scope, jobId)))?.totalPence).toBe(TIER_PAY);
    await readyToSignOff(jobId);
    await signOff(jobId);
    expect(await rows(`select labour_pence from payouts where job_id = $1`, [jobId])).toEqual([
      { labour_pence: TIER_PAY },
    ]);
  });

  it('writes his pay once when the job becomes his, from the approved version, and posts nothing', async () => {
    const { jobId } = await unheldJob();
    const [{ n: ledgerBefore } = { n: -1 }] = await rows<{ n: number }>(
      `select count(*)::int n from ledger_entries`,
    );
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toBeNull();

    await take(jobId, joel());

    const row = await first((scope) => liveAgreedPayOf(scope, jobId));
    expect(row).toMatchObject({
      contractorPartyId: joel(),
      basis: 'assigned',
      payRule: 'share',
      labourPence: AGREED,
      routeBandPence: 0,
      giftPence: 0,
      totalPence: AGREED,
    });
    expect(await payAgreedEvents(jobId)).toEqual([
      {
        payload: {
          jobId,
          assignmentId: row!.assignmentId,
          contractorPartyId: joel(),
          quoteVersionId: row!.quoteVersionId,
          basis: 'assigned',
          payRule: 'share',
          labourPence: AGREED,
          routeBandPence: 0,
          giftPence: 0,
          changePence: AGREED,
        },
      },
    ]);
    const [{ n: ledgerAfter } = { n: -2 }] = await rows<{ n: number }>(
      `select count(*)::int n from ledger_entries`,
    );
    expect(ledgerAfter).toBe(ledgerBefore);
  });

  it('gives a job with no approved version no row, and the row once one is approved', async () => {
    const fixture = await seedQuoteFixture(db, seeded.first, { handyman: joel(), lead: false });
    await take(fixture.jobId, joel());
    expect(await first((scope) => liveAgreedPayOf(scope, fixture.jobId))).toBeNull();
    expect(await payAgreedEvents(fixture.jobId)).toEqual([]);

    // Approval after he was placed writes the row he takes the job at, from the whole version with its lines.
    await first((scope) => approveForPicks(scope, fixture.versionId, NOW));
    expect(await first((scope) => liveAgreedPayOf(scope, fixture.jobId))).toMatchObject({
      contractorPartyId: joel(),
      basis: 'assigned',
      labourPence: AGREED,
      totalPence: AGREED,
    });
  });

  it('writes the row at sign-off for a lead who has none, and pays it, owing nothing before sign-off (T6)', async () => {
    const { jobId } = await unheldJob();
    await legacyLead(jobId, joel());
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toBeNull();
    await readyToSignOff(jobId);
    expect(await first((scope) => deskJobMoney(scope, jobId, NOW))).toMatchObject({
      status: 'awaiting_sign_off',
      owedPence: 0,
    });

    await signOff(jobId);

    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toMatchObject({
      basis: 'backfilled',
      totalPence: AGREED,
    });
    expect(await rows(`select labour_pence from payouts where job_id = $1`, [jobId])).toEqual([
      { labour_pence: AGREED },
    ]);
  });

  it('keeps his figure when the version is later worked out differently, and pays it at sign-off (T1, T6)', async () => {
    const { jobId, versionId } = await unheldJob();
    await take(jobId, joel());
    await changeShare(versionId, 60);
    await readyToSignOff(jobId);

    const money = await first((scope) => deskJobMoney(scope, jobId, NOW));
    expect(money).toMatchObject({ approvedPayPence: AGREED, status: 'awaiting_sign_off' });
    const work = await first((scope) => handymanWork(scope, joel()));
    const shown = [...(work.completed ?? []), ...(work.booked ?? []), ...(work.verifying ?? [])].find(
      (j) => j.jobId === jobId,
    );
    expect(shown?.pay).toMatchObject({ approvedPayPence: AGREED, agreedPayPence: AGREED, materialsPence: 0 });

    const signed = await signOff(jobId);
    expect(signed).toMatchObject({ status: 'owed', approvedPayPence: AGREED });
    const [payout] = await rows<{ labour_pence: number; materials_pence: number }>(
      `select labour_pence, materials_pence from payouts where job_id = $1`,
      [jobId],
    );
    expect(payout).toEqual({ labour_pence: AGREED, materials_pence: 0 });
    expect(
      await rows<{ reason: string; context: Record<string, unknown> }>(
        `select reason, context from exceptions where job_id = $1 and kind = 'anomaly'`,
        [jobId],
      ),
    ).toEqual([
      {
        reason: 'pay_differs_from_agreed',
        context: expect.objectContaining({ check: 'pay_differs_from_agreed', expectedPence: AGREED }),
      },
    ]);
  });

  it('posts one due entry at sign-off and raises no anomaly when the version still works out the same (T5)', async () => {
    const { jobId } = await unheldJob();
    await take(jobId, joel());
    await readyToSignOff(jobId);
    const due = () =>
      rows<{ n: number }>(
        `select count(*)::int n from ledger_entries where kind = 'contractor_payout_due' and job_id = $1`,
        [jobId],
      );
    expect(await due()).toEqual([{ n: 0 }]);

    await signOff(jobId);

    expect(await due()).toEqual([{ n: 1 }]);
    // The entry owes what he agreed to, £88, less the 20% CIS deduction.
    expect(
      await rows(
        `select p.amount_pence::int amount_pence, p.direction from ledger_postings p join ledger_entries e on e.business_id = p.business_id and e.id = p.entry_id where e.kind = 'contractor_payout_due' and e.job_id = $1 and p.party_id is not null order by p.direction`,
        [jobId],
      ),
    ).toEqual([{ amount_pence: 7_040, direction: 'credit' }]);
    expect(await rows(`select 1 from exceptions where job_id = $1 and kind = 'anomaly'`, [jobId])).toEqual(
      [],
    );
  });

  it('is not moved by the time the job really took (T2)', async () => {
    const { jobId } = await unheldJob();
    await take(jobId, joel());
    await recordMinutes(jobId, 180);
    await readyToSignOff(jobId);
    await signOff(jobId);
    expect((await first((scope) => liveAgreedPayOf(scope, jobId)))?.totalPence).toBe(AGREED);
    expect(await rows(`select labour_pence from payouts where job_id = $1`, [jobId])).toEqual([
      { labour_pence: AGREED },
    ]);
  });
});

describe('the same version worked out differently', () => {
  it('writes a row for each change of figure, keeps them all, and does not refuse a return to an earlier one', async () => {
    const { jobId, versionId } = await unheldJob();
    await take(jobId, joel());
    const revise = (at: Date) => first((scope) => reviseAgreedPay(scope, { jobId, by: BY, at }));
    const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

    expect(await revise(at(1))).toMatchObject({ written: false });
    await changeShare(versionId, 60);
    expect(await revise(at(2))).toMatchObject({ written: true, changePence: 10_500 - AGREED });
    expect(await revise(at(3))).toMatchObject({ written: false });
    await changeShare(versionId, 50);
    expect(await revise(at(4))).toMatchObject({ written: true, changePence: AGREED - 10_500 });

    const history = () =>
      rows<{ labour_pence: number; basis: string; revision: number }>(
        `select labour_pence, basis, revision from agreed_pay where job_id = $1 order by revision`,
        [jobId],
      );
    expect(await history()).toEqual([
      { labour_pence: AGREED, basis: 'assigned', revision: 1 },
      { labour_pence: 10_500, basis: 'quote_revised', revision: 2 },
      { labour_pence: AGREED, basis: 'quote_revised', revision: 3 },
    ]);
    expect((await first((scope) => liveAgreedPayOf(scope, jobId)))?.totalPence).toBe(AGREED);

    // Clocks can tie or step back: the third row, written last, is still the one he agreed to, and a
    // later change is judged against it.
    await client.exec('ALTER TABLE agreed_pay DISABLE TRIGGER require_event');
    await client.query(
      `update agreed_pay set created_at = '2020-01-01T00:00:00Z' where job_id = $1 and revision = 3`,
      [jobId],
    );
    await client.exec('ALTER TABLE agreed_pay ENABLE TRIGGER require_event');
    expect((await first((scope) => liveAgreedPayOf(scope, jobId)))?.totalPence).toBe(AGREED);
    await changeShare(versionId, 60);
    expect(await revise(at(5))).toMatchObject({ written: true, changePence: 10_500 - AGREED });
    expect((await history()).map((row) => row.revision)).toEqual([1, 2, 3, 4]);
  });
});

describe('the change he is told of', () => {
  it('is the recorded new figure less the old one, for the extra work whose version made it', async () => {
    const { jobId, versionId } = await unheldJob();
    await take(jobId, joel());
    await changeShare(versionId, 60);
    await first((scope) =>
      reviseAgreedPay(scope, { jobId, causeId: versionId, by: BY, at: new Date(NOW.getTime() + 1000) }),
    );
    // A later, unrelated change on the same version (his share moves again) is not what this notice is about.
    await changeShare(versionId, 70);
    await first((scope) =>
      reviseAgreedPay(scope, { jobId, causeId: randomUUID(), by: BY, at: new Date(NOW.getTime() + 2000) }),
    );
    const extraWorkId = randomUUID();
    await client.exec('ALTER TABLE extra_work DISABLE TRIGGER require_event');
    await client.query(
      `insert into extra_work (id, business_id, job_id, quote_version_id, line_key, status, booked_minutes) values ($1, $2, $3, $4, 'extra-1', 'proposed', 30)`,
      [extraWorkId, seeded.first.businessId, jobId, versionId],
    );
    await client.exec('ALTER TABLE extra_work ENABLE TRIGGER require_event');

    const told = (subjectId: string | undefined) =>
      first((scope) =>
        recordedPayChange(scope, { jobId, contractorPartyId: joel(), ...(subjectId ? { subjectId } : {}) }),
      );
    expect(await told(extraWorkId)).toBe(10_500 - AGREED);
    // An option addition has no extra-work row: its own id is the cause.
    expect(await told(randomUUID())).toBeNull();
    expect(payChangeWords(10_500 - AGREED)).toBe('Your pay for it goes up by £17.00.');
    expect(await told(undefined)).toBeNull();
  });
});

describe('a job that changes hands', () => {
  it('keeps the released handyman’s row as history and gives the next his own, worked out fresh (T3)', async () => {
    const { jobId, versionId } = await unheldJob();
    await take(jobId, joel());
    await release(jobId, new Date(NOW.getTime() + 1000));
    await changeShare(versionId, 60);

    await take(jobId, callum(), new Date(NOW.getTime() + 2000));

    const all = await rows<{ party: string; labour: number; released: boolean }>(
      `select a.contractor_party_id as party, p.labour_pence as labour, a.released_at is not null as released
         from agreed_pay p join assignments a on a.id = p.assignment_id where p.job_id = $1 order by p.agreed_at`,
      [jobId],
    );
    // Joel's £88 stays as it was; Callum's is worked out from the version as it stands, not copied.
    expect(all).toEqual([
      { party: joel(), labour: AGREED, released: true },
      { party: callum(), labour: 10_500, released: false },
    ]);
    expect((await first((scope) => liveAgreedPayOf(scope, jobId)))?.contractorPartyId).toBe(callum());
    expect(await first((scope) => jobPay(scope, joel(), jobId))).toBeNull();
    // Each handyman's own screen asks for his own row: the outgoing one is never shown the incoming one's figure.
    expect(await first((scope) => liveAgreedPayOf(scope, jobId, joel()))).toBeNull();
    expect((await first((scope) => liveAgreedPayOf(scope, jobId, callum())))?.totalPence).toBe(10_500);

    await readyToSignOff(jobId);
    await signOff(jobId);
    // One payout, to the handyman who holds the job, at his own row; nothing is owed to the first.
    expect(
      await rows(`select contractor_party_id as party, labour_pence from payouts where job_id = $1`, [jobId]),
    ).toEqual([{ party: callum(), labour_pence: 10_500 }]);
    expect(await first((scope) => jobPay(scope, joel(), jobId))).toBeNull();
  });
});

/** His own tap on the job, as the handyman's progress command records it: the key names his assignment. */
const tapped = (jobId: string, partyId: string, step: 'on_my_way' | 'arrived') =>
  first(async (scope) => {
    const [assignment] = await scope.tx
      .select({ id: schema.assignments.id })
      .from(schema.assignments)
      .where(and(eq(schema.assignments.jobId, jobId), eq(schema.assignments.contractorPartyId, partyId)));
    await appendEvent(scope, {
      type: 'job.progress_reported',
      actor: BY,
      subjectId: jobId,
      payload: { step },
      idempotencyKey: `progress:${jobId}:${step}:${assignment!.id}`,
      jobId,
    });
  });

const leftPart = (jobId: string, partyId: string, partPence: number, asPartyId?: string) =>
  first(async (scope) => {
    const principal = await loadPrincipal(scope, asPartyId ?? seeded.first.parties.operator);
    return approveLeftJobPartFromDesk(
      scope,
      principal!,
      jobId,
      { contractorPartyId: partyId, partPence },
      NOW,
    );
  });

describe('a handyman who left a job he had started (HAO-1274 part 2, T11)', () => {
  it('gets the part Ben sets of his £88 row, the next handyman his own £88, and a second part is refused', async () => {
    const { jobId } = await unheldJob();
    await take(jobId, joel());
    await tapped(jobId, joel(), 'arrived');
    await release(jobId, new Date(NOW.getTime() + 1000));
    await take(jobId, callum(), new Date(NOW.getTime() + 2000));
    await readyToSignOff(jobId);

    const shown = await first((scope) => deskJobMoney(scope, jobId, NOW));
    expect(shown.leftJob).toEqual([
      expect.objectContaining({ contractorPartyId: joel(), agreedPayPence: AGREED, partPence: null }),
    ]);

    // Ben's figure, not the row and not the time he spent: £40 of £88.
    const after = await leftPart(jobId, joel(), 4_000);
    expect(after.leftJob?.[0]).toEqual(expect.objectContaining({ partPence: 4_000 }));
    await signOff(jobId);
    expect(
      await rows(
        `select contractor_party_id as party, labour_pence, materials_pence from payouts where job_id = $1 order by labour_pence`,
        [jobId],
      ),
    ).toEqual([
      { party: joel(), labour_pence: 4_000, materials_pence: 0 },
      { party: callum(), labour_pence: AGREED, materials_pence: 0 },
    ]);
    // His own row is unchanged by it.
    expect((await first((scope) => liveAgreedPayOf(scope, jobId, callum())))?.totalPence).toBe(AGREED);
    // One payout per handyman per job.
    await expect(leftPart(jobId, joel(), 1_000)).rejects.toThrow(/already been paid a part/);
    expect((await rows(`select 1 from payouts where job_id = $1`, [jobId])).length).toBe(2);
  });

  it('refuses more than his row, materials, a stranger to the job, a handyman who never started, and a user without the approval right', async () => {
    const { jobId } = await unheldJob();
    await take(jobId, joel());
    await release(jobId, new Date(NOW.getTime() + 1000));
    await take(jobId, callum(), new Date(NOW.getTime() + 2000));
    await readyToSignOff(jobId);
    // He gave the job back before any tap: nothing was started, nothing is owed.
    await expect(leftPart(jobId, joel(), 1_000)).rejects.toThrow(/never assigned|released/);

    const other = await unheldJob();
    await take(other.jobId, joel());
    await tapped(other.jobId, joel(), 'on_my_way');
    await release(other.jobId, new Date(NOW.getTime() + 1000));
    await take(other.jobId, callum(), new Date(NOW.getTime() + 2000));
    await readyToSignOff(other.jobId);
    await expect(leftPart(other.jobId, joel(), AGREED + 1)).rejects.toThrow(/at most/);
    await expect(leftPart(other.jobId, joel(), 1_000, joel())).rejects.toThrow(/approvals\.decide/);
    // A handyman who never held it is not owed a part.
    await expect(leftPart(other.jobId, seeded.first.parties.customer, 1_000)).rejects.toThrow();
    expect(await rows(`select 1 from payouts where job_id = $1`, [other.jobId])).toEqual([]);
  });
});

/** A job Joel started and left, finished and paid for by Callum, ready for Ben. */
async function leftAfterStarting() {
  const { jobId } = await unheldJob();
  await take(jobId, joel());
  await tapped(jobId, joel(), 'arrived');
  await release(jobId, new Date(NOW.getTime() + 1000));
  await take(jobId, callum(), new Date(NOW.getTime() + 2000));
  await readyToSignOff(jobId);
  return jobId;
}

describe('the part of a started job (HAO-1274 part 2)', () => {
  it('is never taken for the handyman who holds the job, whatever the figure', async () => {
    const jobId = await leftAfterStarting();
    await expect(leftPart(jobId, callum(), 1_000)).rejects.toThrow(/never assigned|released/);
    expect(await rows(`select 1 from payouts where job_id = $1`, [jobId])).toEqual([]);
  });

  it('refuses materials at the money boundary, and a part when Ben has no approval right', async () => {
    const jobId = await leftAfterStarting();
    const principal = await first((scope) => loadPrincipal(scope, seeded.first.parties.operator));
    const approve = (labourPence: number, materialsPence: number) =>
      first((scope) =>
        approvePayout(scope, {
          jobId,
          contractorPartyId: joel(),
          labourPence,
          materialsPence,
          signedOffAt: NOW,
          by: BY,
          leftJob: { approvedBy: principal! },
        }),
      );
    await expect(approve(1_000, 500)).rejects.toThrow(/no materials/);
    // Without Ben's approval at all, a released assignment is not paid.
    await expect(
      first((scope) =>
        approvePayout(scope, {
          jobId,
          contractorPartyId: joel(),
          labourPence: 1_000,
          materialsPence: 0,
          signedOffAt: NOW,
          by: BY,
        }),
      ),
    ).rejects.toThrow(/never assigned|released/);
    expect(await rows(`select 1 from payouts where job_id = $1`, [jobId])).toEqual([]);
  });

  it('records a part of £0 as Ben’s decision, makes no payable, and leaves no second decision', async () => {
    const jobId = await leftAfterStarting();
    const decided = await leftPart(jobId, joel(), 0);
    expect(decided.leftJob?.[0]).toEqual(
      expect.objectContaining({ partPence: 0, payoutId: null, status: 'not_approved', blockers: [] }),
    );
    expect(await rows(`select 1 from payouts where job_id = $1`, [jobId])).toEqual([]);
    expect(
      await rows(`select 1 from events where type = 'assignment.part_waived' and job_id = $1`, [jobId]),
    ).toHaveLength(1);
    await expect(leftPart(jobId, joel(), 1_000)).rejects.toThrow(/already been decided|decided to pay/);
    await expect(leftPart(jobId, joel(), 0)).rejects.toThrow(/already been decided/);
  });

  it('is settled by Ben’s recorded transfer against its own payout, and stays in owed money after the lead is paid', async () => {
    const jobId = await leftAfterStarting();
    await leftPart(jobId, joel(), 4_000);
    await signOff(jobId);
    const principal = await first((scope) => loadPrincipal(scope, seeded.first.parties.operator));
    const record = (amountPence: number, payoutId?: string) =>
      first((scope) =>
        recordManualFromDesk(
          scope,
          principal!,
          jobId,
          {
            reference: 'REF-1',
            paidOn: '2026-10-12',
            amountPence,
            verified: true,
            ...(payoutId ? { payoutId } : {}),
          },
          NOW,
        ),
      );
    const view = await first((scope) => deskJobMoney(scope, jobId, NOW));
    const left = view.leftJob![0]!;
    expect(left).toEqual(expect.objectContaining({ status: 'owed', partPence: 4_000 }));
    // The lead's payout and the part are two lines of the queue, the lead's first.
    const lines = (await first((scope) => deskPayouts(scope, NOW))).jobs.filter((row) => row.jobId === jobId);
    expect(lines.map((row) => row.leftJobPartyId)).toEqual([undefined, joel()]);

    // The lead's transfer is recorded first, naming his payout as the default does.
    await expect(record(left.owedPence)).rejects.toThrow(/must match/);
    await record(view.owedPence, view.payoutId!);
    const remaining = (await first((scope) => deskPayouts(scope, NOW))).jobs.filter(
      (row) => row.jobId === jobId,
    );
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toEqual(
      expect.objectContaining({
        leftJobPartyId: joel(),
        money: expect.objectContaining({ payoutId: left.payoutId, owedPence: left.owedPence }),
      }),
    );
    await expect(record(left.owedPence + 1, left.payoutId!)).rejects.toThrow(/must match/);
    const after = await record(left.owedPence, left.payoutId!);
    expect(after.leftJob?.[0]).toEqual(
      expect.objectContaining({ status: 'paid', paidPence: left.owedPence, transferReference: 'REF-1' }),
    );
    expect(
      (await first((scope) => deskPayouts(scope, NOW))).jobs.filter((row) => row.jobId === jobId),
    ).toEqual([]);
  });

  it('holds a positive part on his missing paperwork, but not a decision of £0', async () => {
    // A handyman who never had a tax record taken.
    const newcomer = await first(async (scope) => {
      const id = randomUUID();
      await scope.tx.insert(schema.parties).values({
        id,
        businessId: scope.businessId,
        kind: 'person',
        displayName: 'Newcomer',
        createdFrom: 'seed',
      });
      await appendEvent(scope, {
        type: 'party.created',
        actor: BY,
        subjectId: id,
        payload: { kind: 'person', createdFrom: 'seed' },
        idempotencyKey: `test:party:${id}`,
        partyId: id,
      });
      return id;
    });
    const { jobId } = await unheldJob();
    await take(jobId, newcomer);
    await tapped(jobId, newcomer, 'arrived');
    await release(jobId, new Date(NOW.getTime() + 1000));
    await take(jobId, callum(), new Date(NOW.getTime() + 2000));
    await readyToSignOff(jobId);

    const view = await first((scope) => deskJobMoney(scope, jobId, NOW));
    expect(view.leftJob![0]!.blockers).toContain('tax_profile_missing');
    await expect(leftPart(jobId, newcomer, 1_000)).rejects.toThrow();
    expect(await rows(`select 1 from payouts where job_id = $1`, [jobId])).toEqual([]);
    expect((await leftPart(jobId, newcomer, 0)).leftJob![0]).toEqual(
      expect.objectContaining({ partPence: 0, blockers: [] }),
    );
  });

  it('reverses a paid part through its own payout and leaves the lead’s payout paid', async () => {
    const jobId = await leftAfterStarting();
    await leftPart(jobId, joel(), 4_000);
    await signOff(jobId);
    const principal = await first((scope) => loadPrincipal(scope, seeded.first.parties.operator));
    const view = await first((scope) => deskJobMoney(scope, jobId, NOW));
    const left = view.leftJob![0]!;
    for (const [payoutId, amountPence] of [
      [view.payoutId!, view.owedPence],
      [left.payoutId!, left.owedPence],
    ] as const)
      await first((scope) =>
        recordManualFromDesk(
          scope,
          principal!,
          jobId,
          { reference: 'REF-2', paidOn: '2026-10-12', amountPence, verified: true, payoutId },
          NOW,
        ),
      );
    await first((scope) =>
      reversePayout(scope, {
        payoutId: left.payoutId!,
        reason: 'paid_in_error',
        by: partyActor(principal!.partyId),
        at: NOW,
      }),
    );
    const after = await first((scope) => deskJobMoney(scope, jobId, NOW));
    expect(after.status).toBe('paid');
    expect(after.leftJob![0]).toEqual(expect.objectContaining({ status: 'reversed', paidPence: 0 }));
  });

  it('keeps the queue oldest job first, with a job’s part after its lead', async () => {
    const older = await leftAfterStarting();
    const newer = await leftAfterStarting();
    await leftPart(newer, joel(), 4_000);
    await leftPart(older, joel(), 3_000);
    await signOff(older);
    await signOff(newer);
    const order = (await first((scope) => deskPayouts(scope, NOW))).jobs
      .filter((row) => row.jobId === older || row.jobId === newer)
      .map((row) => `${row.jobId === older ? 'older' : 'newer'}:${row.leftJobPartyId ? 'part' : 'lead'}`);
    expect(order).toEqual(['older:lead', 'older:part', 'newer:lead', 'newer:part']);
  });

  it('counts a start tap recorded before its key named the assignment, inside the time he held the job', async () => {
    const { jobId } = await unheldJob();
    await take(jobId, joel());
    await first((scope) =>
      appendEvent(scope, {
        type: 'job.progress_reported',
        actor: partyActor(joel()),
        subjectId: jobId,
        payload: { step: 'arrived' },
        idempotencyKey: `progress:${jobId}:arrived`,
        jobId,
        occurredAt: new Date(NOW.getTime() + 500),
      }),
    );
    await release(jobId, new Date(NOW.getTime() + 1000));
    await take(jobId, callum(), new Date(NOW.getTime() + 2000));
    await readyToSignOff(jobId);
    expect((await first((scope) => deskJobMoney(scope, jobId, NOW))).leftJob).toEqual([
      expect.objectContaining({ contractorPartyId: joel(), agreedPayPence: AGREED }),
    ]);
  });
});

describe('a disputed proof', () => {
  it('holds the payout and changes no row, then pays the row once the same handyman puts it right (T4)', async () => {
    const { jobId } = await unheldJob();
    await take(jobId, joel());
    await readyToSignOff(jobId);
    const before = await first((scope) => liveAgreedPayOf(scope, jobId));
    const completion = (status: string) =>
      first(async (scope) => {
        await scope.tx
          .update(schema.jobCompletions)
          .set({ validationStatus: status as 'failed' | 'passed' })
          .where(eq(schema.jobCompletions.jobId, jobId));
        await appendEvent(scope, {
          type: 'job.completion_validated',
          actor: BY,
          subjectId: (
            await scope.tx
              .select({ id: schema.jobCompletions.id })
              .from(schema.jobCompletions)
              .where(eq(schema.jobCompletions.jobId, jobId))
          )[0]!.id,
          payload: { jobId, passed: status === 'passed', failures: [] },
          idempotencyKey: `test:validated:${jobId}:${status}`,
          jobId,
        });
      });

    await completion('failed');
    const held = await first((scope) => deskJobMoney(scope, jobId, NOW));
    expect(held.blockers).toContain('completion_not_validated');
    await expect(signOff(jobId)).rejects.toThrow('completion_not_validated');
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toEqual(before);
    expect(await rows(`select 1 from payouts where job_id = $1`, [jobId])).toEqual([]);

    await completion('passed');
    await signOff(jobId);
    expect(await rows(`select labour_pence from payouts where job_id = $1`, [jobId])).toEqual([
      { labour_pence: AGREED },
    ]);
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toEqual(before);
  });
});

describe('extra work approved while he holds the job', () => {
  it('adds a quote_revised row, and the change he is told is the new figure less the old (T9)', async () => {
    const { jobId, versionId } = await unheldJob();
    await take(jobId, joel());
    const offered = await approveOrEditQuote(db, seeded.first, {
      versionId,
      byPartyId: joel(),
      kind: 'extra_work',
      edit: {
        lines: [
          {
            lineKey: 'extra-1',
            add: { title: 'Board over the hole', category: 'general_fixing', minutes: 30 },
          },
        ],
      },
    });
    expect(offered.status).toBe('offered');
    expect(await payAgreedEvents(jobId)).toHaveLength(1);

    await acceptOfferedQuote(db, seeded.first, {
      versionId: offered.versionId,
      byPartyId: seeded.first.parties.customer,
    });

    const events = await payAgreedEvents(jobId);
    expect(events).toHaveLength(2);
    const revised = await first((scope) => liveAgreedPayOf(scope, jobId));
    expect(revised).toMatchObject({ basis: 'quote_revised', quoteVersionId: offered.versionId });
    expect(revised!.totalPence).toBeGreaterThan(AGREED);
    expect(events[1]!.payload).toMatchObject({
      basis: 'quote_revised',
      changePence: revised!.totalPence - AGREED,
    });
    // Accepting again changes nothing.
    await acceptOfferedQuote(db, seeded.first, {
      versionId: offered.versionId,
      byPartyId: seeded.first.parties.customer,
    });
    expect(await payAgreedEvents(jobId)).toHaveLength(2);
  });
});

// Intent (HAO-1908 part lets-pick-top-up, acceptance 6): a granted floor follows the work he is paid for, so extra
// work accepted after paying shrinks the top-up by the pay it adds and leaves him the floor.
describe('extra work accepted on a visit granted the floor', () => {
  it('shrinks the top-up by the pay the extra work adds, and keeps the grant', async () => {
    const FLOOR = 20_000;
    const { jobId, versionId } = await unheldJob();
    await take(jobId, joel());
    const granted = await first(async (scope) => {
      const row = (await liveAgreedPayOf(scope, jobId))!;
      return agreePay(scope, {
        assignmentId: row.assignmentId,
        jobId,
        contractorPartyId: joel(),
        basis: 'quote_revised',
        by: BY,
        at: NOW,
        floorPence: FLOOR,
      });
    });
    expect(granted!.row).toMatchObject({ floorPence: FLOOR, totalPence: FLOOR, labourPence: AGREED });
    const offered = await approveOrEditQuote(db, seeded.first, {
      versionId,
      byPartyId: joel(),
      kind: 'extra_work',
      edit: {
        lines: [
          {
            lineKey: 'extra-1',
            add: { title: 'Board over the hole', category: 'general_fixing', minutes: 30 },
          },
        ],
      },
    });
    await acceptOfferedQuote(db, seeded.first, {
      versionId: offered.versionId,
      byPartyId: seeded.first.parties.customer,
    });
    const after = (await first((scope) => liveAgreedPayOf(scope, jobId)))!;
    expect(after.labourPence).toBeGreaterThan(AGREED);
    expect(after.floorPence).toBe(FLOOR);
    expect(granted!.row.topUpPence - after.topUpPence).toBe(after.labourPence - AGREED);
    expect(after.totalPence).toBe(FLOOR);
    const events = await payAgreedEvents(jobId);
    expect(events.at(-1)!.payload).toMatchObject({ floorPence: FLOOR, changePence: 0 });
  });
});

describe('the backfill', () => {
  it('writes one backfilled row for each live lead who has none, and nothing on a second run (T10)', async () => {
    const held = await unheldJob();
    const unquoted = await seedQuoteFixture(db, seeded.first, { handyman: callum(), lead: false });
    // Both led before the record existed: a lead with no row.
    await legacyLead(held.jobId, joel());
    await legacyLead(unquoted.jobId, callum());
    const before = (await first((scope) => liveAgreedPay(scope, [held.jobId, unquoted.jobId]))).size;
    expect(before).toBe(0);

    const ran = await first((scope) => backfillAgreedPay(scope, NOW));
    expect(ran.written).toBeGreaterThanOrEqual(1);
    const rowOf = await first((scope) => liveAgreedPay(scope, [held.jobId, unquoted.jobId]));
    expect([...rowOf.values()]).toEqual([
      expect.objectContaining({ jobId: held.jobId, basis: 'backfilled', totalPence: AGREED }),
    ]);

    expect(await first((scope) => backfillAgreedPay(scope, NOW))).toEqual({ written: 0 });
    expect(await payAgreedEvents(held.jobId)).toHaveLength(1);

    // The older build, still running through the deploy, placed another lead after that pass: the second pass writes his.
    const later = await unheldJob();
    await legacyLead(later.jobId, callum());
    expect(await first((scope) => backfillAgreedPay(scope, NOW))).toEqual({ written: 1 });
    expect(await first((scope) => liveAgreedPayOf(scope, later.jobId))).toMatchObject({
      contractorPartyId: callum(),
      basis: 'backfilled',
      totalPence: AGREED,
    });
  });
});

describe('extra work approved while a lead has no row yet', () => {
  it('tells him the rise over the figure standing before it, not the whole amount, and binds the notice to that acceptance', async () => {
    const { jobId, versionId } = await unheldJob();
    await legacyLead(jobId, joel());
    const offered = await approveOrEditQuote(db, seeded.first, {
      versionId,
      byPartyId: joel(),
      kind: 'extra_work',
      edit: {
        lines: [
          {
            lineKey: 'extra-1',
            add: { title: 'Board over the hole', category: 'general_fixing', minutes: 30 },
          },
        ],
      },
    });
    await acceptOfferedQuote(db, seeded.first, {
      versionId: offered.versionId,
      byPartyId: seeded.first.parties.customer,
    });

    const revised = await first((scope) => liveAgreedPayOf(scope, jobId));
    expect(revised).toMatchObject({ basis: 'assigned', quoteVersionId: offered.versionId });
    const [written] = await payAgreedEvents(jobId);
    expect(written!.payload).toMatchObject({
      causeId: offered.versionId,
      changePence: revised!.totalPence - AGREED,
    });

    const extraWorkId = randomUUID();
    await client.exec('ALTER TABLE extra_work DISABLE TRIGGER require_event');
    await client.query(
      `insert into extra_work (id, business_id, job_id, quote_version_id, line_key, status, booked_minutes) values ($1, $2, $3, $4, 'extra-1', 'proposed', 30)`,
      [extraWorkId, seeded.first.businessId, jobId, offered.versionId],
    );
    await client.exec('ALTER TABLE extra_work ENABLE TRIGGER require_event');
    expect(
      await first((scope) =>
        recordedPayChange(scope, { jobId, contractorPartyId: joel(), subjectId: extraWorkId }),
      ),
    ).toBe(revised!.totalPence - AGREED);
  });
});

describe('a change an older build accepted without writing a row', () => {
  it('is picked up by the next backfill pass and at sign-off, and a valid agreement is not repriced', async () => {
    const { jobId, versionId } = await unheldJob();
    await take(jobId, joel());
    const live = () => first((scope) => liveAgreedPayOf(scope, jobId));
    const heldAgain = async (releasedAt: string | null) => {
      await client.exec('ALTER TABLE assignments DISABLE TRIGGER require_event');
      await client.query(
        `update assignments set released_at = $2::timestamptz, released_reason = case when $2::timestamptz is null then null else 'reassigned' end where job_id = $1 and role = 'lead'`,
        [jobId, releasedAt],
      );
      await client.exec('ALTER TABLE assignments ENABLE TRIGGER require_event');
    };
    const offered = await approveOrEditQuote(db, seeded.first, {
      versionId,
      byPartyId: joel(),
      kind: 'extra_work',
      edit: {
        lines: [
          {
            lineKey: 'extra-1',
            add: { title: 'Board over the hole', category: 'general_fixing', minutes: 30 },
          },
        ],
      },
    });
    // The older build approved the customer's extra work while he held the job and wrote no row for it:
    // here, with no lead live to write one.
    await heldAgain('2026-10-12T10:00:30Z');
    await acceptOfferedQuote(db, seeded.first, {
      versionId: offered.versionId,
      byPartyId: seeded.first.parties.customer,
    });
    await heldAgain(null);
    expect(await live()).toMatchObject({ totalPence: AGREED, quoteVersionId: versionId });

    // The recovered change carries the acceptance, so his delayed notice of that extra work can tell him it.
    const extraWorkId = randomUUID();
    await client.exec('ALTER TABLE extra_work DISABLE TRIGGER require_event');
    await client.query(
      `insert into extra_work (id, business_id, job_id, quote_version_id, line_key, status, booked_minutes) values ($1, $2, $3, $4, 'extra-1', 'proposed', 30)`,
      [extraWorkId, seeded.first.businessId, jobId, offered.versionId],
    );
    await client.exec('ALTER TABLE extra_work ENABLE TRIGGER require_event');
    // Until the catch-up reaches it, his notice of that extra work waits: a missing change is not a zero.
    const noticeOf = { jobId, contractorPartyId: joel(), subjectId: extraWorkId };
    expect(await first((scope) => payChangeState(scope, noticeOf, NOW))).toBe('pending');
    // Left unreached past the wait, it is held for Ben, not sent with no figure.
    expect(
      await first((scope) => payChangeState(scope, noticeOf, new Date(Date.now() + 60 * 60 * 1000))),
    ).toBe('unresolved');
    expect(await first((scope) => backfillAgreedPay(scope, NOW))).toEqual({ written: 1 });
    const brought = await live();
    expect(brought).toMatchObject({ basis: 'backfilled', quoteVersionId: offered.versionId });
    expect(brought!.totalPence).toBeGreaterThan(AGREED);
    expect(
      await first((scope) =>
        recordedPayChange(scope, { jobId, contractorPartyId: joel(), subjectId: extraWorkId }),
      ),
    ).toBe(brought!.totalPence - AGREED);
    expect(await first((scope) => payChangeState(scope, noticeOf, NOW))).toBe('settled');
    // Said again, and his agreement is left as it is.
    expect(await first((scope) => backfillAgreedPay(scope, NOW))).toEqual({ written: 0 });
    expect(await live()).toEqual(brought);

    // A figure a share change would give is no change an older build accepted: nothing followed his row.
    await changeShare(offered.versionId, 90);
    expect(await first((scope) => backfillAgreedPay(scope, NOW))).toEqual({ written: 0 });
    expect(await live()).toEqual(brought);
  });
});

/** A checkout the customer paid for: its version, the route band it charged and the gift it carried. */
const paidCheckout = async (
  jobId: string,
  versionId: string,
  options: {
    band?: { bandPence: number; vatPence: number };
    gift?: boolean;
    legacyEvent?: boolean;
    /** The checkout kept no route choice of its own (opened before each did). */
    noOwnEvent?: boolean;
    /** Opened and given its key_collection choice before it was paid, as checkout does, with a real invoice behind the payment. */
    opening?: { abandonedFirst: boolean };
  } = {},
) => {
  const id = randomUUID();
  let invoiceId: string = randomUUID();
  // What the checkout charged: the lines of the invoice issued behind it.
  let charged: unknown[] = [];
  if (options.opening) {
    invoiceId = (
      await first((scope) =>
        issueInvoice(scope, { jobId, lines: REPAIR_LINES, paymentOption: 'deposit_then_balance', by: BY }),
      )
    ).invoiceId;
    charged = (await rows<{ lines: unknown[] }>(`select lines from invoices where id = $1`, [invoiceId]))[0]!
      .lines;
    // The paid checkout charged the option it opened with: its line is among the charged lines.
    if (!options.opening.abandonedFirst)
      charged = [
        ...charged,
        { ...(charged[0] as object), category: 'key_collection', kind: 'fee', grossPence: 1_000 },
      ];
    await opened(id, jobId, versionId);
    // A checkout the customer left opened after this one chose the option; the paid one never did.
    if (options.opening.abandonedFirst) await opened(randomUUID(), jobId, versionId);
    await optionsChosen(versionId, jobId, 'key_collection');
  }
  // The payment and invoice are not what is under test: the checkout row says what was paid for.
  await client.exec(`SET session_replication_role = replica`);
  await client.query(
    `insert into checkouts (id, business_id, job_id, quote_version_id, payment_option, lines, terms, amount_pence, status, invoice_id, payment_id, paid_at, expires_at, welcome_gift)
     values ($1, $2, $3, $4, 'deposit_then_balance', $9::jsonb, '{}', 6700, 'paid', $5, $6, $7, $7, $8)`,
    [
      id,
      seeded.first.businessId,
      jobId,
      versionId,
      invoiceId,
      randomUUID(),
      NOW,
      options.gift
        ? JSON.stringify({
            skuId: randomUUID(),
            label: 'Reseal a basin',
            category: 'silicone_sealant',
            listPricePence: 6_500,
            vatPence: 1_083,
            minutes: 30,
            handymanPayBps: 10_000,
          })
        : null,
      JSON.stringify(charged),
    ],
  );
  await client.exec(`SET session_replication_role = origin`);
  await first((scope) =>
    appendEvent(scope, {
      type: 'checkout.paid',
      actor: BY,
      subjectId: id,
      payload: { invoiceId: randomUUID(), paymentId: randomUUID() },
      idempotencyKey: `checkout.paid:${id}`,
      jobId,
    }),
  );
  if (!options.noOwnEvent)
    await first((scope) =>
      appendEvent(scope, {
        type: 'quote.date_route_chosen',
        actor: BY,
        subjectId: versionId,
        payload: {
          quoteId: randomUUID(),
          versionNo: 1,
          day: options.band ? '2026-10-14' : null,
          band: options.band ? 'new_day' : null,
          bandPence: options.band?.bandPence ?? 0,
          ...(options.legacyEvent ? {} : { vatPence: options.band?.vatPence ?? 0 }),
        },
        idempotencyKey: `quote.date_route_chosen:${versionId}:${id}`,
        jobId,
      }),
    );
  return id;
};

/** The version's own choice holds no route band; the checkout the customer paid charged one and carried a gift. */
const editedAfterPaying = async () => {
  const { jobId, versionId } = await unheldJob();
  const checkoutId = await paidCheckout(jobId, versionId, {
    band: { bandPence: 2_000, vatPence: 333 },
    gift: true,
  });
  return { jobId, versionId, checkoutId };
};

describe('the checkout that settled', () => {
  // HAO-1274: he agrees to the accepted work, whatever the quote says by the time the payment is read.
  const PAID = AGREED + 1_667 + 2_700;

  it('is what a lead who held the job agrees to once it settles: its version, route band and gift', async () => {
    const { jobId, versionId } = await unheldJob();
    // He held the job before the payment settled: his first row is on the standing quote, with neither.
    await take(jobId, joel());
    const taken = await first((scope) => liveAgreedPayOf(scope, jobId));
    expect(taken).toMatchObject({ routeBandPence: 0, giftPence: 0 });
    const checkoutId = await paidCheckout(jobId, versionId, {
      band: { bandPence: 2_000, vatPence: 333 },
      gift: true,
    });

    await first((scope) => reviseAgreedPay(scope, { jobId, checkoutId, by: BY, at: NOW }));
    const row = await first((scope) => liveAgreedPayOf(scope, jobId));
    expect(row).toMatchObject({
      quoteVersionId: versionId,
      labourPence: AGREED,
      routeBandPence: 1_667,
      giftPence: 2_700,
      totalPence: PAID,
    });
    expect((await payAgreedEvents(jobId)).at(-1)!.payload).toMatchObject({
      causeId: checkoutId,
      changePence: PAID - taken!.totalPence,
    });
    expect(
      await first((scope) => reviseAgreedPay(scope, { jobId, checkoutId, by: BY, at: NOW })),
    ).toMatchObject({ written: false });
    expect(await first((scope) => backfillAgreedPay(scope, NOW))).toMatchObject({ written: 0 });
  });

  it('is what a lead placed by the instant booking starts from, though the quote itself holds no band or gift', async () => {
    const { jobId, versionId, checkoutId } = await editedAfterPaying();
    await first((scope) =>
      assignLead(scope, { jobId, contractorPartyId: joel(), by: BY }, NOW, {
        tellCustomer: false,
        paidCheckoutId: checkoutId,
      }),
    );
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toMatchObject({
      basis: 'assigned',
      quoteVersionId: versionId,
      totalPence: PAID,
    });
  });
});

describe('a desk approval with no customer acceptance', () => {
  it('gives a lead with no row his first one and leaves an agreement he already has', async () => {
    const { jobId, versionId } = await unheldJob();
    await take(jobId, joel());
    const taken = await first((scope) => liveAgreedPayOf(scope, jobId));
    const edited = await approveOrEditQuote(db, seeded.first, {
      versionId,
      byPartyId: seeded.first.parties.operator,
      edit: { lines: [{ lineKey: 'line_2', minutes: 105 }] },
    });
    expect(edited.status).toBe('approved');
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toEqual(taken);
    expect(await first((scope) => backfillAgreedPay(scope, NOW))).toMatchObject({ written: 0 });
    expect(await payAgreedEvents(jobId)).toHaveLength(1);
  });
});

describe('a job that was paid for', () => {
  const PAID = AGREED + 1_667 + 2_700;

  it('is agreed on what was paid for when Ben places the lead, who names no checkout', async () => {
    const { jobId, versionId } = await unheldJob();
    await paidCheckout(jobId, versionId, { band: { bandPence: 2_000, vatPence: 333 }, gift: true });
    await take(jobId, joel());
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toMatchObject({
      quoteVersionId: versionId,
      routeBandPence: 1_667,
      giftPence: 2_700,
      totalPence: PAID,
    });
  });

  it('takes the VAT out of a band recorded before its event kept the VAT', async () => {
    const { jobId, versionId } = await unheldJob();
    await paidCheckout(jobId, versionId, { band: { bandPence: 2_000, vatPence: 0 }, legacyEvent: true });
    await take(jobId, joel());
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toMatchObject({ routeBandPence: 1_667 });
  });
});

describe('a lead Ben places after the customer accepted more work on a paid job', () => {
  it('agrees the version she last accepted, with the paid band and gift, never the first paid version or a desk edit since', async () => {
    const { jobId, versionId } = await unheldJob();
    const offered = await approveOrEditQuote(db, seeded.first, {
      versionId,
      byPartyId: seeded.first.parties.operator,
      kind: 'extra_work',
      edit: {
        lines: [
          {
            lineKey: 'extra-1',
            add: { title: 'Board over the hole', category: 'general_fixing', minutes: 30 },
          },
        ],
      },
    });
    await acceptOfferedQuote(db, seeded.first, {
      versionId: offered.versionId,
      byPartyId: seeded.first.parties.customer,
    });
    // Ben then edits the accepted version at his desk: the replacement is hers to accept, not his to be placed on.
    const edit = await approveOrEditQuote(db, seeded.first, {
      versionId: offered.versionId,
      byPartyId: seeded.first.parties.operator,
      edit: { lines: [{ lineKey: 'extra-1', minutes: 120 }] },
    });
    expect(edit.versionId).not.toBe(offered.versionId);
    await paidCheckout(jobId, versionId, { band: { bandPence: 2_000, vatPence: 333 }, gift: true });
    // The record has the acceptance after the payment, as when the customer accepts the extra after paying.
    await client.exec(`SET session_replication_role = replica`);
    await client.query(
      `insert into events overriding system value select (jsonb_populate_record(null::events, to_jsonb(e) || jsonb_build_object('id', gen_random_uuid(), 'idempotency_key', e.idempotency_key || ':after', 'seq', (select max(seq) + 1 from events)))).* from events e where e.idempotency_key = $1`,
      [`quote.version_accepted:${offered.versionId}`],
    );
    await client.exec(`SET session_replication_role = origin`);
    await take(jobId, joel());
    const row = await first((scope) => liveAgreedPayOf(scope, jobId));
    expect(row).toMatchObject({ quoteVersionId: offered.versionId, routeBandPence: 1_667, giftPence: 2_700 });
    expect(row!.labourPence).toBeGreaterThan(AGREED);
  });
});

/** A booked add-on or an option chosen with a checkout: a service option line of the version, accepted. */
const withOptionLine = async (
  versionId: string,
  option: ServiceOption = 'photo_report',
  minutes?: number,
) => {
  await client.exec(`SET session_replication_role = replica`);
  await client.exec(`drop table if exists option_line`);
  await client.exec(
    `create temp table option_line as select * from quote_lines where quote_version_id = '${versionId}' limit 1`,
  );
  await client.exec(
    `update option_line set id = gen_random_uuid(), line_key = 'service_option:${option}', price_basis = 'service_option', status = 'accepted', position = position + 1000 + (random() * 1000)::int${minutes ? `, minutes = ${minutes}` : ''}`,
  );
  await client.exec(`insert into quote_lines select * from option_line`);
  await client.exec(`drop table option_line`);
  await client.exec(`SET session_replication_role = origin`);
};

const opened = (checkoutId: string, jobId: string, versionId: string) =>
  first((scope) =>
    appendEvent(scope, {
      type: 'checkout.opened',
      actor: BY,
      subjectId: checkoutId,
      payload: {
        quoteVersionId: versionId,
        bookingId: null,
        paymentOption: 'deposit_then_balance',
        amountPence: 6_700,
      },
      idempotencyKey: `checkout.opened:${checkoutId}`,
      jobId,
    }),
  );

const optionsChosen = (versionId: string, jobId: string, option: ServiceOption = 'photo_report') =>
  first((scope) =>
    appendEvent(scope, {
      type: 'quote.service_options_chosen',
      actor: BY,
      subjectId: versionId,
      payload: { quoteId: randomUUID(), versionNo: 1, options: [option], optionsPence: 1_000 },
      idempotencyKey: `quote.service_options_chosen:${versionId}`,
      jobId,
    }),
  );

describe('the work a checkout was paid for (HAO-1274: the paid selection stays with its checkout)', () => {
  it('leaves out an option a later checkout added to the version before this one settled', async () => {
    const { jobId, versionId } = await unheldJob();
    const first1 = await paidCheckout(jobId, versionId);
    await opened(first1, jobId, versionId);
    const second = randomUUID();
    await opened(second, jobId, versionId);
    await withOptionLine(versionId);
    await optionsChosen(versionId, jobId);
    await take(jobId, joel());
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toMatchObject({ totalPence: AGREED });
  });

  it('keeps the option its own checkout chose as it opened', async () => {
    const { jobId, versionId } = await unheldJob();
    const own = await paidCheckout(jobId, versionId);
    await opened(own, jobId, versionId);
    await withOptionLine(versionId);
    await optionsChosen(versionId, jobId);
    await take(jobId, joel());
    expect((await first((scope) => liveAgreedPayOf(scope, jobId)))!.totalPence).toBeGreaterThan(AGREED);
  });
});

describe('the options a replacement checkout charged', () => {
  it('keeps the option an expired checkout added, for the checkout opened after it that charged it', async () => {
    const { jobId, versionId } = await unheldJob();
    await opened(randomUUID(), jobId, versionId);
    await withOptionLine(versionId);
    await optionsChosen(versionId, jobId);
    const replacement = await paidCheckout(jobId, versionId);
    await opened(replacement, jobId, versionId);
    await take(jobId, joel());
    expect((await first((scope) => liveAgreedPayOf(scope, jobId)))!.totalPence).toBeGreaterThan(AGREED);
  });

  it('does not credit an option an abandoned checkout added to a later purchase on the paid version', async () => {
    const { jobId, versionId } = await unheldJob();
    const paid = await paidCheckout(jobId, versionId);
    await opened(paid, jobId, versionId);
    await opened(randomUUID(), jobId, versionId);
    await withOptionLine(versionId);
    await optionsChosen(versionId, jobId);
    await take(jobId, joel());
    await first((scope) =>
      reviseAgreedPay(scope, { jobId, quoteVersionId: versionId, causeId: randomUUID(), by: BY, at: NOW }),
    );
    expect((await first((scope) => liveAgreedPayOf(scope, jobId)))!.totalPence).toBe(AGREED);
  });
});

describe('two options bought after booking on one version, with an older build before the newer one', () => {
  it('recovers each purchase as its own change, the first without the second\u2019s option', async () => {
    const { jobId, versionId } = await unheldJob();
    const paid = await paidCheckout(jobId, versionId);
    await opened(paid, jobId, versionId);
    await take(jobId, joel());
    await withOptionLine(versionId, 'key_collection', 90);
    await withOptionLine(versionId, 'alarm_check', 30);
    await client.exec(`SET session_replication_role = replica`);
    await client.query(
      `update quote_versions set pricing = jsonb_set(pricing, '{optionsAddedAfterBooking}', '["key_collection","alarm_check"]') where id = $1`,
      [versionId],
    );
    await client.exec(`SET session_replication_role = origin`);
    const bought = (option: ServiceOption) =>
      first((scope) =>
        appendEvent(scope, {
          type: 'quote.service_options_chosen',
          actor: BY,
          subjectId: versionId,
          payload: { quoteId: randomUUID(), versionNo: 1, options: [option], optionsPence: 1_000 },
          idempotencyKey: `quote.service_options_chosen:${versionId}:${option}`,
          jobId,
        }),
      );
    await bought('key_collection');
    await bought('alarm_check');
    const changeOf = (option: string) =>
      first((scope) =>
        recordedPayChange(scope, {
          jobId,
          contractorPartyId: joel(),
          subjectId: optionPurchaseCause(versionId, [option]),
        }),
      );
    await first((scope) => backfillAgreedPay(scope, NOW));
    const now = (await first((scope) => liveAgreedPayOf(scope, jobId)))!.totalPence;
    const [one, two] = [await changeOf('key_collection'), await changeOf('alarm_check')];
    // The two purchases carry different times, so each change differs and a swap fails.
    expect([one, two]).toEqual([3_700, 3_800]);
    expect(one! + two!).toBe(now - AGREED);
  });
});

describe('accepted extra work on a paid job (HAO-1274: the paid checkout binds its options and band)', () => {
  /** Extra work on the version, accepted before the payment is recorded; the lead then agrees to it by name. */
  const extraOn = async (versionId: string) => {
    const offered = await approveOrEditQuote(db, seeded.first, {
      versionId,
      byPartyId: joel(),
      kind: 'extra_work',
      edit: {
        lines: [
          {
            lineKey: 'extra-1',
            add: { title: 'Board over the hole', category: 'general_fixing', minutes: 30 },
          },
        ],
      },
    });
    await acceptOfferedQuote(db, seeded.first, {
      versionId: offered.versionId,
      byPartyId: seeded.first.parties.customer,
    });
    return offered.versionId;
  };
  const agreeExtra = async (jobId: string, extraId: string) => {
    await first((scope) =>
      reviseAgreedPay(scope, { jobId, quoteVersionId: extraId, causeId: extraId, by: BY, at: NOW }),
    );
    return first((scope) => liveAgreedPayOf(scope, jobId));
  };

  it('does not count an option an abandoned checkout added to the paid version, copied into the extra work', async () => {
    const control = await unheldJob();
    await take(control.jobId, joel());
    const controlExtra = await extraOn(control.versionId);
    await opened(await paidCheckout(control.jobId, control.versionId), control.jobId, control.versionId);
    const expected = (await agreeExtra(control.jobId, controlExtra))!.totalPence;

    const { jobId, versionId } = await unheldJob();
    await withOptionLine(versionId);
    await take(jobId, joel());
    const extra = await extraOn(versionId);
    await opened(await paidCheckout(jobId, versionId), jobId, versionId);
    await opened(randomUUID(), jobId, versionId);
    await optionsChosen(versionId, jobId);
    expect((await agreeExtra(jobId, extra))!.totalPence).toBe(expected);
    // The payment recorded after the lead's rows is caught up here, so later tests start from a settled business.
    await first((scope) => backfillAgreedPay(scope, NOW));
  });

  it('replays accepted extra work with the option the checkout paid for, and without one it never bought', async () => {
    const run = async (paidByCheckout: boolean, boughtLater: boolean | 'resold') => {
      const { jobId, versionId } = await unheldJob();
      await withOptionLine(versionId, 'key_collection', 90);
      // Paid before the lead is placed: the opening, its option choice and the payment come first.
      await paidCheckout(jobId, versionId, { opening: { abandonedFirst: !paidByCheckout } });
      await take(jobId, joel());
      const heldAgain = async (releasedAt: string | null) => {
        await client.exec('ALTER TABLE assignments DISABLE TRIGGER require_event');
        await client.query(
          `update assignments set released_at = $2::timestamptz, released_reason = case when $2::timestamptz is null then null else 'reassigned' end where job_id = $1 and role = 'lead'`,
          [jobId, releasedAt],
        );
        await client.exec('ALTER TABLE assignments ENABLE TRIGGER require_event');
      };
      // An older build accepts each piece of extra work and writes no row for it.
      const extra = async (baseVersionId: string, lineKey: string) => {
        const offered = await approveOrEditQuote(db, seeded.first, {
          versionId: baseVersionId,
          byPartyId: joel(),
          kind: 'extra_work',
          edit: {
            lines: [{ lineKey, add: { title: `Work ${lineKey}`, category: 'general_fixing', minutes: 30 } }],
          },
        });
        await heldAgain('2026-10-12T10:00:30Z');
        await acceptOfferedQuote(db, seeded.first, {
          versionId: offered.versionId,
          byPartyId: seeded.first.parties.customer,
        });
        await heldAgain(null);
        return offered.versionId;
      };
      const b = await extra(versionId, 'extra-b');
      const c = await extra(b, 'extra-c');
      if (boughtLater === 'resold') {
        // C's work drops the option the checkout paid for (a historical line write), and the customer buys it
        // back on C through the booked-option writer: a new sale after C was accepted.
        await client.exec(`SET session_replication_role = replica`);
        await client.query(
          `delete from quote_lines where quote_version_id = $1 and line_key = 'service_option:key_collection'`,
          [c],
        );
        await client.query(
          `update quote_versions set pricing = (pricing - 'optionsAddedAfterBooking') || '{"factorBasis":{}}'::jsonb where id = $1`,
          [c],
        );
        await client.exec(`SET session_replication_role = origin`);
        await first((scope) =>
          addServiceOptionLinesAfterBooking(scope, {
            versionId: c,
            options: ['key_collection'],
            workPence: 0,
            by: BY,
            at: new Date('2026-10-13T10:00:00Z'),
          }),
        );
      } else if (boughtLater)
        await first((scope) =>
          appendEvent(scope, {
            type: 'quote.service_options_chosen',
            actor: BY,
            subjectId: c,
            payload: {
              quoteId: randomUUID(),
              versionNo: 3,
              options: ['key_collection'],
              optionsPence: 1_000,
            },
            idempotencyKey: `quote.service_options_chosen:${c}:key_collection`,
            jobId,
          }),
        );
      await first((scope) => backfillAgreedPay(scope, NOW));
      const changeOf = (subjectId: string) =>
        first((scope) => recordedPayChange(scope, { jobId, contractorPartyId: joel(), subjectId }));
      return {
        changeB: await changeOf(b),
        changeC: await changeOf(c),
        purchase: await changeOf(optionPurchaseCause(c, ['key_collection'])),
        total: (await first((scope) => liveAgreedPayOf(scope, jobId)))!.totalPence,
      };
    };
    // Paid for by the checkout: B and C each add one 30-minute job, and the option stays in the pay (17,100p),
    // and nothing is sold later.
    expect(await run(true, false)).toEqual({ changeB: 2_300, changeC: 2_300, purchase: null, total: 17_100 });
    // Only copied into B from an abandoned checkout: B is without it (2,200p), and only a real purchase on C
    // brings it in, as its own 3,800p change.
    expect(await run(false, false)).toEqual({
      changeB: 2_200,
      changeC: 2_300,
      purchase: null,
      total: 13_300,
    });
    expect(await run(false, true)).toEqual({
      changeB: 2_200,
      changeC: 2_300,
      purchase: 3_800,
      total: 17_100,
    });
    // Paid for, carried by B, dropped by C and sold again on C by the booked-option writer: C's change is its
    // own work less the dropped option (2,300 - 3,800), and the new sale is its own 1,100p, never C's.
    expect(await run(true, 'resold')).toEqual({
      changeB: 2_300,
      changeC: -1_500,
      purchase: 1_100,
      total: 14_400,
    });
  });

  it('keeps the checkout’s own route band when the extra work is agreed', async () => {
    const { jobId, versionId } = await unheldJob();
    await take(jobId, joel());
    const extra = await extraOn(versionId);
    await paidCheckout(jobId, versionId, { band: { bandPence: 2_000, vatPence: 333 } });
    expect(await agreeExtra(jobId, extra)).toMatchObject({ routeBandPence: 1_667 });
    await first((scope) => backfillAgreedPay(scope, NOW));
  });
});

describe('a purchase the new build takes after an older build took another on the same version', () => {
  it('tells him each purchase’s own change, never the earlier one again', async () => {
    const { jobId, versionId } = await unheldJob();
    await opened(await paidCheckout(jobId, versionId), jobId, versionId);
    await take(jobId, joel());
    const buy = (option: ServiceOption) =>
      first((scope) =>
        appendEvent(scope, {
          type: 'quote.service_options_chosen',
          actor: BY,
          subjectId: versionId,
          payload: { quoteId: randomUUID(), versionNo: 1, options: [option], optionsPence: 1_000 },
          idempotencyKey: `quote.service_options_chosen:${versionId}:${option}`,
          jobId,
        }),
      );
    const bought = async (added: ServiceOption, all: ServiceOption[]) => {
      await withOptionLine(versionId, added, added === 'key_collection' ? 90 : 30);
      await client.exec(`SET session_replication_role = replica`);
      await client.query(
        `update quote_versions set pricing = jsonb_set(pricing, '{optionsAddedAfterBooking}', $2::jsonb) where id = $1`,
        [versionId, JSON.stringify(all)],
      );
      await client.exec(`SET session_replication_role = origin`);
    };
    // The older build bought key_collection and wrote no row; the new build then buys alarm_check, live.
    await bought('key_collection', ['key_collection']);
    await buy('key_collection');
    const afterOlder = await first((scope) => liveAgreedPayOf(scope, jobId));
    expect(afterOlder!.totalPence).toBe(AGREED);
    await bought('alarm_check', ['key_collection', 'alarm_check']);
    await buy('alarm_check');
    await first((scope) =>
      reviseAgreedPay(scope, {
        jobId,
        quoteVersionId: versionId,
        causeId: optionPurchaseCause(versionId, ['alarm_check']),
        by: BY,
        at: NOW,
      }),
    );
    const changeOf = (option: string) =>
      first((scope) =>
        recordedPayChange(scope, {
          jobId,
          contractorPartyId: joel(),
          subjectId: optionPurchaseCause(versionId, [option]),
        }),
      );
    const final = (await first((scope) => liveAgreedPayOf(scope, jobId)))!.totalPence;
    const [one, two] = [await changeOf('key_collection'), await changeOf('alarm_check')];
    // The two purchases carry different times, so each change differs and a swap fails.
    expect([one, two]).toEqual([3_700, 3_800]);
    expect(one! + two!).toBe(final - AGREED);
  });
});

describe('a band the record cannot prove', () => {
  const chosen = (versionId: string, jobId: string, key: string) =>
    first((scope) =>
      appendEvent(scope, {
        type: 'quote.date_route_chosen',
        actor: BY,
        subjectId: versionId,
        payload: {
          quoteId: randomUUID(),
          versionNo: 1,
          day: '2026-10-14',
          band: 'new_day',
          bandPence: 2_000,
          vatPence: 333,
        },
        idempotencyKey: key,
        jobId,
      }),
    );

  it('recovers the choice the version held when a checkout with no choice of its own opened', async () => {
    const { jobId, versionId } = await unheldJob();
    await chosen(versionId, jobId, `quote.date_route_chosen:${versionId}:older`);
    const checkoutId = await paidCheckout(jobId, versionId, { noOwnEvent: true });
    await opened(checkoutId, jobId, versionId);
    await take(jobId, joel());
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toMatchObject({ routeBandPence: 1_667 });
    expect(await rows(`select 1 from exceptions where job_id = $1 and kind = 'anomaly'`, [jobId])).toEqual(
      [],
    );
  });

  it('flags the band of a checkout opened with none recorded when only a later choice is on the record', async () => {
    const { jobId, versionId } = await unheldJob();
    const checkoutId = await paidCheckout(jobId, versionId, { noOwnEvent: true });
    await opened(checkoutId, jobId, versionId);
    await chosen(versionId, jobId, `quote.date_route_chosen:${versionId}:later`);
    await take(jobId, joel());
    // Only a later choice is on the record: the earlier one may have gone unrecorded, so none is proved
    // and Ben is told, with the paid version's own standing choice (none) used.
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toMatchObject({ routeBandPence: 0 });
    expect(
      await rows<{ reason: string }>(`select reason from exceptions where job_id = $1 and kind = 'anomaly'`, [
        jobId,
      ]),
    ).toEqual([{ reason: 'agreed_band_unproven' }]);
  });

  it('flags an unproven band even when the checkout leaves the agreement exactly as it was', async () => {
    const { jobId, versionId } = await unheldJob();
    await take(jobId, joel());
    const before = await first((scope) => liveAgreedPayOf(scope, jobId));
    const checkoutId = await paidCheckout(jobId, versionId, { noOwnEvent: true });
    await opened(checkoutId, jobId, versionId);
    await chosen(versionId, jobId, `quote.date_route_chosen:${versionId}:later`);
    const written = await first((scope) => reviseAgreedPay(scope, { jobId, checkoutId, by: BY, at: NOW }));
    expect(written).toMatchObject({ written: false, changePence: 0 });
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toMatchObject({
      revision: before!.revision,
    });
    expect(
      await rows<{ reason: string }>(`select reason from exceptions where job_id = $1 and kind = 'anomaly'`, [
        jobId,
      ]),
    ).toEqual([{ reason: 'agreed_band_unproven' }]);
    expect(await first((scope) => holdingExceptions(scope, jobId))).toBe(0);
    // Ben clears it; the same checkout replayed by a later pass or sign-off does not raise it again.
    const [card] = await rows<{ public_key: string }>(
      `select public_key from exceptions where job_id = $1 and kind = 'anomaly' and resolved_at is null`,
      [jobId],
    );
    await first((scope) => resolveException(scope, { key: card!.public_key, resolution: 'cleared', by: BY }));
    await first((scope) => backfillAgreedPay(scope, NOW));
    await first((scope) => reviseAgreedPay(scope, { jobId, checkoutId, by: BY, at: NOW }));
    expect(
      await rows(`select 1 from exceptions where job_id = $1 and kind = 'anomaly' and resolved_at is null`, [
        jobId,
      ]),
    ).toEqual([]);
  });

  it('uses the version’s band and tells Ben when no event ever recorded one', async () => {
    const { jobId, versionId } = await unheldJob();
    await client.exec(`SET session_replication_role = replica`);
    await client.query(
      `update quote_versions set pricing = jsonb_set(pricing, '{dateRouteChosen}', '{"day":"2026-10-14","band":"new_day","bandPence":2000,"vatPence":333}') where id = $1`,
      [versionId],
    );
    await client.exec(`SET session_replication_role = origin`);
    const checkoutId = await paidCheckout(jobId, versionId, { noOwnEvent: true });
    await opened(checkoutId, jobId, versionId);
    await take(jobId, joel());
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toMatchObject({ routeBandPence: 1_667 });
    expect(
      await rows<{ reason: string }>(`select reason from exceptions where job_id = $1 and kind = 'anomaly'`, [
        jobId,
      ]),
    ).toEqual([{ reason: 'agreed_band_unproven' }]);
    // Ben checks it, and the job still completes and invoices.
    expect(await first((scope) => holdingExceptions(scope, jobId))).toBe(0);
  });
});

describe('what an accepted change did to his pay when it wrote no row', () => {
  it('records a no-change result beside an unrelated row, and holds an option notice it cannot match', async () => {
    const { jobId, versionId } = await unheldJob();
    await take(jobId, joel());
    const cause = randomUUID();
    await first((scope) =>
      reviseAgreedPay(scope, { jobId, quoteVersionId: versionId, causeId: cause, by: BY, at: NOW }),
    );
    const noticeOf = (subjectId: string) => ({ jobId, contractorPartyId: joel(), subjectId });
    expect(await first((scope) => recordedPayChange(scope, noticeOf(cause)))).toBe(0);
    expect(await first((scope) => payChangeState(scope, noticeOf(cause), NOW))).toBe('settled');
    // An option notice from before purchases had an identity: no acceptance matches it, a row on its
    // version proves nothing, so it is held for Ben.
    expect(await first((scope) => payChangeState(scope, noticeOf(randomUUID()), NOW))).toBe('legacy');
  });
});

describe('a lead with no row who held the job through two accepted changes (HAO-1274: recover proven changes)', () => {
  it('tells each change over the figure before it, without inserting a row ahead of his current one', async () => {
    const { jobId, versionId } = await unheldJob();
    await withOptionLine(versionId, 'key_collection', 90);
    await paidCheckout(jobId, versionId, { opening: { abandonedFirst: false } });
    // Placed by an older build after payment: no row, and the two extras below are accepted while he holds it.
    await legacyLead(jobId, joel());
    const accept = async (baseVersionId: string, lineKey: string) => {
      const offered = await approveOrEditQuote(db, seeded.first, {
        versionId: baseVersionId,
        byPartyId: joel(),
        kind: 'extra_work',
        edit: {
          lines: [{ lineKey, add: { title: `Work ${lineKey}`, category: 'general_fixing', minutes: 30 } }],
        },
      });
      // A lead released across the acceptance: the new build writes no row, as the older build did.
      await setLeadReleased(jobId, '2026-10-12T10:00:30Z');
      await acceptOfferedQuote(db, seeded.first, {
        versionId: offered.versionId,
        byPartyId: seeded.first.parties.customer,
      });
      await setLeadReleased(jobId, null);
      return offered.versionId;
    };
    const b = await accept(versionId, 'extra-b');
    const c = await accept(b, 'extra-c');
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toBeNull();

    await first((scope) => backfillAgreedPay(scope, NOW));
    const current = await first((scope) => liveAgreedPayOf(scope, jobId));
    expect(current).toMatchObject({ basis: 'backfilled', revision: 1, quoteVersionId: c });
    const changeOf = (subjectId: string) =>
      first((scope) => recordedPayChange(scope, { jobId, contractorPartyId: joel(), subjectId }));
    expect([await changeOf(b), await changeOf(c)]).toEqual([2_300, 2_300]);
    expect(current!.totalPence).toBe(17_100);
    // Said again: nothing new, and the current row is where it was.
    await first((scope) => backfillAgreedPay(scope, NOW));
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toMatchObject({ revision: 1 });
    expect(await changeOf(versionId)).toBeNull();
  });

  it('keeps B’s change when the live write of C is what makes his first row', async () => {
    const { jobId, versionId } = await unheldJob();
    await withOptionLine(versionId, 'key_collection', 90);
    await paidCheckout(jobId, versionId, { opening: { abandonedFirst: false } });
    await legacyLead(jobId, joel());
    const offer = (baseVersionId: string, lineKey: string) =>
      approveOrEditQuote(db, seeded.first, {
        versionId: baseVersionId,
        byPartyId: joel(),
        kind: 'extra_work',
        edit: {
          lines: [{ lineKey, add: { title: `Work ${lineKey}`, category: 'general_fixing', minutes: 30 } }],
        },
      });
    const accept = (offeredId: string) =>
      acceptOfferedQuote(db, seeded.first, {
        versionId: offeredId,
        byPartyId: seeded.first.parties.customer,
      });
    // B: accepted by the older build (no row written). C: accepted on the live path, which writes his first row.
    const b = await offer(versionId, 'extra-b');
    await setLeadReleased(jobId, '2026-10-12T10:00:30Z');
    await accept(b.versionId);
    await setLeadReleased(jobId, null);
    const c = await offer(b.versionId, 'extra-c');
    await accept(c.versionId);

    const current = await first((scope) => liveAgreedPayOf(scope, jobId));
    expect(current).toMatchObject({ revision: 1, quoteVersionId: c.versionId, totalPence: 17_100 });
    const changeOf = (subjectId: string) =>
      first((scope) => recordedPayChange(scope, { jobId, contractorPartyId: joel(), subjectId }));
    expect([await changeOf(b.versionId), await changeOf(c.versionId)]).toEqual([2_300, 2_300]);
    expect(await first((scope) => backfillAgreedPay(scope, NOW))).toEqual({ written: 0 });
    expect([await changeOf(b.versionId), await changeOf(c.versionId)]).toEqual([2_300, 2_300]);
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toEqual(current);
  });

  it('agrees his first row on what she last accepted when the desk or system approves with no acceptance of its own', async () => {
    const { jobId, versionId } = await unheldJob();
    await withOptionLine(versionId, 'key_collection', 90);
    await paidCheckout(jobId, versionId, { opening: { abandonedFirst: false } });
    await legacyLead(jobId, joel());
    const b = await approveOrEditQuote(db, seeded.first, {
      versionId,
      byPartyId: joel(),
      kind: 'extra_work',
      edit: {
        lines: [
          { lineKey: 'extra-b', add: { title: 'Work extra-b', category: 'general_fixing', minutes: 30 } },
        ],
      },
    });
    await setLeadReleased(jobId, '2026-10-12T10:00:30Z');
    await acceptOfferedQuote(db, seeded.first, {
      versionId: b.versionId,
      byPartyId: seeded.first.parties.customer,
    });
    await setLeadReleased(jobId, null);
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toBeNull();

    // A first approval with no cause (the desk's, or the system's) on a job she already paid work for.
    const written = await first((scope) =>
      reviseAgreedPay(scope, { jobId, quoteVersionId: versionId, firstOnly: true, by: BY, at: NOW }),
    );
    expect(written).toMatchObject({ written: true });
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toMatchObject({
      quoteVersionId: b.versionId,
      totalPence: 14_800,
    });
    // B's notice reads its own 2,300p (£148 less the £125 before it), not the opening figure and the change added.
    const changeOfB = () =>
      first((scope) =>
        recordedPayChange(scope, { jobId, contractorPartyId: joel(), subjectId: b.versionId }),
      );
    expect(await changeOfB()).toBe(2_300);
    // Said again: nothing new, and the notice reads the same.
    expect(await first((scope) => backfillAgreedPay(scope, NOW))).toEqual({ written: 0 });
    expect(await changeOfB()).toBe(2_300);
  });

  it('does not tell him a change the customer accepted before his assignment began', async () => {
    const { jobId, versionId } = await unheldJob();
    await withOptionLine(versionId, 'key_collection', 90);
    await paidCheckout(jobId, versionId, { opening: { abandonedFirst: false } });
    // An earlier holder (an older build wrote no row for him) offers B, and is gone when the customer accepts it.
    await legacyLead(jobId, joel());
    const b = await approveOrEditQuote(db, seeded.first, {
      versionId,
      byPartyId: joel(),
      kind: 'extra_work',
      edit: {
        lines: [
          { lineKey: 'extra-b', add: { title: 'Work extra-b', category: 'general_fixing', minutes: 30 } },
        ],
      },
    });
    await setLeadReleased(jobId, '2026-10-12T10:00:30Z');
    await acceptOfferedQuote(db, seeded.first, {
      versionId: b.versionId,
      byPartyId: seeded.first.parties.customer,
    });
    // He is placed after B was accepted: B belongs to an earlier tenure.
    await legacyLead(jobId, joel());
    await first((scope) =>
      reviseAgreedPay(scope, { jobId, quoteVersionId: versionId, firstOnly: true, by: BY, at: NOW }),
    );
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toMatchObject({
      quoteVersionId: b.versionId,
    });
    expect(
      await first((scope) =>
        recordedPayChange(scope, { jobId, contractorPartyId: joel(), subjectId: b.versionId }),
      ),
    ).toBeNull();
  });
});

describe('an older acceptance after a newer row already stands (HAO-1274: recover the earlier change)', () => {
  it('records the change B made from its own version, ahead of no row and without moving the newer one', async () => {
    const { jobId, versionId } = await unheldJob();
    await take(jobId, joel());
    const heldAgain = async (releasedAt: string | null) => {
      await client.exec('ALTER TABLE assignments DISABLE TRIGGER require_event');
      await client.query(
        `update assignments set released_at = $2::timestamptz, released_reason = case when $2::timestamptz is null then null else 'reassigned' end where job_id = $1 and role = 'lead'`,
        [jobId, releasedAt],
      );
      await client.exec('ALTER TABLE assignments ENABLE TRIGGER require_event');
    };
    const extra = (baseVersionId: string, lineKey: string) =>
      approveOrEditQuote(db, seeded.first, {
        versionId: baseVersionId,
        byPartyId: joel(),
        kind: 'extra_work',
        edit: {
          lines: [{ lineKey, add: { title: `Work ${lineKey}`, category: 'general_fixing', minutes: 30 } }],
        },
      });
    const b = await extra(versionId, 'extra-b');
    await heldAgain('2026-10-12T10:00:30Z');
    await acceptOfferedQuote(db, seeded.first, {
      versionId: b.versionId,
      byPartyId: seeded.first.parties.customer,
    });
    await heldAgain(null);
    const c = await extra(b.versionId, 'extra-c');
    await acceptOfferedQuote(db, seeded.first, {
      versionId: c.versionId,
      byPartyId: seeded.first.parties.customer,
    });
    const newer = await first((scope) => liveAgreedPayOf(scope, jobId));
    // The new build's write of C first writes B, which an older build accepted before it, in its own place.
    expect(newer).toMatchObject({ quoteVersionId: c.versionId, revision: 3 });
    const changeOfB = () =>
      first((scope) =>
        recordedPayChange(scope, { jobId, contractorPartyId: joel(), subjectId: b.versionId }),
      );
    expect(await first((scope) => backfillAgreedPay(scope, NOW))).toEqual({ written: 0 });
    const recovered = await changeOfB();
    expect(recovered).toBeGreaterThan(0);
    expect(recovered).toBeLessThan(newer!.totalPence - AGREED);
    // Said again: nothing new, and the newer agreement is where it was.
    expect(await first((scope) => backfillAgreedPay(scope, NOW))).toEqual({ written: 0 });
    expect(await changeOfB()).toBe(recovered);
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toEqual(newer);
  });
  it('recovers the earlier change and keeps the newer row when that state already stands', async () => {
    const { jobId, versionId } = await unheldJob();
    await take(jobId, joel());
    const heldAgain = async (releasedAt: string | null) => {
      await client.exec('ALTER TABLE assignments DISABLE TRIGGER require_event');
      await client.query(
        `update assignments set released_at = $2::timestamptz, released_reason = case when $2::timestamptz is null then null else 'reassigned' end where job_id = $1 and role = 'lead'`,
        [jobId, releasedAt],
      );
      await client.exec('ALTER TABLE assignments ENABLE TRIGGER require_event');
    };
    const propose = (baseVersionId: string, lineKey: string) =>
      approveOrEditQuote(db, seeded.first, {
        versionId: baseVersionId,
        byPartyId: joel(),
        kind: 'extra_work',
        edit: {
          lines: [{ lineKey, add: { title: `Work ${lineKey}`, category: 'general_fixing', minutes: 30 } }],
        },
      });
    const acceptWhileReleased = async (offeredId: string) => {
      await heldAgain('2026-10-12T10:00:30Z');
      await acceptOfferedQuote(db, seeded.first, {
        versionId: offeredId,
        byPartyId: seeded.first.parties.customer,
      });
      await heldAgain(null);
    };
    const b = await propose(versionId, 'extra-b');
    await acceptWhileReleased(b.versionId);
    const c = await propose(b.versionId, 'extra-c');
    await acceptWhileReleased(c.versionId);
    // An older build wrote the row of C and none of B's: the state the live writer now prevents.
    const wroteC = await first(async (scope) =>
      agreePay(scope, {
        assignmentId: (await liveAgreedPayOf(scope, jobId))!.assignmentId,
        jobId,
        contractorPartyId: joel(),
        basis: 'quote_revised',
        by: BY,
        at: NOW,
        quoteVersionId: c.versionId,
        versionAsAccepted: true,
        causeId: c.versionId,
      }),
    );
    expect(wroteC).toMatchObject({ written: true });
    const newer = await first((scope) => liveAgreedPayOf(scope, jobId));
    expect(newer).toMatchObject({ quoteVersionId: c.versionId, revision: 2 });
    await first((scope) => backfillAgreedPay(scope, NOW));
    const changeOfB = await first((scope) =>
      recordedPayChange(scope, { jobId, contractorPartyId: joel(), subjectId: b.versionId }),
    );
    // B's own figure less what stood before it; C's row is not touched.
    // C stands at 4,500p over what he first agreed; B, accepted first, had raised it by 2,200p of that.
    expect([wroteC!.changePence, changeOfB]).toEqual([4_500, 2_200]);
    expect(await first((scope) => liveAgreedPayOf(scope, jobId))).toEqual(newer);
  });
});

// Intent (HAO-2203, from HAO-876 Part 3's plan: "Pay: each part is paid on its own lines, with its own
// visit minimum"): a team day's partner agrees to their own lines alone and the lead to the rest, each
// is paid at sign-off, and the partner goes with the lead.
describe('a team day’s partner', () => {
  // Joel works Mondays in the seed, and Callum is no handyman there: both work Thursdays here.
  beforeAll(() =>
    first(async (scope) => {
      await assignRole(scope, { partyId: callum(), role: 'contractor', by: BY });
      for (const partyId of [joel(), callum()])
        await setStandingDay(
          scope,
          { partyId, dayOfWeek: 4, startTime: '09:00', endTime: '18:00', isActive: true, by: BY },
          NOW,
        );
    }),
  );

  /**
   * A team day standing on the job: Joel's confirmed booking of the tap's hour on a Thursday `day`, and
   * Callum's part of it beside him, the shelves, as a team day's hold and payment leave them.
   */
  const teamDay = (jobId: string, day: string, partnerPartyId = callum()) =>
    first(async (scope) => {
      const held = await holdSlot(
        scope,
        { jobId, contractorPartyId: joel(), day, slot: 'am', minutes: 60, by: BY },
        NOW,
      );
      await confirmBooking(scope, { bookingId: held.bookingId, by: BY, confirmationDueAt: NOW }, NOW);
      const [shelves] = await scope.tx
        .select({ id: schema.quoteLines.id })
        .from(schema.quoteLines)
        .innerJoin(
          schema.quoteVersions,
          and(
            eq(schema.quoteVersions.businessId, schema.quoteLines.businessId),
            eq(schema.quoteVersions.id, schema.quoteLines.quoteVersionId),
          ),
        )
        .innerJoin(
          schema.quotes,
          and(
            eq(schema.quotes.businessId, schema.quoteVersions.businessId),
            eq(schema.quotes.id, schema.quoteVersions.quoteId),
          ),
        )
        .where(and(eq(schema.quotes.jobId, jobId), eq(schema.quoteLines.category, 'shelving')));
      await placeTeamPart(
        scope,
        {
          jobId,
          bookingId: held.bookingId,
          leadPartyId: joel(),
          partnerPartyId,
          day,
          leadSlot: 'am',
          minutes: 90,
          lineIds: [shelves!.id],
          by: BY,
        },
        NOW,
      );
    });

  const liveRoles = (jobId: string) =>
    rows<{ role: string; party: string }>(
      `select role, contractor_party_id as party from assignments where job_id = $1 and released_at is null order by role`,
      [jobId],
    );

  it('agrees the lead the tap and the partner the shelves, each at their own visit minimum', async () => {
    const { jobId, versionId } = await unheldJob();
    await payByTiers(versionId);
    await teamDay(jobId, '2026-10-15');
    await take(jobId, joel());

    expect(await liveRoles(jobId)).toEqual([
      { role: 'lead', party: joel() },
      { role: 'specialist', party: callum() },
    ]);
    // Pay tiers version 1 on the labour as priced. The tap (£90, plumbing, the specialist tier): 55% is £49.50,
    // under that tier's £60 visit minimum, so £60. The shelves (£120, the general tier): 45% is £54, over
    // its £40 minimum. Together they were one visit at £103.50, £104 to the whole pound (TIER_PAY).
    const lead = await first((scope) => liveAgreedPayOf(scope, jobId));
    const partner = await first((scope) => liveAgreedPayOf(scope, jobId, callum()));
    expect(lead).toMatchObject({ contractorPartyId: joel(), basis: 'assigned', totalPence: 6_000 });
    expect(partner).toMatchObject({
      contractorPartyId: callum(),
      basis: 'assigned',
      labourPence: 5_400,
      routeBandPence: 0,
      giftPence: 0,
    });
    // The lead's own screen never reads the partner's row.
    expect(await first((scope) => liveAgreedPayOf(scope, jobId, joel()))).toEqual(lead);
  });

  it('releases the partner with the lead, leaving each row as history', async () => {
    const { jobId } = await unheldJob();
    await teamDay(jobId, '2026-10-22');
    await take(jobId, joel());
    await release(jobId, new Date(NOW.getTime() + 1000));

    expect(await liveRoles(jobId)).toEqual([]);
    expect(await first((scope) => liveAgreedPayOf(scope, jobId, callum()))).toBeNull();
    expect(
      await rows(
        `select role, released_reason as reason from assignments where job_id = $1 and released_at is not null order by role`,
        [jobId],
      ),
    ).toEqual([
      { role: 'lead', reason: 'reassigned' },
      { role: 'specialist', reason: 'reassigned' },
    ]);
  });

  it('agrees each again on their own lines when the customer accepts extra work, the new line the lead’s', async () => {
    const { jobId, versionId } = await unheldJob();
    await teamDay(jobId, '2026-10-29');
    await take(jobId, joel());
    const before = await first((scope) => liveAgreedPayOf(scope, jobId));
    const partnerBefore = await first((scope) => liveAgreedPayOf(scope, jobId, callum()));
    const offered = await approveOrEditQuote(db, seeded.first, {
      versionId,
      byPartyId: joel(),
      kind: 'extra_work',
      edit: {
        lines: [
          {
            lineKey: 'extra-1',
            add: { title: 'Board over the hole', category: 'general_fixing', minutes: 30 },
          },
        ],
      },
    });
    await acceptOfferedQuote(db, seeded.first, {
      versionId: offered.versionId,
      byPartyId: seeded.first.parties.customer,
    });

    const lead = await first((scope) => liveAgreedPayOf(scope, jobId));
    const partner = await first((scope) => liveAgreedPayOf(scope, jobId, callum()));
    expect(lead).toMatchObject({ basis: 'quote_revised', quoteVersionId: offered.versionId });
    expect(lead!.totalPence).toBeGreaterThan(before!.totalPence);
    // The shelves on the new version are still the partner's, at the figure they agreed.
    expect(partner).toMatchObject({
      quoteVersionId: offered.versionId,
      totalPence: partnerBefore!.totalPence,
    });
    const told = await payAgreedEvents(jobId);
    expect(told.map((event) => [event.payload.contractorPartyId, event.payload.changePence])).toEqual([
      [callum(), partnerBefore!.totalPence],
      [joel(), before!.totalPence],
      [joel(), lead!.totalPence - before!.totalPence],
      [callum(), 0],
    ]);
  });

  it('gives a lead placed after the part’s booking went the whole job alone, and no partner', async () => {
    const { jobId } = await unheldJob();
    await teamDay(jobId, '2026-11-05');
    await first(async (scope) =>
      releaseBooking(scope, (await loadJobBooking(scope, jobId))!, 'replaced', BY, NOW),
    );
    await take(jobId, joel());

    expect(await liveRoles(jobId)).toEqual([{ role: 'lead', party: joel() }]);
    expect((await first((scope) => liveAgreedPayOf(scope, jobId)))!.totalPence).toBe(AGREED);
  });

  it('pays each at sign-off on their own row, and queues the partner’s payout as their own line', async () => {
    const { jobId, versionId } = await unheldJob();
    await payByTiers(versionId);
    await teamDay(jobId, '2026-11-12');
    await take(jobId, joel());
    await readyToSignOff(jobId);

    const before = await first((scope) => deskJobMoney(scope, jobId, NOW));
    expect(before.partner).toMatchObject({
      contractorPartyId: callum(),
      approvedPayPence: 5_400,
      status: 'awaiting_sign_off',
      blockers: [],
    });
    const signed = await signOff(jobId);
    // The two figures of the first test above: the tap at the specialist tier's minimum, the shelves at 45%.
    expect(signed).toMatchObject({ status: 'owed', approvedPayPence: 6_000 });
    expect(signed.partner).toMatchObject({ status: 'owed', approvedPayPence: 5_400, materialsPence: 0 });
    expect(
      await rows(
        `select contractor_party_id as party, labour_pence, materials_pence from payouts where job_id = $1 order by labour_pence`,
        [jobId],
      ),
    ).toEqual([
      { party: callum(), labour_pence: 5_400, materials_pence: 0 },
      { party: joel(), labour_pence: 6_000, materials_pence: 0 },
    ]);
    // Each payout pays the row it was agreed at: nothing differs for Ben to look at.
    expect(
      await rows(`select reason from exceptions where job_id = $1 and kind = 'anomaly'`, [jobId]),
    ).toEqual([]);
    const queued = (await first((scope) => deskPayouts(scope, NOW))).jobs.filter(
      (row) => row.jobId === jobId,
    );
    expect(queued.map((row) => [row.partnerPartyId, row.leftJobPartyId, row.money.payoutId])).toEqual([
      [undefined, undefined, signed.payoutId],
      [callum(), undefined, signed.partner!.payoutId],
    ]);
  });

  it('holds the sign-off while the partner’s own paperwork is missing, and pays nobody', async () => {
    // A handyman who never had a tax record taken.
    const newcomer = await first(async (scope) => {
      const id = randomUUID();
      await scope.tx.insert(schema.parties).values({
        id,
        businessId: scope.businessId,
        kind: 'person',
        displayName: 'Newcomer',
        createdFrom: 'seed',
      });
      await appendEvent(scope, {
        type: 'party.created',
        actor: BY,
        subjectId: id,
        payload: { kind: 'person', createdFrom: 'seed' },
        idempotencyKey: `test:party:${id}`,
        partyId: id,
      });
      await assignRole(scope, { partyId: id, role: 'contractor', by: BY });
      await setStandingDay(
        scope,
        { partyId: id, dayOfWeek: 4, startTime: '09:00', endTime: '18:00', isActive: true, by: BY },
        NOW,
      );
      return id;
    });
    const { jobId } = await unheldJob();
    await teamDay(jobId, '2026-11-19', newcomer);
    await take(jobId, joel());
    await readyToSignOff(jobId);

    const view = await first((scope) => deskJobMoney(scope, jobId, NOW));
    expect(view.blockers).toEqual(['partner_not_ready']);
    expect(view.partner!.blockers).toContain('tax_profile_missing');
    await expect(signOff(jobId)).rejects.toThrow('partner_not_ready');
    expect(await rows(`select 1 from payouts where job_id = $1`, [jobId])).toEqual([]);
  });
});
