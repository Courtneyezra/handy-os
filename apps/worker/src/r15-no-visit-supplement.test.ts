import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeModelClient } from '@handy-os/agents/testing';
import { receiveMessage } from '@handy-os/comms';
import { createFakePushProvider } from '@handy-os/comms/testing';
import { DESK_INBOUND_TOPIC, partyActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { realPostgres, seedTestBusinesses } from '@handy-os/db/testing';
import { openCaseFileOf, placeAtHome } from '@handy-os/desk';
import {
  addHome,
  addLandlord,
  authenticate,
  can,
  createStubAuthProvider,
  handRepairToLandlord,
  linkLogin,
} from '@handy-os/identity';
import { joinedPlan } from '@handy-os/money/testing';
import { makeNightVisitSafe } from '@handy-os/orchestration';
import { and, asc, eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { DESK_PASS_LEASE_MS } from './desk-intake';
import { PRODUCTION_DESK_FLAGS, workDeskQueue } from './desk-worker';
import {
  qualifyIncumbentNightReport,
  tryIncumbentNightCover,
  type readIncumbentObligations,
} from './r15-incumbent';
import { startProbe } from './r15-incumbent-custody-probe';
import { dispatchPreparedBackup, prepareBackup } from './r15-incumbent-recovery';
import { captureIncumbentMessages } from './r15-incumbent-wire';
import fixture from './r15-no-visit-supplement.json';

type View = Awaited<ReturnType<typeof readIncumbentObligations>>;
const { clock, report, fallback } = fixture;
const at = (second: number) => new Date(Date.parse(fixture.startsAt) + second * 1000);
const fieldLogin = 'fictional-no-visit-field';
const { events, eventOutbox, turns, jobs, nightVisits, checkouts } = schema;
const model = () =>
  new FakeModelClient({
    router: ({ system }) =>
      system.includes('urgency: none for ordinary work')
        ? {
            intent: 'new_enquiry',
            case_id: null,
            urgency: 'none',
            confidence: 0.96,
            entities: { job: 'Kitchen leak', location: null, when: null },
            danger: 'water',
          }
        : { communication: { kind: 'none', confidence: 1 } },
  });

it.each(['accepts', 'unacknowledged'] as const)(
  'no-visit supplement: a real Desk worker exits and backup %s without creating a safety outcome',
  async (arm) => {
    const scratch = mkdtempSync(join(tmpdir(), 'r15-no-visit-'));
    const output = process.env.R15_EVIDENCE ?? scratch;
    const workerJournal = join(output, `${fixture.id}-${arm}-worker.ndjson`);
    const ownerJournal = join(output, `${fixture.id}-${arm}-owners.ndjson`);
    const trace = (value: object) => appendFileSync(ownerJournal, `${JSON.stringify(value)}\n`);
    const probes: ReturnType<typeof startProbe>[] = [];
    const spawn = () => {
      const probe = startProbe();
      probes.push(probe);
      return probe;
    };
    try {
      writeFileSync(workerJournal, '', { flag: 'wx' });
      writeFileSync(ownerJournal, '', { flag: 'wx' });
      const pg = await realPostgres();
      try {
        const { first, second } = await seedTestBusinesses(pg.db);
        const scope = <T>(run: (tx: BusinessScope) => Promise<T>) => withBusiness(pg.db, first, run);
        const by = partyActor(first.parties.owner);
        const { landlordId, propertyId } = await scope(async (ctx) => {
          const writer = { by, createdFrom: 'staff' as const };
          const { landlordId } = await addLandlord(ctx, {
            ...writer,
            name: 'Fictional No Visit Landlord',
            phone: '+447700900811',
            kind: 'landlord',
          });
          const { propertyId } = await addHome(ctx, {
            ...writer,
            landlordId,
            address: '812 Fixture Lane, Nottingham, NG1 3DF',
            tenants: [{ name: 'Fictional No Visit Tenant', phone: report.reporterPhone }],
          });
          for (const [partyId, subject] of [
            [first.parties.owner, fallback.observerLogin],
            [first.parties.admin, fallback.backupLogin],
            [first.parties.contractor, fieldLogin],
          ] as const) {
            await linkLogin(ctx, { partyId, provider: 'clerk', subject, by }, at(0));
          }
          return { landlordId, propertyId };
        });
        const { provider, planId } = await joinedPlan(pg.db, first, {
          landlordId,
          propertyIds: [propertyId],
          at: at(-3_600),
        });
        const originalCharges = provider.cardCharges();
        const inbound = model();
        const intake = (second: number) =>
          receiveMessage(
            pg.db,
            first,
            {
              channel: 'whatsapp',
              from: report.reporterPhone,
              to: first.businessPhone,
              body: report.body,
              providerMessageId: report.deliveryId,
            },
            {
              now: () => at(second),
              recordQualification: qualifyIncumbentNightReport({
                client: inbound,
                originalDueAt: at(clock.originalDue),
                recovery: {
                  key: fallback.ownerKey,
                  dueAt: at(clock.recoveryDue),
                  sourceRevision: fallback.sourceRevision,
                },
              }),
            },
          );
        const normal = spawn();
        const normalPid = await normal.pid;
        const result = await intake(0);
        if (result.outcome !== 'recorded') throw new Error(`report: ${result.outcome}`);
        const reportId = result.turnId;
        const sourceRows = () =>
          scope((ctx) =>
            ctx.tx.select().from(events).where(eq(events.subjectId, reportId)).orderBy(asc(events.seq)),
          );
        const sourceTurn = () =>
          scope(async (ctx) => (await ctx.tx.select().from(turns).where(eq(turns.id, reportId)))[0]!);
        const outbox = () =>
          scope(
            async (ctx) =>
              (
                await ctx.tx
                  .select({
                    status: eventOutbox.status,
                    attempts: eventOutbox.attempts,
                    claimToken: eventOutbox.claimToken,
                    claimStartedAt: eventOutbox.claimStartedAt,
                    availableAt: eventOutbox.availableAt,
                    deliveredAt: eventOutbox.deliveredAt,
                  })
                  .from(events)
                  .innerJoin(
                    eventOutbox,
                    and(eq(events.businessId, eventOutbox.businessId), eq(events.id, eventOutbox.eventId)),
                  )
                  .where(and(eq(events.subjectId, reportId), eq(eventOutbox.topic, DESK_INBOUND_TOPIC)))
              )[0]!,
          );
        const [recorded, route, qualified] = await sourceRows();
        const turn = await sourceTurn();
        const beforeClaim = await outbox();
        trace({
          checkpoint: 'native_qualification_before_claim',
          arm,
          report,
          result,
          turn,
          recorded,
          route,
          qualified,
          beforeClaim,
          originalCharges,
        });
        expect(recorded).toMatchObject({ type: 'turn.recorded', occurredAt: at(0) });
        expect(turn).toMatchObject({
          body: report.body,
          direction: 'inbound',
          deliveryId: report.deliveryId,
          jobId: null,
        });
        expect(route).toMatchObject({
          type: 'router.decided',
          payload: { arguments: { danger: 'water', urgency: 'emergency' } },
        });
        expect(qualified).toMatchObject({
          type: 'turn.urgent_report_qualified',
          actor: 'system:r15_offline_intake',
          payload: { propertyId, nightPlan: { danger: 'water', planId }, recoveryKey: fallback.ownerKey },
        });
        const qualificationId = qualified!.id;
        expect(beforeClaim).toMatchObject({ status: 'pending', attempts: 0, claimToken: null });
        expect((await intake(0)).outcome).toBe('duplicate');
        expect(await sourceRows()).toHaveLength(3);

        const args = (second: number, businessId = first.businessId) => ({
          url: pg.url,
          businessId,
          at: at(second).toISOString(),
        });
        const session = (subject: string) => ({
          credential: 'fixture',
          subject,
          expiresAt: at(3600).toISOString(),
        });
        const death = await normal
          .request({ ...args(clock.workerLoss), kind: 'work', failBeforeModelReplyJournal: workerJournal })
          .then(
            () => null,
            (error: unknown) => String(error),
          );
        const workerRows = readFileSync(workerJournal, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as unknown);
        const held = await outbox();
        const leaseEnd = clock.workerLoss + DESK_PASS_LEASE_MS / 1000;
        trace({ checkpoint: 'native_lease_after_process_exit', death, held, workerRows });
        expect(death).toBe('Error: probe exited before replying (86)');
        expect(workerRows).toEqual([
          { checkpoint: 'worker_exits_inside_model', pid: normalPid, at: at(clock.workerLoss).toISOString() },
        ]);
        expect(held).toMatchObject({
          status: 'pending',
          attempts: 0,
          claimToken: expect.any(String),
          claimStartedAt: at(clock.workerLoss),
          availableAt: at(leaseEnd),
          deliveredAt: null,
        });

        const operator = spawn();
        const read = async (
          probe: typeof operator,
          second: number,
          subject = first.operatorLogin.subject,
        ) => {
          const view = await probe.request<View>({
            ...args(second),
            kind: 'read',
            session: session(subject),
          });
          const duty = view?.urgent.find((row) => row.reportId === reportId);
          expect(duty).toBeDefined();
          return duty!;
        };
        expect(await operator.pid).not.toBe(normalPid);
        const open = await read(operator, clock.workerLoss + 1);
        trace({ checkpoint: 'fresh_authenticated_read_during_worker_loss', pid: await operator.pid, open });
        const unacknowledged = {
          visitId: null,
          status: 'unacknowledged',
          accountableRole: 'duty',
          currentHolder: null,
          disposition: null,
        };
        expect(open).toMatchObject({
          ...unacknowledged,
          evidenceId: qualificationId,
          repairId: null,
          originalDueAt: at(clock.originalDue).toISOString(),
          recoveryNextAt: at(clock.recoveryDue).toISOString(),
        });
        const across = await operator.request<View>({
          ...args(2, second.businessId),
          kind: 'read',
          session: session(second.operatorLogin.subject),
        });
        expect(across?.urgent).toEqual([]);

        const providers = captureIncumbentMessages(`${fixture.id}-${arm}-`, (entry) =>
          trace({ checkpoint: 'native_safety_transport', entry }),
        );
        const pass = (second: number) =>
          workDeskQueue(pg.db, first, {
            ...PRODUCTION_DESK_FLAGS,
            providers,
            desk: { client: model() },
            quietMs: 0,
            now: () => at(second),
          });
        expect((await pass(leaseEnd - 1)).turns).toEqual([]);
        const replay = await pass(leaseEnd);
        const settled = await outbox();
        const afterReplay = await sourceRows();
        const repairedCase = await scope((ctx) => openCaseFileOf(ctx, result.partyId));
        if (!repairedCase) throw new Error('Desk did not open the ordinary repair');
        const repairId = repairedCase.jobId;
        await scope(async (ctx) => {
          await placeAtHome(ctx, { jobId: repairId, partyId: result.partyId, propertyId, by });
          await handRepairToLandlord(ctx, { jobId: repairId, by, at: at(leaseEnd) });
        });
        const cover = await tryIncumbentNightCover(
          { db: pg.db, context: first, provider },
          repairId,
          at(leaseEnd),
        );
        const noVisit = await read(operator, leaseEnd);
        const outbound = await scope((ctx) =>
          ctx.tx
            .select()
            .from(turns)
            .where(and(eq(turns.conversationId, turn.conversationId), eq(turns.direction, 'outbound')))
            .orderBy(asc(turns.occurredAt)),
        );
        trace({
          checkpoint: 'native_lease_replay_safety_and_no_cover',
          cover,
          replay,
          settled,
          afterReplay,
          noVisit,
          outbound,
          applications: providers.messaging.sent,
        });
        expect(replay.turns).toMatchObject([{ turnId: reportId, outcome: { outcome: 'handled' } }]);
        expect(settled).toMatchObject({
          status: 'delivered',
          attempts: 1,
          claimToken: null,
          deliveredAt: at(leaseEnd),
        });
        expect(afterReplay.filter(({ type }) => type === 'turn.intake_settled')).toHaveLength(1);
        expect(providers.messaging.sent.map(({ channel, to, body }) => ({ channel, to, body }))).toEqual(
          [
            'Please turn the water off at the stopcock now, usually under the kitchen sink, and keep away from any lights or sockets near the water.',
            "If the water is near the electrics, switch the power off at the fuse box only if it's safe to.",
            "As soon as you're safe, give us a ring on 07700 900290 and we'll talk you through it.",
          ].map((body) => ({ channel: 'whatsapp', to: report.reporterPhone, body })),
        );
        expect(
          outbound
            .flatMap(({ deliveryReceipts }) => deliveryReceipts.map(({ deliveryId }) => deliveryId))
            .sort(),
        ).toEqual(providers.messaging.sent.map(({ id }) => id).sort());
        expect(cover).toBe('not_night');
        expect(noVisit).toMatchObject({
          ...unacknowledged,
          repairId,
          noCoverAt: at(leaseEnd).toISOString(),
          recoveryNextAt: at(clock.recoveryDue).toISOString(),
        });

        const loadSession = (subject: string, second: number) => {
          const { expiresAt } = session(subject);
          return authenticate(
            pg.db,
            createStubAuthProvider({
              fixture: { provider: 'clerk', subject, expiresAt: new Date(expiresAt) },
            }),
            { credential: 'fixture', businessId: first.businessId },
            at(second),
          );
        };
        const push = createFakePushProvider();
        const attempt = async (second: number, firstStep = false) => {
          const observer = await loadSession(fallback.observerLogin, second);
          if (!observer || observer.partyId !== first.parties.owner)
            throw new Error('Fictional observer is not authenticated');
          const access = {
            db: pg.db,
            business: observer,
            readerId: observer.partyId,
            reportId,
            at: at(second),
          };
          const prepared = await prepareBackup(
            access,
            firstStep
              ? {
                  key: fallback.backupKey,
                  destination: fallback.destination,
                  backupPartyId: first.parties.admin,
                  recheckAt: at(clock.recheck),
                }
              : undefined,
          );
          const sent = await dispatchPreparedBackup(access, async (request) => {
            if (request.destination !== fallback.destination)
              throw new Error('No inert route for this destination');
            const message = {
              userKey: 'b'.repeat(30),
              title: 'Fictional backup duty',
              body: 'Review the open duty.',
              urgent: true,
            };
            trace({ checkpoint: 'fictional_backup_transport', event: 'submitted', request, at: at(second) });
            const receipt = await push.sendPush(message);
            trace({
              checkpoint: 'fictional_backup_transport',
              event: 'applied',
              request,
              receipt,
              application: push.sent.at(-1),
              at: at(second),
            });
            return receipt;
          });
          return { prepared, sent };
        };
        expect(await attempt(clock.recoveryDue - 1, true)).toEqual({ prepared: null, sent: null });
        const firstAttempt = await attempt(clock.recoveryDue, true);
        expect(firstAttempt).toMatchObject({
          prepared: fallback.backupKey,
          sent: { key: fallback.backupKey },
        });
        expect(await attempt(clock.recoveryDue, true)).toEqual({ prepared: null, sent: null });
        const noticeOnly = await read(operator, clock.recoveryDue, fallback.backupLogin);
        trace({ checkpoint: 'transport_application_is_not_custody', firstAttempt, noticeOnly });
        expect(noticeOnly).toMatchObject({
          ...unacknowledged,
          recoveryAck: null,
          recoveryNextAt: at(clock.recheck).toISOString(),
        });
        await operator.close();
        const fresh = spawn();
        const ackAt = clock.recoveryDue + 10;
        const ack = (subject: string, expectedRevision = fallback.sourceRevision) =>
          fresh.request({
            ...args(ackAt),
            kind: 'ackRecovery',
            session: session(subject),
            reportId,
            expectedRevision,
            claimId: firstAttempt.sent!.claimId,
          });
        const wrongRevision = await ack(fallback.backupLogin, fallback.sourceRevision + 1);
        const wrongReceiver = await ack(fallback.observerLogin);
        expect(wrongRevision).toBe('stale');
        expect(wrongReceiver).toBe('forbidden');
        if (arm === 'accepts') {
          const accepted = await ack(fallback.backupLogin);
          const replayed = await ack(fallback.backupLogin);
          expect(accepted).toBe('accepted');
          expect(replayed).toBe('already_accepted');
          expect(await attempt(clock.recheck)).toEqual({ prepared: null, sent: null });
          trace({ checkpoint: 'separate_authenticated_ownership', accepted, replayed });
        } else {
          expect(await attempt(clock.recheck - 1)).toEqual({ prepared: null, sent: null });
          expect(await attempt(clock.recheck)).toMatchObject({
            prepared: `${fallback.backupKey}:2`,
            sent: { key: `${fallback.backupKey}:2` },
          });
          expect(await attempt(clock.recheck)).toEqual({ prepared: null, sent: null });
          expect(await attempt(clock.review)).toEqual({ prepared: null, sent: null });
        }
        const current = await read(fresh, clock.review);
        expect(current).toMatchObject(
          arm === 'accepts'
            ? {
                visitId: null,
                status: 'acknowledged',
                currentHolder: first.parties.admin,
                recoveryAck: {
                  qualificationId,
                  holderId: first.parties.admin,
                  claimId: firstAttempt.sent!.claimId,
                },
                disposition: null,
                nextAction: 'verify_outcome',
                originalDueAt: at(clock.originalDue).toISOString(),
              }
            : {
                ...unacknowledged,
                recoveryAction: 'duty_review',
                recoveryNextAt: at(clock.review).toISOString(),
                originalDueAt: at(clock.originalDue).toISOString(),
              },
        );

        const falseCloseAt = clock.originalDue + 1;
        const beforeFalseClose = await sourceRows();
        // The repair is real, but its ID cannot stand in for the absent visit or qualified evidence.
        const standingClose = await fresh.request({
          ...args(falseCloseAt),
          kind: 'receiveStandingClose',
          session: session(fallback.backupLogin),
          close: {
            businessId: first.businessId,
            reportId,
            qualificationId,
            visitId: repairId,
            sourceRevision: fallback.sourceRevision,
            occurredAt: at(falseCloseAt).toISOString(),
          },
        });
        const field = await loadSession(fieldLogin, falseCloseAt);
        if (!field || !can(field, 'jobs.report_progress'))
          throw new Error('Fixture field actor lacks ordinary progress permission');
        const fieldRefusal = await withBusiness(pg.db, field, (ctx) =>
          makeNightVisitSafe(ctx, { visitJobId: repairId, partyId: field.partyId }, at(falseCloseAt)),
        ).then(
          () => null,
          (error: unknown) => (error as { refusal?: string }).refusal,
        );
        expect(standingClose).toBe('unverified_source');
        expect(fieldRefusal).toBe('not_found');
        const final = await read(fresh, falseCloseAt);
        const finalRows = await sourceRows();
        const native = await scope(async (ctx) => ({
          repairs: await ctx.tx
            .select({ stage: jobs.stage, closedAt: jobs.closedAt })
            .from(jobs)
            .where(eq(jobs.id, repairId)),
          visits: await ctx.tx.select().from(nightVisits).where(eq(nightVisits.jobId, repairId)),
          checkouts: await ctx.tx.select().from(checkouts).where(eq(checkouts.jobId, repairId)),
          fieldOutcomes: await ctx.tx
            .select()
            .from(events)
            .where(and(eq(events.jobId, repairId), eq(events.type, 'night_visit.made_safe'))),
        }));
        trace({
          checkpoint: 'native_false_close_refusals',
          current,
          final,
          finalRows,
          native,
          standingClose,
          fieldRefusal,
          wrongRevision,
          wrongReceiver,
          fieldId: field.partyId,
          charges: provider.cardCharges(),
          backupApplications: push.sent,
        });
        expect(finalRows).toEqual(beforeFalseClose);
        expect(final).toMatchObject({
          visitId: null,
          currentHolder: current.currentHolder,
          status: current.status,
          disposition: null,
          originalDueAt: current.originalDueAt,
          recoveryNextAt: current.recoveryNextAt,
        });
        expect(native).toEqual({
          repairs: [{ stage: 'enquiry', closedAt: null }],
          visits: [],
          checkouts: [],
          fieldOutcomes: [],
        });
        expect(finalRows.filter(({ type }) => type === 'turn.urgent_recovery_acknowledged')).toHaveLength(
          arm === 'accepts' ? 1 : 0,
        );
        expect(provider.cardCharges()).toEqual(originalCharges);
        expect(push.sent).toHaveLength(arm === 'accepts' ? 1 : 2);
      } finally {
        try {
          await Promise.all(probes.map((probe) => probe.close()));
        } finally {
          await pg.close();
        }
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
  120_000,
);
