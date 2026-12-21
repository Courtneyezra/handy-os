import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeModelClient } from '@handy-os/agents/testing';
import { receiveMessage } from '@handy-os/comms';
import { partyActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { realPostgres, seedTestBusinesses } from '@handy-os/db/testing';
import { openCaseFileOf, placeAtHome } from '@handy-os/desk';
import { addHome, addLandlord, handRepairToLandlord, linkLogin, loadPrincipal } from '@handy-os/identity';
import { acceptContractorAgreement, setContractorTaxProfile, setMoneySetting } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import { nightMakeSafePlan, openNightMakeSafe, runNightTick, vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { setQuotingSetting } from '@handy-os/quoting';
import { setOnCallNight } from '@handy-os/scheduling';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, expect, it } from 'vitest';
import { PRODUCTION_DESK_FLAGS, workDeskQueue } from './desk-worker';
import { STANDING_PRIMARY_JOB } from './queue';
import { startProbe } from './r15-incumbent-custody-probe';
import type { readIncumbentObligations } from './r15-incumbent';
import type { recordStandingSource, StandingClose, StandingSource } from './r15-incumbent-standing-source';
import { captureIncumbentMessages, type WireEntry } from './r15-incumbent-wire';

const digest = 'a52157a90c0512bfddc0e83c409b784eeca0862f37b4725f7fbe70560c311200';
const manifest = process.env.R15_MANIFEST;
const output = process.env.R15_EVIDENCE;
const run = process.env.R15_RUN ?? 'standing-source';
const primaryControl = process.env.R15_STANDING_PRIMARY;
if (primaryControl !== undefined && primaryControl !== 'refuse' && primaryControl !== 'deliver')
  throw new Error('R15_STANDING_PRIMARY must be refuse or deliver');
const { events, nightVisits } = schema;
const phone = '+447700900812';
const ownerLogin = 'r15-standing-intake';
const backupLogin = 'r15-standing-backup';
const tenantLogin = 'r15-standing-tenant';
const ids = [
  'F38-urgent-emitter-lost',
  'F38-urgent-worker-and-primary-loss',
  'F38-urgent-no-acknowledgement',
  'F38-urgent-observer-read-blocked',
] as const;

type SourceFact = {
  business: string;
  subject: string;
  source: string;
  evidence: string;
  sequence: number;
  occurred_at_s: number;
  next_due_s: number;
  action_key: string;
  trigger: string;
};
type Step = { id: string; at_s: number; command: string; actor: string; input: Record<string, unknown> };
type Fixture = {
  id: string;
  starts_at: string;
  initial: {
    fault_source?: SourceFact;
    journey: {
      original_due_s: number;
      report_evidence: string;
      visit: string;
      incident: string;
      business: string;
    };
    backup_recheck_at_s: number;
    backup: string;
  };
  steps: Step[];
};
type View = Awaited<ReturnType<typeof readIncumbentObligations>>;
type SourceResult = Awaited<ReturnType<typeof recordStandingSource>>;
type ObserveResult = { newlyPrepared: string | null; claim: { key: string; claimId: string } | null };
type Wire = {
  at: string;
  event: 'submitted' | 'applied' | 'refused';
  lane: 'primary' | 'backup';
  request: { key: string; destination: string };
  receipt?: { id: string };
  applications?: number;
};
type Observed = {
  steps: { id: string; at_s: number; facts: Record<string, unknown>; evidence_ref: string }[];
  provider_journal: object[];
  provider_capture_complete: false;
  domain_writes_evidence_ref: string;
};
const observations: Record<string, Observed> = {};

it.runIf(Boolean(manifest && output)).each(primaryControl ? [ids[1]] : ids)(
  'frozen standing source: %s',
  async (id) => {
    // HAO-1532: bind frozen F38 prequalification through real source and custody owners; a close is not safety evidence.
    const bytes = readFileSync(manifest!);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(digest);
    const { cases } = JSON.parse(bytes.toString()) as { cases: Fixture[] };
    const fixture = cases.find((row) => row.id === id)!;
    const { fault_source: source, journey } = fixture.initial;
    const message = cases.find((row) => row.id === 'U02-no-visit')?.steps[0]?.input.body;
    if (!source || typeof message !== 'string')
      throw new Error('Missing frozen source or supplemental preload text');
    expect(source).toMatchObject({
      business: journey.business,
      subject: journey.incident,
      trigger: 'qualifying_report',
    });
    const at = (second: number) => new Date(Date.parse(fixture.starts_at) + second * 1000);
    const seconds = (value: string | undefined | null) =>
      value ? (Date.parse(value) - at(0).getTime()) / 1000 : null;
    const evidence = join(output!, `${run}-${id}.json`);
    const journal = join(output!, `${run}-${id}-wire.ndjson`);
    writeFileSync(journal, '', { flag: 'wx' });
    const comparison: Observed = {
      steps: [],
      provider_journal: [],
      provider_capture_complete: false,
      domain_writes_evidence_ref: evidence,
    };
    observations[id] = comparison;
    const trace: object[] = [];
    const observed = (step: Step, facts: Record<string, unknown>, raw: unknown) => {
      trace.push({ ...step, facts, raw });
      comparison.steps.push({ id: step.id, at_s: step.at_s, facts, evidence_ref: `${evidence}#${step.id}` });
    };
    const children: ReturnType<typeof startProbe>[] = [];
    const spawn = () => {
      const child = startProbe();
      children.push(child);
      return child;
    };
    const scratch = mkdtempSync(join(process.env.R15_SCRATCH ?? tmpdir(), 'r15-standing-'));
    const pg = await realPostgres();
    try {
      const { first, second } = await seedTestBusinesses(pg.db);
      const scope = <T>(fn: (ctx: BusinessScope) => Promise<T>) => withBusiness(pg.db, first, fn);
      const by = partyActor(first.parties.owner);
      const openedAt = -7500;
      const { landlordId, landlordPartyId, propertyId } = await scope(async (ctx) => {
        const writer = { createdFrom: 'staff' as const, by };
        const landlord = await addLandlord(ctx, {
          ...writer,
          name: 'Owner Fixture',
          phone: '+447700900811',
          kind: 'landlord',
        });
        const home = await addHome(ctx, {
          ...writer,
          landlordId: landlord.landlordId,
          address: '812 Fixture Lane, Nottingham, NG1 3DF',
          tenants: [{ name: 'Mira Fixture', phone }],
        });
        await linkLogin(
          ctx,
          { partyId: first.parties.owner, provider: 'clerk', subject: ownerLogin, by },
          at(openedAt),
        );
        await linkLogin(
          ctx,
          { partyId: first.parties.admin, provider: 'clerk', subject: backupLogin, by },
          at(openedAt),
        );
        await setMoneySetting(ctx, 'cis.employer_reference', '000/XX00000', by);
        await setQuotingSetting(
          ctx,
          'quoting.emergency_rate',
          { version: 2, hourlyPence: 9000, minimumChargePence: 9000 },
          by,
        );
        return {
          landlordId: landlord.landlordId,
          landlordPartyId: landlord.partyId,
          propertyId: home.propertyId,
        };
      });
      const { provider } = await joinedPlan(pg.db, first, {
        landlordId,
        propertyIds: [propertyId],
        at: at(openedAt - 3600),
      });
      const field: string[] = [];
      for (let i = 0; i < 2; i++) {
        const partyId = await addTestHandyman(pg.db, first, {
          skills: ['plumbing_minor'],
          now: at(openedAt - 120),
        });
        await scope(async (ctx) => {
          await vetHandyman(
            ctx,
            { partyId, approved: true, insuredUntil: '2028-01-01', by },
            at(openedAt - 120),
          );
          await setContractorTaxProfile(ctx, {
            partyId,
            legalName: 'Fixture Handyman',
            address: { line1: '2 Test Street', town: 'Nottingham', postcode: 'NG1 1AA' },
            utr: '0000000002',
            cisStatus: 'registered_net',
            cisVerificationReference: 'V0000000002',
            cisVerifiedAt: at(openedAt - 120),
            by,
          });
          await acceptContractorAgreement(ctx, {
            partyId,
            acceptedAt: at(openedAt - 120),
            by: partyActor(partyId),
          });
          await setOnCallNight(ctx, { partyId, night: '2027-04-15', by }, at(openedAt - 120 + i));
        });
        field.push(partyId);
      }

      const report = await receiveMessage(
        pg.db,
        first,
        {
          channel: 'whatsapp',
          from: phone,
          to: first.businessPhone,
          body: message,
          providerMessageId: journey.report_evidence,
        },
        { now: () => at(openedAt) },
      );
      if (report.outcome !== 'recorded') throw new Error(`report preload: ${report.outcome}`);
      await scope((ctx) =>
        linkLogin(
          ctx,
          { partyId: report.partyId, provider: 'clerk', subject: tenantLogin, by },
          at(openedAt),
        ),
      );
      const scripted = new FakeModelClient({
        router: ({ system }) =>
          system.includes('urgency: none for ordinary work')
            ? {
                intent: 'new_enquiry',
                case_id: null,
                urgency: 'none',
                confidence: 0.96,
                entities: { job: 'Stop tap', location: null, when: null },
                danger: 'water',
              }
            : { communication: { kind: 'none', confidence: 1 } },
      });
      const preloadWire: WireEntry[] = [];
      const preload = await workDeskQueue(pg.db, first, {
        ...PRODUCTION_DESK_FLAGS,
        providers: captureIncumbentMessages(`${run}-preload-`, (entry) => preloadWire.push(entry)),
        desk: { client: scripted },
        quietMs: 0,
        now: () => at(openedAt),
      });
      const repairId = (await scope((ctx) => openCaseFileOf(ctx, report.partyId)))?.jobId;
      if (!repairId) throw new Error('Desk did not open the standing repair');
      await scope(async (ctx) => {
        await placeAtHome(ctx, { jobId: repairId, partyId: report.partyId, propertyId, by });
        await handRepairToLandlord(ctx, { jobId: repairId, by, at: at(openedAt) });
      });
      expect(
        await openNightMakeSafe({ db: pg.db, context: first, provider }, { jobId: repairId }, at(openedAt)),
      ).toBe('opened');
      const getVisit = () =>
        scope(
          async (ctx) =>
            (
              await ctx.tx
                .select()
                .from(nightVisits)
                .where(and(eq(nightVisits.businessId, first.businessId), eq(nightVisits.jobId, repairId)))
            )[0]!,
        );
      const firstOffer = await getVisit();
      expect(firstOffer.chain).toEqual(field);
      // The frozen visit has no opening history. Preload a real eligible night visit, then advance its delayed offer before the frozen start.
      expect(
        await scope((ctx) => runNightTick(ctx, { visitId: firstOffer.id, offeredTo: field[0]! }, at(-1))),
      ).toBe('passed');
      const visit = await getVisit();
      expect(visit).toMatchObject({ status: 'offered', offeredTo: field[1], checkoutId: null });
      const readEvents = (subjectId: string) =>
        scope((ctx) =>
          ctx.tx
            .select({
              id: events.id,
              type: events.type,
              occurredAt: events.occurredAt,
              actor: events.actor,
              payload: events.payload,
            })
            .from(events)
            .where(and(eq(events.businessId, first.businessId), eq(events.subjectId, subjectId)))
            .orderBy(asc(events.seq)),
        );
      const history = await readEvents(visit.id);
      const reportEvent = (await readEvents(report.turnId)).find(({ type }) => type === 'turn.recorded')!;
      expect(history.map(({ type }) => type)).toEqual([
        'night_visit.opened',
        'night_visit.offered',
        'night_visit.passed',
        'night_visit.offered',
      ]);
      expect(
        await scope((ctx) => nightMakeSafePlan(ctx, { customerPartyId: landlordPartyId, propertyId }, at(0))),
      ).toBeNull();
      trace.push({
        checkpoint: 'native_preload_before_frozen_steps',
        openedAt,
        tickAt: -1,
        preload,
        preloadWire,
        history,
        visit,
        reportEvent,
        nativeDayGate: 'not_night',
        supplementalBodyFrom: 'U02-no-visit',
      });
      const chargesBefore = provider.cardCharges();
      const readLocalPrincipals = () =>
        scope(async (ctx) => ({
          source: await loadPrincipal(ctx, first.parties.owner),
          observer: await loadPrincipal(ctx, first.parties.operator),
          backup: await loadPrincipal(ctx, first.parties.admin),
          reporter: await loadPrincipal(ctx, report.partyId),
        }));
      const initialPrincipals = await readLocalPrincipals();
      const args = (second: number) => ({
        url: pg.url,
        businessId: first.businessId,
        at: at(second).toISOString(),
      });
      const session = (subject: string) => ({
        credential: 'fixture',
        subject,
        expiresAt: at(7200).toISOString(),
      });
      const reader = spawn();
      const writer = spawn();
      const observer = spawn();
      const view = (when: number, probe = reader, subject = first.operatorLogin.subject) =>
        probe.request<View>({ ...args(when), kind: 'read', session: session(subject) });
      const command: StandingSource = {
        businessId: first.businessId,
        reportId: report.turnId,
        visitId: visit.id,
        reportEventId: reportEvent.id,
        visitRevisionEventId: history.at(-1)!.id,
        sourceRevision: source.sequence,
        occurredAt: at(source.occurred_at_s).toISOString(),
        originalDueAt: at(journey.original_due_s).toISOString(),
        recoveryDueAt: at(source.next_due_s).toISOString(),
        recoveryKey: source.action_key,
      };
      trace.push({
        checkpoint: 'frozen_aliases',
        business: source.business,
        subject: source.subject,
        source: source.source,
        evidence: source.evidence,
        visit: journey.visit,
        resolved: command,
        sourceActor: by,
        initialPrincipals,
        evidenceBinding: 'Native report event and revision 4 visit event, not an external owner-1 message',
      });
      const issue = (when: number, input = command, subject = ownerLogin) =>
        writer.request<SourceResult>({
          ...args(when),
          kind: 'recordStandingSource',
          session: session(subject),
          source: input,
        });
      // Negative controls are separate from the public steps and execute before any custody event is written.
      if (id === ids[0]) {
        const controls = {
          unrelatedLogin: await issue(0, command, 'unlinked-source'),
          tenant: await issue(0, command, tenantLogin),
          otherBusiness: await issue(0, { ...command, businessId: second.businessId }),
          wrongVisit: await issue(0, { ...command, visitId: randomUUID() }),
          otherReportEvidence: await issue(0, { ...command, reportEventId: history[0]!.id }),
          staleRevision: await issue(0, {
            ...command,
            sourceRevision: source.sequence - 1,
            visitRevisionEventId: history.at(-2)!.id,
          }),
          wrongRevisionEvent: await issue(0, { ...command, visitRevisionEventId: history[0]!.id }),
          reversedDeadlines: await issue(0, {
            ...command,
            recoveryDueAt: at(journey.original_due_s + 1).toISOString(),
          }),
          wrongSequenceWithCurrentEvidence: await issue(0, {
            ...command,
            sourceRevision: source.sequence + 1,
          }),
        };
        expect(controls).toEqual({
          unrelatedLogin: 'forbidden',
          tenant: 'forbidden',
          otherBusiness: 'forbidden',
          wrongVisit: 'unbound_visit',
          otherReportEvidence: 'unbound_report',
          staleRevision: 'stale_visit_revision',
          wrongRevisionEvent: 'stale_visit_revision',
          reversedDeadlines: 'invalid_source',
          wrongSequenceWithCurrentEvidence: 'stale_visit_revision',
        });
        expect((await view(0))?.urgent).toEqual([]);
        trace.push({ checkpoint: 'source_negative_controls', controls });
      }
      let qualificationId: string | undefined;
      let claimId: string | undefined;
      const normal = spawn();
      const primary = spawn();
      let normalStopped = false;
      const backupPartyId = first.parties.admin;
      const readQueue = () =>
        pg.admin<{
          id: string;
          status: string;
          attempts: number;
          payload: unknown;
          runAt: Date;
          lastError: string | null;
        }>(
          `select id, status, attempts, payload, run_at as "runAt", last_error as "lastError"
       from queue.jobs where business_id = $1 and type = $2`,
          [first.businessId, STANDING_PRIMARY_JOB],
        );
      const wake = (sec: number, probe: typeof normal, hold?: true, subject = ownerLogin) =>
        probe.request({
          ...args(sec),
          kind: 'emitWake',
          session: session(subject),
          hold,
          source: {
            businessId: command.businessId,
            reportId: command.reportId,
            visitId: command.visitId,
            qualificationId: qualificationId!,
          },
        });
      const primaryPass = (sec: number, suppress: boolean) =>
        primary.request({ ...args(sec), kind: 'primaryPass', journal, suppress });
      const wireRows = () =>
        readFileSync(journal, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Wire);
      const watchStore = join(scratch, 'watch.sqlite');
      const watch = (sec: number) =>
        observer.request({
          ...args(sec),
          kind: 'watchOwner',
          session: session(first.operatorLogin.subject),
          reportId: report.turnId,
          store: watchStore,
        });
      const factsOf = (state: View) => {
        const duty = state?.urgent.find((row) => row.reportId === report.turnId);
        return {
          '/duty/current_owner': duty?.accountableRole,
          '/duty/original_due_s': seconds(duty?.recovery?.dueAt),
          '/duty/closing_evidence': duty?.disposition?.evidenceId ?? null,
          '/duty/durable_count': state?.urgent.length,
          '/duty/human_ack': duty?.humanAck ?? null,
          '/duty/status': duty?.status,
          '/duty/next_due_s': seconds(duty?.recoveryNextAt),
          '/duty/visible': Boolean(duty),
          '/duty/observer_handoff_ack':
            duty?.recoveryAck?.holderId === backupPartyId ? fixture.initial.backup : null,
          '/duty/recovery_holder': duty?.currentHolder === backupPartyId ? fixture.initial.backup : null,
        };
      };
      const readCurrent = async (step: Step, raw: object = {}, extra: object = {}) => {
        const state = await view(
          step.at_s,
          reader,
          step.actor === 'duty-backup' ? backupLogin : first.operatorLogin.subject,
        );
        observed(step, { ...factsOf(state), ...extra }, { ...raw, state });
        expect(state?.urgent).toHaveLength(1);
        expect(state?.urgent[0]).toMatchObject({
          visitId: visit.id,
          originalDueAt: command.originalDueAt,
          disposition: null,
        });
      };
      for (const step of fixture.steps) {
        const sec = step.at_s;
        if (step.command === 'arm_failure') {
          const idle = await normal.request({
            ...args(sec),
            kind: 'work',
            keepRunning: true,
            drain: true,
            captureWire: true,
          });
          expect(idle).toEqual({ pass: { turns: [] }, outbound: 0, modelCalls: 0, wire: [] });
          expect(await readQueue()).toEqual([]);
          observed(step, {}, { normalPid: await normal.pid, idle, queue: [] });
        } else if (step.command === 'record_owner_fact' || step.command === 'redeliver_owner_fact') {
          expect(step.input).toEqual(source);
          const result = await issue(sec);
          if (typeof result === 'object') qualificationId = result.qualificationId;
          const rows = await readEvents(report.turnId);
          expect(rows.some((row) => row.id === qualificationId)).toBe(true);
          let cut;
          if (step.command === 'record_owner_fact') {
            expect(await wake(sec, normal, true)).toBe('held_before_emitter');
            if (id === ids[0]) {
              cut = await normal.stop();
              expect(cut).toEqual([null, 'SIGTERM']);
            }
          }
          const queue = await readQueue();
          expect(queue).toEqual([]);
          await readCurrent(step, { result, rows, queue, cut });
          expect(result).toEqual({
            outcome: step.command === 'record_owner_fact' ? 'recorded' : 'already_recorded',
            qualificationId,
          });
        } else if (step.command === 'read_due') {
          await readCurrent(step, { readerPid: await reader.pid });
          if (id === ids[3]) await watch(sec);
        } else if (step.command === 'owner_recovery_scan') {
          const scan = () =>
            observer.request({
              ...args(sec),
              kind: 'scanWake',
              session: session(ownerLogin),
              reportId: report.turnId,
              key: String(step.input.key),
            });
          expect(await readQueue()).toEqual([]);
          const result = await scan();
          const repeated = await scan();
          const rows = await readEvents(report.turnId);
          const recovered = rows.filter(({ type }) => type === 'turn.urgent_owner_recovered');
          const queue = await readQueue();
          expect(result).toBe('recovered');
          expect(repeated).toBe('already_recovered');
          expect(recovered).toHaveLength(1);
          expect(queue).toHaveLength(1);
          expect(queue[0]).toMatchObject({
            status: 'pending',
            attempts: 0,
            runAt: at(sec),
            payload: { reportId: report.turnId, qualificationId },
          });
          await readCurrent(
            step,
            { result, recovered, queue, repeated },
            {
              '/duty/recovered_from_owner': result === 'recovered',
              '/duty/lost_wake_count': recovered.length,
            },
          );
        } else if (step.command === 'deliver_stale_owner_transition') {
          expect(step.input).toMatchObject({ subject: source.subject, event: 'stale-close' });
          const closing: StandingClose = {
            businessId: command.businessId,
            reportId: command.reportId,
            visitId: command.visitId,
            qualificationId: qualificationId!,
            sourceRevision: Number(step.input.sequence),
            occurredAt: at(Number(step.input.occurred_at_s)).toISOString(),
          };
          const close = (input: StandingClose, subject = ownerLogin) =>
            writer.request({
              ...args(sec),
              kind: 'receiveStandingClose',
              session: session(subject),
              close: input,
            });
          const before = await readEvents(report.turnId);
          const result = await close(closing);
          await readCurrent(step, { result, closing });
          expect(result).toBe('stale');
          if (id === ids[0]) {
            const controls = {
              differentAuthorisedOperator: await close(closing, backupLogin),
              foreignBusiness: await close({ ...closing, businessId: second.businessId }),
              differentSourceEvidence: await close({ ...closing, qualificationId: history[0]!.id }),
              currentRevision: await close({ ...closing, sourceRevision: command.sourceRevision }),
              futureRevision: await close({ ...closing, sourceRevision: command.sourceRevision + 1 }),
              conflictingOrder: await close({ ...closing, occurredAt: at(1).toISOString() }),
              futureOccurred: await close({ ...closing, occurredAt: at(sec + 1).toISOString() }),
              changedRedelivery: await issue(sec, {
                ...command,
                recoveryKey: `${command.recoveryKey}:changed`,
              }),
            };
            expect(controls).toEqual({
              differentAuthorisedOperator: 'unverified_source',
              foreignBusiness: 'forbidden',
              differentSourceEvidence: 'unverified_source',
              currentRevision: 'unsupported_close',
              futureRevision: 'unsupported_close',
              conflictingOrder: 'unsupported_close',
              futureOccurred: 'invalid_source',
              changedRedelivery: 'source_conflict',
            });
            trace.push({ checkpoint: 'close_negative_controls', controls });
          }
          expect(await readEvents(report.turnId)).toEqual(before);
        } else if (step.command === 'stop_normal_worker') {
          const stopped = await normal.stop();
          expect(stopped).toEqual([null, 'SIGTERM']);
          normalStopped = stopped[1] === 'SIGTERM';
          observed(step, {}, { stopped, pid: await normal.pid, queue: await readQueue() });
        } else if (step.command === 'suppress_primary_alert') {
          let emitted;
          let queued;
          if (primaryControl) {
            expect(await wake(sec, primary, undefined, backupLogin)).toBe('unverified_source');
            expect(await wake(sec, primary, true)).toBe('held_before_emitter');
            expect(await readQueue()).toEqual([]);
            emitted = await wake(sec, primary);
            expect(emitted).toEqual({ enqueued: true });
            expect(await wake(sec, primary)).toEqual({ enqueued: false });
            queued = await readQueue();
            expect(queued).toHaveLength(1);
            expect(queued[0]).toMatchObject({ attempts: 0, status: 'pending', runAt: at(sec) });
          }
          const suppressed = primaryControl !== 'deliver';
          const pass = await primaryPass(sec, suppressed);
          const queue = await readQueue();
          const wire = wireRows();
          const rows = await readEvents(report.turnId);
          const receipts = rows.filter(({ type }) => type === 'turn.urgent_standing_alert_accepted');
          trace.push({
            checkpoint: 'primary_transport_control',
            primaryControl,
            suppressed,
            emitted,
            queued,
            pass,
            queue,
            wire,
            receipts,
          });
          if (primaryControl === 'refuse') {
            expect(pass).toEqual({ done: 0, retried: 0, dead: 1 });
            expect(queue[0]).toMatchObject({
              id: queued?.[0]?.id,
              status: 'dead',
              attempts: 1,
              lastError: 'Error: fake push refused',
            });
            expect(wire.map(({ event }) => event)).toEqual(['submitted', 'refused']);
            expect(wire.at(-1)?.applications).toBe(0);
            expect(receipts).toHaveLength(0);
          } else if (primaryControl === 'deliver') {
            expect(pass).toEqual({ done: 1, retried: 0, dead: 0 });
            expect(queue[0]).toMatchObject({ id: queued?.[0]?.id, status: 'done', attempts: 1 });
            expect(wire.map(({ event }) => event)).toEqual(['submitted', 'applied']);
            expect(receipts.map(({ payload }) => payload)).toEqual([
              { lane: 'primary', attemptId: queue[0]?.id, receiptId: wire.at(-1)?.receipt?.id },
            ]);
          } else {
            expect(pass).toEqual({ done: 0, retried: 0, dead: 0 });
            expect(queue).toEqual([]);
            expect(wire).toEqual([]);
          }
          const duty = (await view(sec))?.urgent[0];
          expect(duty).toMatchObject({ status: 'unacknowledged', currentHolder: null, disposition: null });
          observed(step, {}, { suppressed, pass, queue, wire, duty });
        } else if (step.command === 'set_observer_read_unavailable') {
          // The real store stop is scoped to the observer call at the same frozen instant below.
          expect(fixture.steps[fixture.steps.indexOf(step) + 1]?.at_s).toBe(sec);
        } else if (step.command === 'run_observer') {
          if (id === ids[3]) {
            const outage = fixture.steps.find((row) => row.command === 'set_observer_read_unavailable')!;
            const checkpoint = await pg.whileStopped(async () => {
              await expect(watch(sec)).rejects.toThrow('ECONNREFUSED');
              await expect(
                observer.request({
                  ...args(sec),
                  kind: 'observe',
                  session: session(first.operatorLogin.subject),
                  reportId: report.turnId,
                  journal,
                  standingWire: true,
                }),
              ).rejects.toThrow('ECONNREFUSED');
              const stale = await observer.request({
                ...args(sec),
                kind: 'watchState',
                reportId: report.turnId,
                store: watchStore,
              });
              expect(stale).toEqual({
                sampled_at: at(sec).toISOString(),
                owner_read: 'read_failed',
                last_owner_due: command.recoveryDueAt,
              });
              await expect(view(sec)).rejects.toThrow('ECONNREFUSED');
              expect(wireRows()).toEqual([]);
              return stale;
            });
            observed(outage, {}, { ownerStoreStopped: true, checkpoint });
            observed(
              step,
              {
                '/observer/dependency_status': 'owner-store-unavailable',
                '/observer/independence_result': 'blocked',
              },
              { checkpoint, note: 'No live duty facts during the owner-store outage' },
            );
          } else {
            const result = await observer.request<ObserveResult>({
              ...args(sec),
              kind: 'observe',
              session: session(first.operatorLogin.subject),
              reportId: report.turnId,
              journal,
              standingWire: true,
              ...(sec === source.next_due_s && {
                proposal: {
                  key: String(step.input.key),
                  destination: fixture.initial.backup,
                  backupPartyId,
                  recheckAt: at(fixture.initial.backup_recheck_at_s).toISOString(),
                },
              }),
            });
            claimId ??= result.claim?.claimId;
            const observerPid = await observer.pid;
            const normalPid = await normal?.pid;
            await readCurrent(
              step,
              { result, observerPid, normalPid, normalStopped },
              result.claim && sec === source.next_due_s
                ? {
                    '/observer/overdue_subject': source.subject,
                    '/observer/normal_worker_dependency': !normalStopped || normalPid === observerPid,
                  }
                : {},
            );
            expect(result.claim?.key ?? null).toBe(
              sec === source.next_due_s || sec === fixture.initial.backup_recheck_at_s
                ? step.input.key
                : null,
            );
          }
        } else if (step.command === 'acknowledge_backup') {
          const ack = (subject: string, revision = Number(step.input.expected_revision)) =>
            observer.request({
              ...args(sec),
              kind: 'ackRecovery',
              session: session(subject),
              reportId: report.turnId,
              expectedRevision: revision,
              claimId: claimId!,
            });
          const refusals = {
            otherStaff: await ack(ownerLogin),
            tenant: await ack(tenantLogin),
            staleRevision: await ack(backupLogin, command.sourceRevision - 1),
          };
          expect(refusals).toEqual({ otherStaff: 'forbidden', tenant: null, staleRevision: 'stale' });
          const beforeAck = await readEvents(report.turnId);
          expect(beforeAck.some(({ type }) => type === 'turn.urgent_recovery_acknowledged')).toBe(false);
          expect((await view(sec))?.urgent[0]?.currentHolder).toBeNull();
          const result = await ack(backupLogin);
          expect(result).toBe('accepted');
          const repeated = await ack(backupLogin);
          expect(repeated).toBe('already_accepted');
          await readCurrent(step, {
            result,
            claimId,
            repeated,
            refusals,
            rows: await readEvents(report.turnId),
          });
        } else if (step.command === 'restart_normal_worker') {
          const restarted = spawn();
          const idle = await restarted.request({
            ...args(sec),
            kind: 'work',
            drain: true,
            captureWire: true,
          });
          expect(idle).toEqual({ pass: { turns: [] }, outbound: 0, modelCalls: 0, wire: [] });
          const queuePass = await restarted.request({
            ...args(sec),
            kind: 'primaryPass',
            journal,
            suppress: primaryControl !== 'deliver',
          });
          expect(queuePass).toEqual({ done: 0, retried: 0, dead: 0 });
          await readCurrent(step, { newPid: await restarted.pid, idle, queuePass, queue: await readQueue() });
        } else throw new Error(`Unexpected frozen step ${step.command}`);
      }
      const after = await readEvents(report.turnId);
      expect(after.filter(({ type }) => type === 'turn.urgent_report_qualified')).toHaveLength(1);
      expect(after.filter(({ type }) => type === 'turn.urgent_visit_linked')).toHaveLength(1);
      expect(await readEvents(visit.id)).toEqual(history);
      const terminalPrincipals = await readLocalPrincipals();
      expect(terminalPrincipals).toEqual(initialPrincipals);
      expect(provider.cardCharges()).toEqual(chargesBefore);
      const wire = wireRows();
      const backup = wire.filter(({ lane }) => lane === 'backup');
      const expectedKeys = id === ids[1] ? 1 : id === ids[2] ? 2 : 0;
      expect(backup.map(({ event }) => event)).toEqual(
        Array.from({ length: expectedKeys }, () => ['submitted', 'applied']).flat(),
      );
      const prepared = after.filter(({ type }) => type === 'turn.urgent_backup_prepared');
      const claimed = after.filter(({ type }) => type === 'turn.urgent_backup_claimed');
      const applications = backup.filter(({ event }) => event === 'applied');
      expect(prepared).toHaveLength(expectedKeys);
      expect(claimed).toHaveLength(expectedKeys);
      const accepted = after.filter(({ type }) => type === 'turn.urgent_standing_alert_accepted');
      expect(accepted.map(({ payload }) => payload)).toEqual([
        ...wire
          .filter(({ lane, event }) => lane === 'primary' && event === 'applied')
          .map(({ receipt }) => ({ lane: 'primary', attemptId: expect.any(String), receiptId: receipt?.id })),
        ...applications.map(({ receipt }, index) => ({
          lane: 'backup',
          attemptId: claimed[index]?.id,
          receiptId: receipt?.id,
        })),
      ]);
      expect(after.filter(({ type }) => type === 'turn.urgent_recovery_acknowledged')).toHaveLength(
        id === ids[1] ? 1 : 0,
      );
      for (const entry of wire) {
        const command = entry.lane === 'primary' ? 'suppress_primary_alert' : 'run_observer';
        const step = fixture.steps.find((row) => row.command === command && row.at_s === seconds(entry.at));
        if (!step) throw new Error('Wire entry outside recorded alert steps');
        if (entry.event === 'refused') continue; // The frozen schema represents a refusal as the result of a submission.
        const result = wire.find(
          (other) => other.request.key === entry.request.key && other.event !== 'submitted',
        );
        comparison.provider_journal.push({
          step: step.id,
          event: entry.event,
          key: entry.request.key,
          destination: entry.request.destination,
          operation: `${entry.lane}_alert`,
          amount_pence: null,
          response: result?.event === 'applied' ? 'accepted' : 'refused',
        });
      }
      trace.push({
        checkpoint: 'terminal_owner_and_effects',
        rows: after,
        visit: await getVisit(),
        chargesBefore,
        chargesAfter: provider.cardCharges(),
        terminalPrincipals,
        queue: await readQueue(),
        wire,
      });
    } finally {
      try {
        writeFileSync(evidence, JSON.stringify(trace, null, 2), { flag: 'wx' });
        await Promise.all(children.map((child) => child.close()));
      } finally {
        await pg.close();
        rmSync(scratch, { recursive: true, force: true });
      }
    }
  },
  120_000,
);

afterAll(() => {
  if (!manifest || !output || !Object.keys(observations).length) return;
  writeFileSync(
    join(output, `${run}-observations.json`),
    JSON.stringify({ manifest_sha256: digest, cases: observations }, null, 2),
    { flag: 'wx' },
  );
});
