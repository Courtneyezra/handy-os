import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeModelClient } from '@handy-os/agents/testing';
import { receiveMessage } from '@handy-os/comms';
import { partyActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { realPostgres, seedTestBusinesses } from '@handy-os/db/testing';
import {
  addHome,
  addLandlord,
  assignRole,
  endTenancy,
  linkLogin,
  liveTenanciesOf,
  revokeRole,
} from '@handy-os/identity';
import { joinedPlan } from '@handy-os/money/testing';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { qualifyIncumbentNightReport, type readIncumbentObligations } from './r15-incumbent';
import { startProbe } from './r15-incumbent-custody-probe';
import fixture from './r15-no-visit-rules-supplement.json';

type View = Awaited<ReturnType<typeof readIncumbentObligations>>;
const { clock, report, messages, logins } = fixture;
const at = (second: number) => new Date(Date.parse(fixture.startsAt) + second * 1000);
const iso = (second: number) => at(second).toISOString();
const { events, turns, jobs, nightVisits } = schema;
const URGENT_TYPES = [
  'turn.urgent_report_qualified',
  'turn.urgent_custody_accepted',
  'turn.urgent_verification_checked',
  'turn.urgent_verification_taken_over',
];

// The case router's reading is scripted per message; only the danger it reports differs.
const model = (danger: boolean) =>
  new FakeModelClient({
    router: ({ system }) =>
      system.includes('urgency: none for ordinary work')
        ? {
            intent: 'new_enquiry',
            case_id: null,
            urgency: danger ? 'emergency' : 'none',
            confidence: 0.96,
            entities: { job: 'Kitchen leak', location: null, when: null },
            danger: danger ? 'water' : 'none',
          }
        : { communication: { kind: 'none', confidence: 1 } },
  });

async function exercise(arm: 'rules' | 'without-rules') {
  const scratch = mkdtempSync(join(tmpdir(), 'r15-no-visit-rules-'));
  const output = process.env.R15_EVIDENCE ?? scratch;
  const ownerJournal = join(output, `${fixture.id}-${arm}-owners.ndjson`);
  const trace = (value: object) =>
    appendFileSync(
      ownerJournal,
      `${JSON.stringify(value, (_key, field: unknown) => (typeof field === 'bigint' ? field.toString() : field))}\n`,
    );
  const probes: ReturnType<typeof startProbe>[] = [];
  const spawn = () => {
    const probe = startProbe();
    probes.push(probe);
    return probe;
  };
  try {
    writeFileSync(ownerJournal, '', { flag: 'wx' });
    const pg = await realPostgres();
    try {
      const { first } = await seedTestBusinesses(pg.db);
      const scope = <T>(run: (tx: BusinessScope) => Promise<T>) => withBusiness(pg.db, first, run);
      const by = partyActor(first.parties.owner);
      const { landlordId, propertyId } = await scope(async (ctx) => {
        const writer = { by, createdFrom: 'staff' as const };
        const { landlordId } = await addLandlord(ctx, {
          ...writer,
          name: 'Fictional Rules Landlord',
          phone: '+447700900811',
          kind: 'landlord',
        });
        const { propertyId } = await addHome(ctx, {
          ...writer,
          landlordId,
          address: '814 Fixture Lane, Nottingham, NG1 3DF',
          tenants: [
            { name: 'Fictional Rules Tenant', phone: report.reporterPhone },
            { name: 'Fictional Staff Co-tenant', phone: fixture.coTenantPhone },
          ],
        });
        return { landlordId, propertyId };
      });
      const { provider } = await joinedPlan(pg.db, first, {
        landlordId,
        propertyIds: [propertyId],
        at: at(-3_600),
      });
      const originalCharges = provider.cardCharges();
      const pinned = arm === 'rules' ? ('no-visit-v1' as const) : undefined;
      if (fixture.rules !== 'no-visit-v1') throw new Error('the fixture names other rules');
      const receive = async (
        message: { body: string; deliveryId: string; danger: boolean; from?: string },
        second: number,
      ) => {
        const result = await receiveMessage(
          pg.db,
          first,
          {
            channel: 'whatsapp',
            from: message.from === 'coTenant' ? fixture.coTenantPhone : report.reporterPhone,
            to: first.businessPhone,
            body: message.body,
            providerMessageId: message.deliveryId,
          },
          {
            now: () => at(second),
            recordQualification: qualifyIncumbentNightReport({
              client: model(message.danger),
              originalDueAt: at(second + clock.reportWindow),
              verificationRules: pinned,
            }),
          },
        );
        if (result.outcome !== 'recorded') throw new Error(`${message.deliveryId}: ${result.outcome}`);
        return result;
      };
      const recorded = await receive({ ...report, danger: true }, 0);
      const reportId = recorded.turnId;
      const tenantId = recorded.partyId;
      const coTenantId = await scope(async (ctx) => {
        const [row] = await ctx.tx
          .select({ partyId: schema.partyIdentifiers.partyId })
          .from(schema.partyIdentifiers)
          .where(eq(schema.partyIdentifiers.value, fixture.coTenantPhone));
        const partyId = row!.partyId;
        // The co-tenant is also a member of staff, so a self-review can be attempted.
        await assignRole(ctx, { partyId, role: 'admin', by });
        for (const [login, subject] of [
          [first.parties.owner, logins.observer],
          [first.parties.admin, logins.backup],
          [first.parties.contractor, logins.field],
          [partyId, logins.staffCoTenant],
        ] as const) {
          await linkLogin(ctx, { partyId: login, provider: 'clerk', subject, by }, at(0));
        }
        return partyId;
      });
      const duplicate = await receiveMessage(
        pg.db,
        first,
        {
          channel: 'whatsapp',
          from: report.reporterPhone,
          to: first.businessPhone,
          body: report.body,
          providerMessageId: report.deliveryId,
        },
        { now: () => at(0) },
      );
      const reportRows = () =>
        scope((ctx) =>
          ctx.tx
            .select()
            .from(events)
            .where(and(eq(events.subjectId, reportId), inArray(events.type, URGENT_TYPES)))
            .orderBy(asc(events.seq)),
        );
      const [qualified] = await reportRows();
      trace({ checkpoint: 'native_report_qualified', arm, recorded, duplicate, qualified, coTenantId });
      expect(duplicate.outcome).toBe('duplicate');
      expect(qualified).toMatchObject({
        type: 'turn.urgent_report_qualified',
        actor: 'system:r15_offline_intake',
        payload: {
          propertyId,
          originalDueAt: iso(clock.originalDue),
          ...(pinned ? { verificationRules: pinned } : {}),
        },
      });
      expect(Object.keys(qualified!.payload as object).includes('verificationRules')).toBe(!!pinned);
      const qualificationId = qualified!.id;

      const args = (second: number) => ({ url: pg.url, businessId: first.businessId, at: iso(second) });
      const session = (subject: string) => ({ credential: 'fixture', subject, expiresAt: iso(7_200) });
      const read = async (probe: ReturnType<typeof spawn>, second: number, subject = logins.observer) => {
        const view = await probe.request<View>({ ...args(second), kind: 'read', session: session(subject) });
        return view?.urgent.find((row) => row.reportId === reportId) ?? null;
      };
      const check = (
        probe: ReturnType<typeof spawn>,
        second: number,
        backupPartyId: string,
        subject = logins.observer,
        evidence = qualificationId,
      ) =>
        probe.request({
          ...args(second),
          kind: 'checkVerification',
          session: session(subject),
          reportId,
          check: { qualificationId: evidence, backupPartyId },
        });
      const takeOver = (probe: ReturnType<typeof spawn>, second: number, subject: string) =>
        probe.request({
          ...args(second),
          kind: 'takeOverVerification',
          session: session(subject),
          reportId,
          takeover: { qualificationId },
        });
      const review = (
        probe: ReturnType<typeof spawn>,
        second: number,
        evidence: { accountTurnId?: string; corroborationTurnId?: string; qualificationId?: string },
        subject = logins.observer,
        subjectReport = reportId,
      ) =>
        probe.request({
          ...args(second),
          kind: 'reviewNoVisit',
          session: session(subject),
          reportId: subjectReport,
          review: { qualificationId, ...evidence },
        });
      const watchStore = join(scratch, 'verification-watch.sqlite');
      const watch = (probe: ReturnType<typeof spawn>, second: number) =>
        probe.request({
          ...args(second),
          kind: 'watchOwner',
          session: session(logins.observer),
          reportId,
          store: watchStore,
          clock: 'verification',
        });

      const owner = spawn();
      const pending = {
        before: await read(owner, clock.beforeAcceptance),
        check: await check(owner, clock.beforeAcceptance, first.parties.admin),
        takeover: await takeOver(owner, clock.beforeAcceptance, logins.backup),
        review: await review(owner, clock.beforeAcceptance, { accountTurnId: reportId }),
      };
      trace({ checkpoint: 'nothing_to_verify_before_acceptance', ...pending });
      expect(pending.before).toMatchObject({
        status: 'unacknowledged',
        currentHolder: null,
        nextDueAt: iso(clock.originalDue),
        nextAction: 'accept_primary',
        ...(pinned ? { verification: null } : {}),
      });
      expect(pending).toMatchObject({
        check: 'not_verifying',
        takeover: 'not_escalated',
        review: 'not_verifying',
      });

      const accepted = await owner.request({
        ...args(clock.accept),
        kind: 'accept',
        session: session(first.operatorLogin.subject),
        duty: { reportId, qualificationId, mode: 'primary' },
      });
      const acceptedView = await read(owner, clock.accept);
      trace({ checkpoint: 'verification_starts_on_acceptance', accepted, acceptedView });
      expect(accepted).toBe('accepted');
      const held = {
        status: 'acknowledged',
        currentHolder: first.parties.operator,
        humanAck: { partyId: first.parties.operator, mode: 'primary', at: iso(clock.accept) },
        disposition: null,
        nextAction: 'verify_outcome',
        originalDueAt: iso(clock.originalDue),
      };
      if (!pinned) {
        const control = {
          view: acceptedView,
          check: await check(owner, clock.firstCheck, first.parties.admin),
          takeover: await takeOver(owner, clock.firstCheck, logins.backup),
          review: await review(owner, clock.firstCheck, { accountTurnId: reportId }),
          later: await read(owner, clock.firstCheck),
        };
        trace({ checkpoint: 'without_rules_acceptance_has_no_verification_clock', ...control });
        expect(control.view).toMatchObject({ ...held, nextDueAt: null });
        expect(control.view).not.toHaveProperty('verification');
        expect(control).toMatchObject({
          check: 'not_verifying',
          takeover: 'not_escalated',
          review: 'not_verifying',
        });
        expect(control.later).toEqual(control.view);
        expect((await reportRows()).map(({ type }) => type)).toEqual([
          'turn.urgent_report_qualified',
          'turn.urgent_custody_accepted',
        ]);
        return;
      }
      expect(acceptedView).toMatchObject({
        ...held,
        due: false,
        nextDueAt: iso(clock.firstCheck),
        verification: {
          rules: 'no-visit-v1',
          startedAt: iso(clock.accept),
          checks: [],
          nextCheck: 1,
          nextCheckAt: iso(clock.firstCheck),
          overdue: false,
        },
      });
      expect(await watch(owner, clock.accept)).toMatchObject({
        owner_read: 'read',
        last_owner_due: iso(clock.firstCheck),
      });

      const watcher = spawn();
      const firstCheck = {
        early: await check(watcher, clock.firstCheck - 1, first.parties.admin),
        fieldReader: await check(watcher, clock.firstCheck, first.parties.admin, logins.field),
        wrongSubject: await check(watcher, clock.firstCheck, first.parties.admin, logins.observer, reportId),
        fieldBackup: await check(watcher, clock.firstCheck, first.parties.contractor),
        holderAsBackup: await check(watcher, clock.firstCheck, first.parties.operator),
        escalated: await check(watcher, clock.firstCheck, first.parties.admin),
        repeated: await check(watcher, clock.firstCheck, first.parties.admin),
        view: await read(watcher, clock.firstCheck),
      };
      trace({ checkpoint: 'first_check_escalates_without_handover', ...firstCheck });
      expect(firstCheck).toMatchObject({
        early: 'not_due',
        fieldReader: 'forbidden',
        wrongSubject: 'stale',
        fieldBackup: 'incapable_backup',
        holderAsBackup: 'backup_holds_duty',
        escalated: { check: 1, nextCheckAt: iso(clock.secondCheck) },
        repeated: 'not_due',
      });
      expect(firstCheck.view).toMatchObject({
        ...held,
        nextDueAt: iso(clock.secondCheck),
        verification: {
          checks: [
            {
              check: 1,
              dueAt: iso(clock.firstCheck),
              checkedAt: iso(clock.firstCheck),
              escalatedTo: first.parties.admin,
              takenOverAt: null,
            },
          ],
          nextCheck: 2,
          nextCheckAt: iso(clock.secondCheck),
          overdue: false,
        },
      });

      const account = await receive(messages.account, messages.account.at);
      const coTenant = await receive(messages.coTenant, messages.coTenant.at);
      const quiet = await read(watcher, clock.secondCheck - 1);
      const overdue = await read(watcher, clock.lateCheck - 1);
      const overdueWatch = await watch(watcher, clock.lateCheck - 1);
      trace({
        checkpoint: 'evidence_arrives_and_escalation_stays_unanswered',
        account,
        coTenant,
        quiet,
        overdue,
        overdueWatch,
      });
      expect(account.partyId).toBe(tenantId);
      expect(coTenant.partyId).toBe(coTenantId);
      expect((await reportRows()).filter(({ type }) => type === 'turn.urgent_report_qualified')).toHaveLength(
        1,
      );
      expect(quiet).toMatchObject({ ...held, verification: { overdue: false } });
      expect(overdue).toMatchObject({
        ...held,
        nextDueAt: iso(clock.secondCheck),
        verification: { nextCheck: 2, nextCheckAt: iso(clock.secondCheck), overdue: true },
      });
      expect(overdueWatch).toMatchObject({ owner_read: 'read', last_owner_due: iso(clock.secondCheck) });

      const late = await check(watcher, clock.lateCheck, first.parties.admin);
      const takeover = {
        field: await takeOver(watcher, clock.takeover, logins.field),
        notEscalated: await takeOver(watcher, clock.takeover, logins.observer),
        holder: await takeOver(watcher, clock.takeover, first.operatorLogin.subject),
        before: await read(watcher, clock.takeover - 1),
        backup: await takeOver(watcher, clock.takeover, logins.backup),
        repeated: await takeOver(watcher, clock.takeover, logins.backup),
        after: await read(watcher, clock.takeover),
      };
      trace({ checkpoint: 'late_check_keeps_cadence_and_backup_takes_over_explicitly', late, ...takeover });
      // The third check stays ten minutes after the second's due time, not after the late check.
      expect(late).toEqual({ check: 2, nextCheckAt: iso(clock.thirdCheck) });
      expect(takeover).toMatchObject({
        field: 'forbidden',
        notEscalated: 'not_escalated',
        holder: 'already_held',
        backup: 'taken_over',
        repeated: 'already_held',
      });
      expect(takeover.before).toMatchObject({ ...held, nextDueAt: iso(clock.thirdCheck) });
      expect(takeover.after).toMatchObject({
        ...held,
        currentHolder: first.parties.admin,
        lastConfirmedAt: iso(clock.takeover),
        nextDueAt: iso(clock.thirdCheck),
        verification: {
          checks: [
            { check: 1, escalatedTo: first.parties.admin, takenOverAt: null },
            {
              check: 2,
              dueAt: iso(clock.secondCheck),
              checkedAt: iso(clock.lateCheck),
              escalatedTo: first.parties.admin,
              takenOverAt: iso(clock.takeover),
            },
          ],
          nextCheckAt: iso(clock.thirdCheck),
        },
      });

      const atDeadline = await read(watcher, clock.originalDue);
      const deadlineWatch = await watch(watcher, clock.originalDue);
      trace({ checkpoint: 'original_deadline_stays_separate', atDeadline, deadlineWatch });
      expect(atDeadline).toMatchObject({
        status: 'acknowledged',
        currentHolder: first.parties.admin,
        due: true,
        originalDueAt: iso(clock.originalDue),
        nextDueAt: iso(clock.thirdCheck),
        disposition: null,
      });
      expect(deadlineWatch).toMatchObject({ owner_read: 'read', last_owner_due: iso(clock.thirdCheck) });
      const priorPids = [await owner.pid, await watcher.pid];
      await owner.close();
      await watcher.close();

      await pg.whileStopped(async () => {
        const observer = spawn();
        const ownerError = await watch(observer, clock.outage).catch((error: unknown) => String(error));
        await observer.close();
        const standalone = spawn();
        const offline = await standalone.request({
          ...args(clock.outage),
          kind: 'watchState',
          reportId,
          store: watchStore,
        });
        await standalone.close();
        trace({
          checkpoint: 'watcher_keeps_last_check_due_while_owner_store_is_stopped',
          ownerError,
          offline,
        });
        expect(ownerError).toMatch(/ECONNREFUSED/);
        expect(offline).toMatchObject({ owner_read: 'read_failed', last_owner_due: iso(clock.thirdCheck) });
      });
      const reopened = spawn();
      const reopenedPid = await reopened.pid;
      const reopenedDuty = await read(reopened, clock.restart);
      trace({
        checkpoint: 'same_duty_and_clock_after_owner_store_restart',
        priorPids,
        reopenedPid,
        reopenedDuty,
      });
      expect(priorPids).not.toContain(reopenedPid);
      expect(reopenedDuty).toEqual(atDeadline);

      const reviews = {
        field: await review(reopened, clock.review, { accountTurnId: account.turnId }, logins.field),
        wrongQualification: await review(reopened, clock.review, {
          accountTurnId: account.turnId,
          qualificationId: account.turnId,
        }),
        wrongReport: await review(
          reopened,
          clock.review,
          { accountTurnId: account.turnId },
          logins.observer,
          account.turnId,
        ),
        missingAccount: await review(reopened, clock.review, {}),
        selfReview: await review(
          reopened,
          clock.review,
          { accountTurnId: coTenant.turnId },
          logins.staffCoTenant,
        ),
        otherConversation: await review(reopened, clock.review, { accountTurnId: coTenant.turnId }),
        beforeAcceptance: await review(reopened, clock.review, { accountTurnId: reportId }),
        missingCorroboration: await review(reopened, clock.review, { accountTurnId: account.turnId }),
        attestorCorroborates: await review(reopened, clock.review, {
          accountTurnId: account.turnId,
          corroborationTurnId: reportId,
        }),
        coTenantCorroborates: await review(reopened, clock.review, {
          accountTurnId: account.turnId,
          corroborationTurnId: coTenant.turnId,
        }),
        separateStaffReviewer: await review(
          reopened,
          clock.review,
          { accountTurnId: account.turnId, corroborationTurnId: coTenant.turnId },
          logins.staffCoTenant,
        ),
      };
      trace({ checkpoint: 'review_stops_without_independent_bound_corroboration', reviews });
      expect(reviews).toEqual({
        field: 'forbidden',
        wrongQualification: 'stale',
        wrongReport: 'not_found',
        missingAccount: 'missing_account',
        selfReview: 'self_review',
        otherConversation: 'unbound_account',
        beforeAcceptance: 'not_current',
        missingCorroboration: 'missing_corroboration',
        attestorCorroborates: 'not_independent',
        coTenantCorroborates: 'unbound_corroboration',
        separateStaffReviewer: 'unbound_corroboration',
      });

      const drip = await receive(messages.drip, messages.drip.at);
      const superseded = await review(reopened, messages.drip.at, {
        accountTurnId: account.turnId,
        corroborationTurnId: coTenant.turnId,
      });
      const newest = await review(reopened, messages.drip.at, {
        accountTurnId: drip.turnId,
        corroborationTurnId: coTenant.turnId,
      });
      const coTenantReport = await receive(messages.coTenantReport, messages.coTenantReport.at);
      const contradicting = await scope((ctx) =>
        ctx.tx
          .select()
          .from(events)
          .where(
            and(eq(events.subjectId, coTenantReport.turnId), eq(events.type, 'turn.urgent_report_qualified')),
          ),
      );
      const contradicted = await review(reopened, messages.coTenantReport.at, {
        accountTurnId: drip.turnId,
        corroborationTurnId: coTenant.turnId,
      });
      trace({
        checkpoint: 'later_first_hand_message_and_new_report_keep_duty_open',
        drip,
        superseded,
        newest,
        coTenantReport,
        contradicting,
        contradicted,
      });
      expect(superseded).toBe('newer_account');
      // The owner cannot read the words: a newer message passes the binding, and only review judges it.
      expect(newest).toBe('unbound_corroboration');
      expect(contradicting).toMatchObject([{ payload: { propertyId, verificationRules: 'no-visit-v1' } }]);
      expect(contradicted).toBe('contradicted');

      const third = {
        holderAsBackup: await check(reopened, clock.thirdCheck, first.parties.admin),
        escalated: await check(reopened, clock.thirdCheck, first.parties.operator),
        view: await read(reopened, clock.thirdCheck),
      };
      trace({ checkpoint: 'third_check_escalates_from_the_new_holder', ...third });
      expect(third).toMatchObject({
        holderAsBackup: 'backup_holds_duty',
        escalated: { check: 3, nextCheckAt: iso(clock.thirdCheck + 600) },
        view: {
          currentHolder: first.parties.admin,
          disposition: null,
          nextDueAt: iso(clock.thirdCheck + 600),
          verification: { nextCheck: 4 },
        },
      });

      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(at(clock.revoke));
      try {
        expect(
          await scope((ctx) => revokeRole(ctx, { partyId: first.parties.admin, role: 'admin', by })),
        ).toEqual({ revoked: true });
      } finally {
        vi.useRealTimers();
      }
      const revoked = {
        read: await read(reopened, clock.revoke, logins.backup),
        check: await check(reopened, clock.revoke, first.parties.operator, logins.backup),
        takeover: await takeOver(reopened, clock.revoke, logins.backup),
        review: await review(reopened, clock.revoke, { accountTurnId: drip.turnId }, logins.backup),
        stillHeld: await read(reopened, clock.revoke),
        reassigned: await takeOver(reopened, clock.secondTakeover, first.operatorLogin.subject),
        final: await read(reopened, clock.secondTakeover),
      };
      const finalRows = await reportRows();
      const outbound = await scope(async (ctx) => {
        const threads = await ctx.tx
          .select({ conversationId: turns.conversationId })
          .from(turns)
          .where(inArray(turns.id, [reportId, coTenantReport.turnId]));
        return ctx.tx
          .select({ id: turns.id })
          .from(turns)
          .where(
            and(
              inArray(
                turns.conversationId,
                threads.map(({ conversationId }) => conversationId),
              ),
              eq(turns.direction, 'outbound'),
            ),
          );
      });
      const native = await scope(async (ctx) => ({
        repairs: await ctx.tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.propertyId, propertyId)),
        visits: await ctx.tx.select().from(nightVisits).where(eq(nightVisits.propertyId, propertyId)),
        outcomes: await ctx.tx
          .select()
          .from(events)
          .where(inArray(events.type, ['night_visit.made_safe', 'turn.urgent_visit_linked'])),
      }));
      trace({
        checkpoint: 'revoked_holder_keeps_record_until_capable_backup_accepts',
        revoked,
        finalRows,
        outbound,
        native,
      });
      expect(revoked).toMatchObject({
        read: null,
        check: 'forbidden',
        takeover: 'forbidden',
        review: 'forbidden',
        stillHeld: { currentHolder: first.parties.admin, disposition: null },
        reassigned: 'taken_over',
        final: {
          status: 'acknowledged',
          currentHolder: first.parties.operator,
          humanAck: { partyId: first.parties.operator },
          disposition: null,
          due: true,
          originalDueAt: iso(clock.originalDue),
          nextDueAt: iso(clock.thirdCheck + 600),
        },
      });
      expect(finalRows.map(({ type, actor }) => [type, actor])).toEqual([
        ['turn.urgent_report_qualified', 'system:r15_offline_intake'],
        ['turn.urgent_custody_accepted', `party:${first.parties.operator}`],
        ['turn.urgent_verification_checked', 'system:r15_offline_verifier'],
        ['turn.urgent_verification_checked', 'system:r15_offline_verifier'],
        ['turn.urgent_verification_taken_over', `party:${first.parties.admin}`],
        ['turn.urgent_verification_checked', 'system:r15_offline_verifier'],
        ['turn.urgent_verification_taken_over', `party:${first.parties.operator}`],
      ]);
      expect(outbound).toEqual([]);
      expect(native).toEqual({ repairs: [], visits: [], outcomes: [] });
      expect(provider.cardCharges()).toEqual(originalCharges);

      const movedOut = clock.secondTakeover + 1;
      const ended = await scope(async (ctx) => {
        const [home] = await liveTenanciesOf(ctx, tenantId);
        return endTenancy(ctx, { tenancyId: home!.tenancyId, by, at: at(movedOut) });
      });
      const outsideAuthority = await review(reopened, movedOut, {
        accountTurnId: drip.turnId,
        corroborationTurnId: coTenant.turnId,
      });
      const afterMoveOut = await read(reopened, movedOut);
      trace({
        checkpoint: 'attestor_outside_authority_after_tenancy_ends',
        ended,
        outsideAuthority,
        afterMoveOut,
      });
      expect(ended).toEqual({ ended: true });
      expect(outsideAuthority).toBe('unbound_account');
      expect(afterMoveOut).toEqual(revoked.final);
      expect(await reportRows()).toEqual(finalRows);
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
}

it(
  'no-visit rules supplement: ten-minute checks, escalation, explicit takeover and review stop at the incumbent owner',
  () => exercise('rules'),
  180_000,
);

it(
  'no-visit rules supplement control: the same duty without the chosen rules has no verification clock',
  () => exercise('without-rules'),
  120_000,
);
