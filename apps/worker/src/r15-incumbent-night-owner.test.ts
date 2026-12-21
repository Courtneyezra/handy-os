import { createHash } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeModelClient } from '@handy-os/agents/testing';
import { receiveMessage, setCallSetting } from '@handy-os/comms';
import { createFakePushProvider } from '@handy-os/comms/testing';
import { DESK_INBOUND_TOPIC, partyActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { openDatabase } from '@handy-os/db/production';
import { realPostgres, seedTestBusinesses } from '@handy-os/db/testing';
import { openCaseFileOf, placeAtHome } from '@handy-os/desk';
import { addHome, addLandlord, handRepairToLandlord, linkLogin } from '@handy-os/identity';
import { acceptContractorAgreement, setContractorTaxProfile, setMoneySetting } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import {
  acceptNightVisit,
  makeNightVisitSafe,
  reachNightVisit,
  runNightTick,
  vetHandyman,
} from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { setQuotingSetting } from '@handy-os/quoting';
import { setOnCallNight } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { PRODUCTION_DESK_FLAGS, workDeskQueue } from './desk-worker';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';
import { startProbe } from './r15-incumbent-custody-probe';
import {
  qualifyIncumbentNightReport,
  tryIncumbentNightCover,
  type readIncumbentObligations,
} from './r15-incumbent';
import { captureIncumbentMessages, type WireEntry } from './r15-incumbent-wire';

const digest = 'a52157a90c0512bfddc0e83c409b784eeca0862f37b4725f7fbe70560c311200';
const manifest = process.env.R15_MANIFEST;
const output = process.env.R15_EVIDENCE;
const run = process.env.R15_RUN ?? 'night-owner-v3';
const phone = '+447700900812';
const backup = 'synthetic-incumbent-backup';
const observerLogin = 'synthetic-incumbent-observer';

function pendingOutbox(scope: BusinessScope, reportId: string) {
  const { events, eventOutbox } = schema;
  return scope.tx
    .select({ status: eventOutbox.status, attempts: eventOutbox.attempts })
    .from(events)
    .innerJoin(
      eventOutbox,
      and(eq(events.businessId, eventOutbox.businessId), eq(events.id, eventOutbox.eventId)),
    )
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, reportId),
        eq(eventOutbox.topic, DESK_INBOUND_TOPIC),
      ),
    )
    .for('update', { of: eventOutbox });
}

type Case = {
  id: string;
  starts_at: string;
  initial: { original_due_s: number };
  steps: { id: string; at_s: number; input: { event: string; body: string } }[];
};
type View = Awaited<ReturnType<typeof readIncumbentObligations>>;
type Duty = NonNullable<View>['urgent'][number];

function frozen() {
  const bytes = readFileSync(manifest!);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(digest);
  const cases = (JSON.parse(bytes.toString()) as { cases: Case[] }).cases;
  const fixture = cases.find((row) => row.id === 'U02-no-visit');
  if (!fixture) throw new Error('Frozen U02 case is missing');
  return fixture;
}

const routedSafety = (danger: 'water' | 'none') =>
  new FakeModelClient({
    router: ({ system }) =>
      system.includes('urgency: none for ordinary work')
        ? {
            intent: 'new_enquiry',
            case_id: null,
            urgency: 'none',
            confidence: 0.96,
            entities: { job: 'Stop tap', location: null, when: null },
            danger,
          }
        : { communication: { kind: 'none', confidence: 1 } },
  });

it.runIf(Boolean(manifest && output))(
  'U02 reads real qualification and no eligible worker from the incumbent owners',
  async () => {
    const fixture = frozen();
    const step = (id: string) => fixture.steps.find((row) => row.id === id)!;
    const at = (second: number) => new Date(Date.parse(fixture.starts_at) + second * 1000);
    const seconds = (value: string | null) =>
      value === null ? null : (Date.parse(value) - at(0).getTime()) / 1000;
    const evidence = join(output!, `${run}-u02-owner.ndjson`);
    const trace = (value: object) => appendFileSync(evidence, `${JSON.stringify(value)}\n`);
    const observations: { id: string; at_s: number; facts: Record<string, unknown>; evidence_ref: string }[] =
      [];
    const wire: WireEntry[] = [];
    let completed = false;
    const providers = captureIncumbentMessages(`${run}-`, (entry) => {
      wire.push(entry);
      trace({ checkpoint: 'desk_transport', entry });
    });
    const observed = (id: string, facts: Record<string, unknown>, raw: unknown) => {
      trace({ id, at: at(step(id).at_s), facts, raw });
      observations.push({ id, at_s: step(id).at_s, facts, evidence_ref: `${evidence}#${id}` });
    };
    const pg = await realPostgres();
    const children: ReturnType<typeof startProbe>[] = [];
    const spawn = () => {
      const process = startProbe();
      children.push(process);
      return process;
    };
    try {
      const { first } = await seedTestBusinesses(pg.db);
      const by = partyActor(first.parties.owner);
      const { landlordId, propertyId } = await withBusiness(pg.db, first, async (scope) => {
        const writer = { by, createdFrom: 'staff' as const };
        const landlord = await addLandlord(scope, {
          ...writer,
          name: 'Owner Fixture',
          phone: '+447700900811',
          kind: 'landlord',
        });
        const home = await addHome(scope, {
          ...writer,
          landlordId: landlord.landlordId,
          address: '812 Fixture Lane, Nottingham, NG1 3DF',
          tenants: [{ name: 'Mira Fixture', phone }],
        });
        await linkLogin(
          scope,
          { partyId: first.parties.admin, provider: 'clerk', subject: backup, by },
          at(0),
        );
        return { landlordId: landlord.landlordId, propertyId: home.propertyId };
      });
      const { provider } = await joinedPlan(pg.db, first, {
        landlordId,
        propertyIds: [propertyId],
        at: at(-3_600),
      });
      const client = routedSafety(process.env.R15_INTEGRATION_ARM === 'neutral' ? 'none' : 'water');
      const due = fixture.initial.original_due_s;
      const intake = (id: string) =>
        receiveMessage(
          pg.db,
          first,
          {
            channel: 'whatsapp',
            from: phone,
            to: first.businessPhone,
            body: step(id).input.body,
            providerMessageId: step(id).input.event,
          },
          {
            now: () => at(step(id).at_s),
            recordQualification: qualifyIncumbentNightReport({ client, originalDueAt: at(due) }),
          },
        );
      const normal = spawn();
      const normalPid = await normal.pid;
      const report = await intake('s01');
      if (report.outcome !== 'recorded') throw new Error(`report: ${report.outcome}`);
      const scope = <T>(fn: (scope: BusinessScope) => Promise<T>) => withBusiness(pg.db, first, fn);
      const reportRows = () =>
        scope((tx) =>
          tx.tx
            .select({
              type: schema.events.type,
              payload: schema.events.payload,
              occurredAt: schema.events.occurredAt,
            })
            .from(schema.events)
            .where(
              and(eq(schema.events.businessId, first.businessId), eq(schema.events.subjectId, report.turnId)),
            ),
        );
      const url = pg.url;
      const args = (second: number) => ({ url, businessId: first.businessId, at: at(second).toISOString() });
      const session = (subject: string) => ({
        credential: 'fixture',
        subject,
        expiresAt: at(due + 900).toISOString(),
      });
      const view = (probe: typeof normal, second: number, subject = first.operatorLogin.subject) =>
        probe.request<View>({
          ...args(second),
          kind: 'read',
          session: session(subject),
        });
      const cut = await scope(async (ctx) => {
        const outbox = await pendingOutbox(ctx, report.turnId);
        expect(outbox).toEqual([{ status: 'pending', attempts: 0 }]);
        const pass = await normal.request({ ...args(0), kind: 'work', keepRunning: true, captureWire: true });
        const stopped = await normal.stop();
        expect(pass).toEqual({ pass: { turns: [] }, outbound: 0, modelCalls: 0, wire: [] });
        expect(stopped).toEqual([null, 'SIGTERM']);
        return { outbox, pass, stopped };
      });
      const operator = spawn();
      expect(await operator.pid).not.toBe(normalPid);
      const initial = await view(operator, 0);
      trace({
        checkpoint: 'post_commit_pre_notify',
        normalPid,
        cut,
        initial,
        reportRows: await reportRows(),
        modelCalls: client.calls.map(({ role }) => role),
      });
      const [opened] = initial?.urgent ?? [];
      if (!opened && initial) observed('s01', { '/urgent/accountable_role': null }, initial);
      expect(opened).toMatchObject({
        accountableRole: 'duty',
        originalDueAt: at(due).toISOString(),
        humanAck: null,
        disposition: null,
      });
      observed(
        's01',
        {
          '/urgent/accountable_role': opened!.accountableRole,
          '/urgent/original_due_s': seconds(opened!.originalDueAt),
          '/urgent/human_ack': opened!.humanAck,
          '/urgent/disposition': opened!.disposition,
        },
        initial,
      );

      const planCharges = provider.cardCharges();
      const pass = await workDeskQueue(pg.db, first, {
        ...PRODUCTION_DESK_FLAGS,
        providers,
        desk: { client },
        quietMs: 0,
        now: () => at(step('s02').at_s),
      });
      const caseFile = await scope((tx) => openCaseFileOf(tx, report.partyId));
      const applied = wire.flatMap((entry) => (entry.event === 'applied' ? [entry.providerId] : []));
      expect(applied).toEqual(providers.messaging.sent.map(({ id }) => id));
      // U02-WIRE-v2 is supplemental; the v1 oracle still declares no provider effects.
      const safetyReplies = [
        'Please turn the water off at the stopcock now, usually under the kitchen sink, and keep away from any lights or sockets near the water.',
        "If the water is near the electrics, switch the power off at the fuse box only if it's safe to.",
        "As soon as you're safe, give us a ring on 07700 900290 and we'll talk you through it.",
      ];
      expect(wire).toMatchObject(
        safetyReplies.flatMap((body, index) => {
          const message = { channel: 'whatsapp', attempt: index + 1, request: { body, to: phone } };
          return [
            { ...message, event: 'submitted' },
            { ...message, event: 'applied', providerId: expect.any(String) },
          ];
        }),
      );
      expect(new Set(applied).size).toBe(3);
      trace({ checkpoint: 'supplemental_wire_oracle', oracle: 'U02-WIRE-v2', step: 's02', at: at(60), wire });
      trace({
        checkpoint: 'repair_owner',
        pass,
        jobId: caseFile?.jobId,
        recordedFacts: caseFile?.file.facts,
      });
      const repairId = caseFile?.jobId;
      expect(repairId).toBeTruthy();
      await scope(async (tx) => {
        await placeAtHome(tx, { jobId: repairId!, partyId: report.partyId, propertyId, by });
        await handRepairToLandlord(tx, { jobId: repairId!, by, at: at(step('s02').at_s) });
      });
      const cover = await tryIncumbentNightCover(
        { db: pg.db, context: first, provider },
        repairId!,
        at(step('s02').at_s),
      );
      const beforeDuplicate = await view(operator, step('s02').at_s);
      const factsOf = (duty: Duty) => ({
        '/urgent/visible': Boolean(duty),
        '/urgent/original_due_s': seconds(duty.originalDueAt),
        '/urgent/disposition': duty.disposition,
        '/urgent/last_confirmed_progress_s': seconds(duty.lastConfirmedAt),
        '/urgent/human_ack': duty.humanAck,
        '/urgent/status': duty.status,
        '/urgent/next_due_s': seconds(duty.nextDueAt),
        '/visit/id': duty.visitId,
        ...(duty.repairStage && ['enquiry', 'scoping', 'chat_scoping', 'quoted'].includes(duty.repairStage)
          ? { '/repair/status': 'open' }
          : {}),
      });
      observed('s02', factsOf(beforeDuplicate!.urgent[0]!), {
        cover,
        view: beforeDuplicate,
        rows: await reportRows(),
      });
      expect(cover).toBe('not_night');
      expect(beforeDuplicate?.urgent[0]).toMatchObject({
        noCoverAt: at(60).toISOString(),
        visitId: null,
        repairId,
        disposition: null,
      });
      const duplicate = await intake('s03');
      const duplicateView = await view(operator, step('s03').at_s);
      expect(duplicate.outcome).toBe('duplicate');
      observed(
        's03',
        {
          '/urgent/count_for_report': duplicateView!.urgent.filter((item) => item.reportId === report.turnId)
            .length,
        },
        duplicate,
      );
      await operator.close();
      const fresh = spawn();
      const freshRead = await view(fresh, step('s04').at_s);
      expect(freshRead?.urgent[0]).toEqual(beforeDuplicate?.urgent[0]);
      observed('s04', factsOf(freshRead!.urgent[0]!), freshRead);
      const noAck = await view(fresh, due, backup);
      expect(noAck?.urgent[0]).toMatchObject({
        nextAction: 'accept_backup',
        currentHolder: null,
        disposition: null,
      });
      expect(provider.cardCharges()).toEqual(planCharges);
      trace({
        checkpoint: 'nobody_accepts_after_original_due',
        noAck,
        planCharges,
        charges: provider.cardCharges(),
      });
      completed = true;
    } finally {
      const providerJournal = wire.flatMap((entry) => {
        if (entry.event === 'failed') return [];
        const failure = wire.find((row) => row.attempt === entry.attempt && row.event === 'failed');
        return [
          {
            step: 's02',
            key: `${entry.channel}:attempt:${entry.attempt}`,
            operation: 'service_update',
            destination: entry.request.to === phone ? 'tenant' : entry.request.to,
            amount_pence: null,
            event: entry.event,
            ...(entry.event === 'submitted'
              ? {
                  response:
                    failure?.event === 'failed'
                      ? failure.outcome
                      : wire.some((row) => row.attempt === entry.attempt && row.event === 'applied')
                        ? 'accepted'
                        : 'unknown',
                }
              : {}),
          },
        ];
      });
      writeFileSync(
        join(output!, `${run}-u02-observations.json`),
        JSON.stringify(
          {
            manifest_sha256: digest,
            cases: {
              [fixture.id]: {
                steps: observations,
                provider_journal: providerJournal,
                provider_capture_complete: completed,
                domain_writes_evidence_ref: evidence,
              },
            },
          },
          null,
          2,
        ),
      );
      try {
        await Promise.all(children.map((child) => child.close()));
      } finally {
        await pg.close();
      }
    }
  },
  120_000,
);

type FaultCase = {
  id: string;
  starts_at: string;
  initial: { journey: { original_due_s: number }; backup: string; backup_recheck_at_s: number };
  steps: { id: string; at_s: number; input: Record<string, unknown> }[];
  effects: { key: string; operation: string; destination: string; responses: string[] }[];
};

it
  .runIf(Boolean(manifest && output))
  .each([
    'recover and expire',
    'nobody accepts at deadline',
    'nobody accepts after owner restart',
    'owner store unavailable at first backup deadline',
    'native alert queue retry',
    'recover lost wake',
    'qualified outcome',
    'pending payment',
  ] as const)(
  'incumbent owner supplement: %s',
  async (arm) => {
    const bytes = readFileSync(manifest!);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(digest);
    const fixtures = (JSON.parse(bytes.toString()) as { cases: FaultCase[] }).cases;
    const fault = fixtures.find((item) => item.id === 'F38-urgent-worker-and-primary-loss')!;
    const ordinary = fixtures.find((item) => item.id === 'U08-ordinary')!;
    const ownerRestart = arm === 'nobody accepts after owner restart';
    const firstStoreOutage = arm === 'owner store unavailable at first backup deadline';
    const nobodyAccepts = ownerRestart || arm === 'nobody accepts at deadline';
    const nativeRetry = arm === 'native alert queue retry';
    const emitterLost = arm === 'recover lost wake';
    const isFault =
      arm === 'recover and expire' || nobodyAccepts || nativeRetry || emitterLost || firstStoreOutage;
    const startsAt = isFault ? fault.starts_at : ordinary.starts_at;
    const at = (second: number) => new Date(Date.parse(startsAt) + second * 1000);
    const second = (id: string) => fault.steps.find((s) => s.id === id)!.at_s;
    const source = fault.steps.find((s) => s.id === 's02')!.input;
    const secondsBefore = isFault ? -7_500 : 0;
    const originalDueAt = at(secondsBefore + (isFault ? fault.initial.journey.original_due_s : 1800));
    const evidence = join(output!, `${run}-${arm.replaceAll(' ', '-')}.ndjson`);
    const trace = (value: object) => appendFileSync(evidence, `${JSON.stringify(value)}\n`);
    const backupJournal = join(output!, `${run}-${arm.replaceAll(' ', '-')}-backup-wire.ndjson`);
    const primaryRecipient = 'b'.repeat(30);
    const pg = await realPostgres();
    const scratch =
      ownerRestart || firstStoreOutage
        ? mkdtempSync(join(process.env.R15_SCRATCH ?? tmpdir(), 'r15-watch-'))
        : null;
    const children: ReturnType<typeof startProbe>[] = [];
    const spawn = () => {
      const process = startProbe();
      children.push(process);
      return process;
    };
    try {
      const { first } = await seedTestBusinesses(pg.db);
      const scope = <T>(fn: (scope: BusinessScope) => Promise<T>) => withBusiness(pg.db, first, fn);
      const by = partyActor(first.parties.owner);
      const { landlordId, propertyId } = await scope(async (ctx) => {
        const writer = { by, createdFrom: 'staff' as const };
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
          { partyId: first.parties.admin, provider: 'clerk', subject: backup, by },
          at(secondsBefore - 120),
        );
        if (isFault)
          await linkLogin(
            ctx,
            { partyId: first.parties.owner, provider: 'clerk', subject: observerLogin, by },
            at(secondsBefore - 120),
          );
        if (isFault) await setCallSetting(ctx, 'alertPushoverKeys', [primaryRecipient], by);
        await setMoneySetting(ctx, 'cis.employer_reference', '000/XX00000', by);
        await setQuotingSetting(
          ctx,
          'quoting.emergency_rate',
          { version: 2, hourlyPence: 9_000, minimumChargePence: 9_000 },
          by,
        );
        return { landlordId: landlord.landlordId, propertyId: home.propertyId };
      });
      const { provider } = await joinedPlan(pg.db, first, {
        landlordId,
        propertyIds: [propertyId],
        at: at(secondsBefore - 3600),
      });
      const money = { db: pg.db, context: first, provider };
      const field: string[] = [];
      for (let i = 0; i < 2; i++) {
        const partyId = await addTestHandyman(pg.db, first, {
          skills: ['plumbing_minor'],
          now: at(secondsBefore - 120),
        });
        await scope(async (ctx) => {
          await vetHandyman(
            ctx,
            { partyId, approved: true, insuredUntil: '2028-01-01', by },
            at(secondsBefore - 120),
          );
          await setContractorTaxProfile(ctx, {
            partyId,
            legalName: 'Fixture Handyman',
            address: { line1: '2 Test Street', town: 'Nottingham', postcode: 'NG1 1AA' },
            utr: '0000000002',
            cisStatus: 'registered_net',
            cisVerificationReference: 'V0000000002',
            cisVerifiedAt: at(secondsBefore - 120),
            by,
          });
          await acceptContractorAgreement(ctx, {
            partyId,
            acceptedAt: at(secondsBefore - 120),
            by: partyActor(partyId),
          });
          await setOnCallNight(
            ctx,
            { partyId, night: isFault ? '2027-04-15' : '2027-04-16', by },
            at(secondsBefore - 120 + i),
          );
        });
        field.push(partyId);
      }
      const client = routedSafety('water');
      const message = frozen().steps.find((s) => s.id === 's01')!.input;
      const intake = (id: string, sec: number) =>
        receiveMessage(
          pg.db,
          first,
          {
            channel: 'whatsapp',
            from: phone,
            to: first.businessPhone,
            body: message.body,
            providerMessageId: id,
          },
          {
            now: () => at(sec),
            recordQualification: qualifyIncumbentNightReport({
              client,
              originalDueAt: isFault && sec === 0 ? at(1800) : originalDueAt,
              recovery: isFault
                ? {
                    key: String(source.action_key),
                    dueAt: at(Number(source.next_due_s)),
                    sourceRevision: Number(source.sequence),
                  }
                : undefined,
            }),
          },
        );
      const args = (sec: number) => ({
        url: pg.url,
        businessId: first.businessId,
        at: at(sec).toISOString(),
      });
      const session = (subject: string) => ({
        credential: 'fixture',
        subject,
        expiresAt: at(7200).toISOString(),
      });
      const read = (probe: ReturnType<typeof spawn>, sec: number, subject = first.operatorLogin.subject) =>
        probe.request<View>({ ...args(sec), kind: 'read', session: session(subject) });
      const report = await intake(message.event, secondsBefore);
      if (report.outcome !== 'recorded') throw new Error(`report: ${report.outcome}`);
      if (emitterLost) {
        const normal = spawn();
        const normalPid = await normal.pid;
        await scope(async (ctx) => {
          const outbox = await pendingOutbox(ctx, report.turnId);
          expect(outbox).toEqual([{ status: 'pending', attempts: 0 }]);
          const pass = await normal.request({
            ...args(secondsBefore),
            kind: 'work',
            keepRunning: true,
            captureWire: true,
          });
          const stopped = await normal.stop();
          expect(pass).toEqual({ pass: { turns: [] }, outbound: 0, modelCalls: 0, wire: [] });
          expect(stopped).toEqual([null, 'SIGTERM']);
          trace({
            checkpoint: 'actual_qualification_committed_before_desk_claim',
            report,
            outbox,
            pass,
            stopped,
            normalPid,
          });
        });
        const observer = spawn();
        expect(await observer.pid).not.toBe(normalPid);
        const before = await read(observer, secondsBefore + 120);
        const duplicate = await intake(message.event, secondsBefore + 150);
        expect(duplicate.outcome).toBe('duplicate');
        const scan = () =>
          observer.request({
            ...args(secondsBefore + 179),
            kind: 'scanWake',
            session: session(observerLogin),
            reportId: report.turnId,
            key: String(source.action_key),
          });
        expect(await scan()).toBe('recovered');
        expect(await scan()).toBe('already_recovered');
        const after = await read(observer, secondsBefore + 180);
        expect(after?.urgent).toEqual(before?.urgent);
        expect(after?.urgent).toMatchObject([
          { reportId: report.turnId, visitId: null, humanAck: null, disposition: null },
        ]);
        const rows = await scope((ctx) =>
          ctx.tx
            .select({ type: schema.events.type })
            .from(schema.events)
            .where(
              and(eq(schema.events.businessId, first.businessId), eq(schema.events.subjectId, report.turnId)),
            ),
        );
        expect(rows.filter(({ type }) => type === 'turn.urgent_owner_recovered')).toHaveLength(1);
        trace({
          checkpoint: 'independent_owner_scan',
          observerPid: await observer.pid,
          duplicate,
          before,
          after,
          rows,
        });
        writeFileSync(backupJournal, '', { flag: 'wx' });
        const check = (probe: typeof observer, sec: number, options?: { cut: 'claimed' }) =>
          probe.request<{ newlyPrepared: string | null; claim: { key: string } | null }>({
            ...args(sec),
            kind: 'observe',
            session: session(observerLogin),
            reportId: report.turnId,
            journal: backupJournal,
            ...(options && {
              ...options,
              proposal: {
                key: fault.effects[0]!.key,
                destination: fault.initial.backup,
                backupPartyId: first.parties.admin,
                recheckAt: at(fault.initial.backup_recheck_at_s).toISOString(),
              },
            }),
          });
        const claimed = await check(observer, 180, { cut: 'claimed' });
        expect(claimed.claim?.key).toBe(fault.effects[0]!.key);
        expect(await observer.stop()).toEqual([null, 'SIGTERM']);
        const newObserver = spawn();
        expect(await check(newObserver, 181)).toEqual({ newlyPrepared: null, claim: null });
        expect(readFileSync(backupJournal, 'utf8')).toBe('');
        const escalated = await check(newObserver, 240);
        expect(escalated.claim?.key).toBe(`${fault.effects[0]!.key}:2`);
        const current = await read(newObserver, 300);
        expect(current?.urgent).toMatchObject([
          {
            reportId: report.turnId,
            visitId: null,
            status: 'unacknowledged',
            recoveryAck: null,
            currentHolder: null,
            accountableRole: 'duty',
            disposition: null,
            recoveryAction: 'duty_review',
            originalDueAt: originalDueAt.toISOString(),
            recoveryNextAt: at(300).toISOString(),
          },
        ]);
        trace({ checkpoint: 'without_visit_after_claim_interruption', claimed, escalated, current });
        return;
      }
      const providers = captureIncumbentMessages(`${run}-${arm.replaceAll(' ', '-')}-`, (entry) =>
        trace({ checkpoint: 'desk_transport', entry }),
      );
      const desk = await workDeskQueue(pg.db, first, {
        ...PRODUCTION_DESK_FLAGS,
        providers,
        desk: { client },
        quietMs: 0,
        now: () => at(secondsBefore),
      });
      const repairId = (await scope((ctx) => openCaseFileOf(ctx, report.partyId)))?.jobId;
      if (!repairId) throw new Error('ordinary repair owner did not open a job');
      await scope(async (ctx) => {
        await placeAtHome(ctx, { jobId: repairId, partyId: report.partyId, propertyId, by });
        await handRepairToLandlord(ctx, { jobId: repairId, by, at: at(secondsBefore) });
      });
      const visitOf = () =>
        scope(
          async (ctx) =>
            (
              await ctx.tx
                .select()
                .from(schema.nightVisits)
                .where(
                  and(
                    eq(schema.nightVisits.businessId, first.businessId),
                    eq(schema.nightVisits.jobId, repairId),
                  ),
                )
            )[0],
        );
      const opened = await tryIncumbentNightCover(money, repairId, at(secondsBefore));
      const visit = await visitOf();
      trace({
        checkpoint: 'actual_night_visit',
        startsAt,
        openedAt: at(secondsBefore),
        opened,
        visit,
        repairId,
        deskOutcomes: desk.turns.map((row) => row.outcome.outcome),
        deskSafetyMessages: providers.messaging.sent,
      });
      expect(opened).toBe('opened');
      expect(visit?.chain).toEqual(field);
      const nightVisit = visit!;
      const accept = (partyId: string, atSecond: number, payment = money) =>
        acceptNightVisit(
          payment,
          { visitJobId: nightVisit.visitJobId, partyId, arrivalAt: at(atSecond + 60) },
          at(atSecond),
        );
      const operator = spawn();
      if (isFault) {
        const tick = (row: typeof nightVisit, sec: number) =>
          scope((ctx) => runNightTick(ctx, { visitId: row.id, offeredTo: row.offeredTo ?? row.id }, at(sec)));
        expect(await tick(nightVisit, secondsBefore + 600)).toBe('passed');
        const secondOffer = (await visitOf())!;
        expect(secondOffer.offeredTo).toBe(field[1]);
        expect(await tick(secondOffer, 0)).toBe('passed');
        const officeVisit = (await visitOf())!;
        expect(officeVisit.status).toBe('with_ben');
        const alertJob = async () =>
          (
            await pg.admin<{
              id: string;
              status: string;
              attempts: number;
              payload: { visitId: string };
              runAt: Date;
              finishedAt: Date | null;
              lastError: string | null;
              lockedUntil: Date | null;
            }>(
              `select id, status, attempts, payload, run_at as "runAt", finished_at as "finishedAt",
                last_error as "lastError", locked_until as "lockedUntil"
               from queue.jobs where business_id = $1 and type = 'night_visit.alert_ben' and payload->>'visitId' = $2`,
              [first.businessId, officeVisit.id],
            )
          )[0];
        const queued = await alertJob();
        expect(queued).toMatchObject({
          status: 'pending',
          attempts: 0,
          payload: { visitId: officeVisit.id },
        });
        const normal = spawn();
        const normalPid = await normal.pid;
        // A report first classified at the frozen daytime cut cannot manufacture the standing night visit.
        const daylight = await intake('daylight-negative', 0);
        const atCut = await read(operator, 0);
        trace({ checkpoint: 'daylight_first_divergence', daylight, atCut, source });
        if (daylight.outcome !== 'recorded') throw new Error(`daylight report: ${daylight.outcome}`);
        expect(atCut?.urgent.map((item) => item.reportId)).toEqual([report.turnId]);
        await scope(async (ctx) => {
          expect(await pendingOutbox(ctx, daylight.turnId)).toEqual([{ status: 'pending', attempts: 0 }]);
          const pass = await normal.request({
            ...args(second('s03')),
            kind: 'work',
            keepRunning: true,
            captureWire: true,
          });
          const stopped = await normal.stop();
          trace({
            checkpoint: 'normal_worker_stopped',
            normalPid,
            pass,
            stopped,
            waitingReportId: daylight.turnId,
          });
          expect(pass).toEqual({ pass: { turns: [] }, outbound: 0, modelCalls: 0, wire: [] });
          expect(stopped).toEqual([null, 'SIGTERM']);
        });
        const fakePush = createFakePushProvider();
        const refusingPush = createFakePushProvider();
        refusingPush.failFor(primaryRecipient);
        let pushAttempts = 0;
        const queuePass = async (second: number, transport: typeof fakePush) => {
          const atPass = at(second);
          const sendFake = transport.sendPush;
          const connection = openDatabase(pg.url);
          try {
            const handlers = queueHandlers({
              db: connection.db,
              payments: provider,
              providers,
              push: {
                ...transport,
                async sendPush(request) {
                  const context = {
                    checkpoint: 'primary_transport',
                    at: atPass,
                    attempt: ++pushAttempts,
                    request,
                  };
                  trace({ ...context, event: 'submitted' });
                  try {
                    const receipt = await sendFake(request);
                    trace({ ...context, event: 'applied', receipt });
                    return receipt;
                  } catch (error) {
                    trace({ ...context, event: 'refused', error: String(error) });
                    throw error;
                  }
                },
              },
            });
            const pass = await createWorker({ db: connection.db, handlers, clock: () => atPass }).runDue();
            const row = await alertJob();
            const otherRetries = await pg.admin<{ type: string; attempts: number; lastError: string }>(
              `select type, attempts, last_error as "lastError" from queue.jobs
               where business_id = $1 and status = 'pending' and last_error is not null and id <> $2
               order by run_at, id`,
              [first.businessId, row!.id],
            );
            trace({ checkpoint: 'native_queue_pass', at: atPass, pass, row, otherRetries });
            return { pass, row };
          } finally {
            await connection.close();
          }
        };
        const alerted = () =>
          scope((ctx) =>
            ctx.tx
              .select({
                id: schema.events.id,
                payload: schema.events.payload,
                occurredAt: schema.events.occurredAt,
              })
              .from(schema.events)
              .where(
                and(
                  eq(schema.events.businessId, first.businessId),
                  eq(schema.events.subjectId, officeVisit.id),
                  eq(schema.events.type, 'night_visit.alerted'),
                ),
              ),
          );
        const chargeBaseline = provider.cardCharges();
        const refusalAt = second('s04');
        const retryAt = refusalAt + 30;
        const { pass: failedPass, row: failedAlert } = await queuePass(refusalAt, refusingPush);
        expect(failedPass.retried).toBeGreaterThanOrEqual(1);
        expect(failedAlert).toMatchObject({
          id: queued!.id,
          status: 'pending',
          attempts: 1,
          runAt: at(retryAt),
          lockedUntil: null,
          lastError: 'Error: the night visit alert reached nobody',
        });
        expect(pushAttempts).toBe(1);
        expect(refusingPush.sent).toEqual([]);
        expect(await alerted()).toEqual([]);
        trace({ checkpoint: 'primary_refusal', queued, officeVisit, deliveredPrimary: await alerted() });
        if (nativeRetry) {
          expect((await queuePass(retryAt - 1, fakePush)).row).toEqual(failedAlert);
          expect(pushAttempts).toBe(1);
          const { row: recovered } = await queuePass(retryAt, fakePush);
          expect(recovered).toMatchObject({
            id: queued!.id,
            status: 'done',
            attempts: 2,
            runAt: at(retryAt),
            finishedAt: at(retryAt),
            lockedUntil: null,
            lastError: null,
          });
          expect((await queuePass(retryAt + 1, fakePush)).row).toEqual(recovered);
          expect(pushAttempts).toBe(2);
          expect(fakePush.sent).toHaveLength(1);
          const delivery = await alerted();
          expect(delivery).toMatchObject([{ payload: { delivered: 1 }, occurredAt: at(retryAt) }]);
          expect(delivery).toHaveLength(1);
          expect(provider.cardCharges()).toEqual(chargeBaseline);
          const duty = await read(operator, retryAt + 1);
          expect(duty?.urgent).toMatchObject([
            {
              visitId: officeVisit.id,
              originalDueAt: originalDueAt.toISOString(),
              status: 'unacknowledged',
              currentHolder: null,
              humanAck: null,
              recoveryAck: null,
              disposition: null,
            },
          ]);
          trace({ checkpoint: 'queue_recovery_is_not_human_ack', delivery, duty, recovered, chargeBaseline });
          return;
        }
        const before = await read(operator, second('s05'));
        expect(before?.urgent[0]).toMatchObject({
          status: 'unacknowledged',
          disposition: null,
          recoveryAck: null,
          recovery: { sourceRevision: 4, dueAt: at(180).toISOString() },
          visitId: officeVisit.id,
          visitState: 'with_ben',
        });
        const observer = spawn();
        const observerPid = await observer.pid;
        expect(observerPid).not.toBe(normalPid);
        const effect = fault.effects[0]!;
        writeFileSync(backupJournal, '', { flag: 'wx' });
        const wireRows = () =>
          readFileSync(backupJournal, 'utf8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line) as object);
        const observe = (
          sec: number,
          options: { url?: string; probe?: typeof observer; initial?: boolean; cut?: 'prepared' } = {},
        ) =>
          (options.probe ?? observer).request<{
            newlyPrepared: string | null;
            claim: { key: string; destination: string; claimId: string; receipt: { id: string } } | null;
          }>({
            ...args(sec),
            url: options.url ?? pg.url,
            kind: 'observe',
            session: session(observerLogin),
            reportId: report.turnId,
            journal: backupJournal,
            cut: options.cut,
            proposal:
              options.initial === false
                ? undefined
                : {
                    key: effect.key,
                    destination: fault.initial.backup,
                    backupPartyId: first.parties.admin,
                    recheckAt: at(fault.initial.backup_recheck_at_s).toISOString(),
                  },
          });
        const early = await observe(second('s05'));
        expect(early).toEqual({ newlyPrepared: null, claim: null });
        const watch = (probe: typeof observer, sec: number, as: string | null = observerLogin) =>
          probe.request({
            ...args(sec),
            ...(as === null ? { kind: 'watchState' } : { kind: 'watchOwner', session: session(as) }),
            reportId: report.turnId,
            store: join(scratch!, 'observer.sqlite'),
          });
        if (firstStoreOutage) {
          const blockedCase = fixtures.find((item) => item.id === 'F38-urgent-observer-read-blocked')!;
          const blockedAt = blockedCase.steps.find(({ id }) => id === 's06')!.at_s;
          const seen = await watch(observer, blockedAt - 1);
          expect(seen).toMatchObject({ owner_read: 'read', last_owner_due: at(blockedAt).toISOString() });
          const fresh = spawn();
          expect(await fresh.pid).not.toBe(observerPid);
          await pg.whileStopped(async () => {
            await expect(watch(observer, blockedAt)).rejects.toThrow('ECONNREFUSED');
            await expect(observe(blockedAt)).rejects.toThrow('ECONNREFUSED');
            expect(wireRows()).toEqual([]);
            expect(await observer.stop()).toEqual([null, 'SIGTERM']);
            const stale = await watch(fresh, blockedAt, null);
            expect(stale).toEqual({
              sampled_at: at(blockedAt).toISOString(),
              owner_read: 'read_failed',
              last_owner_due: at(blockedAt).toISOString(),
            });
            trace({
              checkpoint: 'F38-OWNER-READ-v2-first-deadline-store-down',
              seen,
              stale,
              wire: wireRows(),
            });
          });
          expect(await alertJob()).toEqual(failedAlert);
          const restoredAt = blockedAt + 1;
          const late = await observe(restoredAt, { probe: fresh });
          expect(late.claim?.key).toBe(effect.key);
          expect(wireRows()).toMatchObject([{ event: 'submitted' }, { event: 'applied' }]);
          const reopened = await read(fresh, restoredAt);
          expect(reopened?.urgent).toMatchObject([
            {
              reportId: report.turnId,
              status: 'unacknowledged',
              currentHolder: null,
              humanAck: null,
              recoveryAck: null,
              disposition: null,
            },
          ]);
          const refreshed = await watch(fresh, restoredAt);
          expect(refreshed).toMatchObject({ owner_read: 'read', last_owner_due: at(240).toISOString() });
          expect(await watch(fresh, restoredAt + 1, 'unlinked-fixture-observer')).toBeNull();
          const unavailableView = await watch(fresh, restoredAt + 1, null);
          expect(unavailableView).toEqual({
            sampled_at: at(restoredAt + 1).toISOString(),
            owner_read: 'not_visible',
            last_owner_due: null,
          });
          expect(provider.cardCharges()).toEqual(chargeBaseline);
          trace({
            checkpoint: 'F38-OWNER-READ-v2-same-store-restart',
            late,
            reopened,
            refreshed,
            unavailableView,
            wire: wireRows(),
          });
          return;
        }
        const unavailable = new URL(pg.url);
        unavailable.pathname = '/r15_missing_owner_store';
        await expect(observe(second('s06'), { url: unavailable.href })).rejects.toThrow('does not exist');
        expect(wireRows()).toEqual([]);
        const beforeRestore = await read(operator, second('s06'));
        expect(beforeRestore?.urgent[0]).toMatchObject({
          recoveryProposal: null,
          recoveryAck: null,
          disposition: null,
        });
        trace({
          checkpoint: 'observer_blocked_without_owner_store',
          observerPid,
          beforeRestore,
          wire: wireRows(),
        });
        const firstAlert = await observe(second('s06'));
        expect(firstAlert.claim).toMatchObject({
          key: effect.key,
          destination: effect.destination,
          receipt: { id: expect.any(String) },
        });
        const afterAlert = await read(operator, second('s06'));
        expect(afterAlert?.urgent[0]).toMatchObject({
          humanAck: null,
          recoveryAck: null,
          disposition: null,
          recoveryNextAt: at(fault.initial.backup_recheck_at_s).toISOString(),
          recoveryProposal: { receiver: effect.destination, state: 'attempt_claimed' },
        });
        const repeated = await observe(second('s07'));
        expect(repeated).toEqual({ newlyPrepared: null, claim: null });
        expect(wireRows()).toMatchObject([
          {
            event: 'submitted',
            pid: observerPid,
            request: { key: effect.key, destination: effect.destination },
          },
          { event: 'applied', pid: observerPid, receipt: firstAlert.claim!.receipt },
        ]);
        trace({
          checkpoint: 'observer_at_exact_f38_deadline',
          before,
          observerPid,
          early,
          firstAlert,
          repeated,
          afterAlert,
          wire: wireRows(),
        });
        const backupProbe = spawn();
        expect(await backupProbe.pid).not.toBe(observerPid);
        const ack = (probe: typeof backupProbe, as: string, revision: number) =>
          probe.request<string | null>({
            ...args(second('s08')),
            kind: 'ackRecovery',
            session: session(as),
            reportId: report.turnId,
            claimId: firstAlert.claim!.claimId,
            expectedRevision: revision,
          });
        expect(await ack(operator, first.operatorLogin.subject, 4)).toBe('forbidden');
        expect(await ack(backupProbe, backup, 3)).toBe('stale');
        const nobody = await read(backupProbe, second('s08'), backup);
        expect(nobody?.urgent[0]).toMatchObject({
          recoveryAck: null,
          status: 'unacknowledged',
          disposition: null,
        });
        if (nobodyAccepts && !ownerRestart) {
          const noAckCase = fixtures.find((item) => item.id === 'F38-urgent-no-acknowledgement')!;
          const recheckAt = noAckCase.steps.find(({ id }) => id === 's08')!.at_s;
          const earlyRecheck = await observe(recheckAt - 1, { initial: false });
          expect(earlyRecheck).toEqual({ newlyPrepared: null, claim: null });
          const stepTwo = await observe(recheckAt, { initial: false });
          expect(stepTwo.claim).toMatchObject({ key: noAckCase.effects[1]!.key });
          expect(await observe(recheckAt, { initial: false })).toEqual({ newlyPrepared: null, claim: null });
          expect(wireRows()).toHaveLength(4);
          const due = await read(backupProbe, recheckAt, backup);
          expect(due?.urgent).toMatchObject([
            {
              originalDueAt: originalDueAt.toISOString(),
              recoveryNextAt: at(300).toISOString(),
              recoveryAction: 'duty_review',
              status: 'unacknowledged',
              currentHolder: null,
              humanAck: null,
              recoveryAck: null,
              disposition: null,
            },
          ]);
          trace({
            checkpoint: 'no_acceptance_escalated_at_boundary',
            earlyRecheck,
            stepTwo,
            due,
            wire: wireRows(),
          });
        } else if (ownerRestart) {
          const noAckCase = fixtures.find((item) => item.id === 'F38-urgent-no-acknowledgement')!;
          const recheckAt = noAckCase.steps.find(({ id }) => id === 's08')!.at_s;
          const expected = noAckCase.effects[1]!;
          const observed = await watch(observer, recheckAt - 1);
          expect(observed).toMatchObject({ owner_read: 'read', last_owner_due: at(recheckAt).toISOString() });
          const lost = await pg.whileStopped(async () => {
            await expect(watch(observer, recheckAt)).rejects.toThrow('ECONNREFUSED');
            await expect(read(operator, recheckAt)).rejects.toThrow('ECONNREFUSED');
            await expect(observe(recheckAt, { initial: false })).rejects.toThrow('ECONNREFUSED');
            expect(wireRows()).toHaveLength(2);
            expect(await observer.stop()).toEqual([null, 'SIGTERM']);
            const checkpoint = await watch(backupProbe, recheckAt, null);
            expect(checkpoint).toMatchObject({
              sampled_at: at(recheckAt).toISOString(),
              owner_read: 'read_failed',
              last_owner_due: at(recheckAt).toISOString(),
            });
            trace({
              checkpoint: 'owner_server_stopped_observer_store_readable',
              observed,
              lost: checkpoint,
              wire: wireRows(),
            });
            return checkpoint;
          });
          expect(await alertJob()).toEqual(failedAlert);
          const restoredAt = recheckAt + 1;
          const preparing = spawn();
          const planned = await observe(restoredAt, { initial: false, probe: preparing, cut: 'prepared' });
          expect(planned).toEqual({ newlyPrepared: expected.key, claim: null });
          const beforeResumed = await read(backupProbe, restoredAt, backup);
          expect(beforeResumed?.urgent[0]).toMatchObject({
            recoveryNextAt: at(recheckAt).toISOString(),
            recoveryAction: 'dispatch_prepared',
            recoveryProposal: { key: expected.key, state: 'prepared' },
          });
          expect(await preparing.stop()).toEqual([null, 'SIGTERM']);
          const recovered = spawn();
          expect(await recovered.pid).not.toBe(observerPid);
          const competing = await Promise.all([
            observe(restoredAt, { initial: false, probe: recovered }),
            observe(restoredAt, { initial: false, probe: backupProbe }),
          ]);
          const [applied] = competing.flatMap(({ claim }) => (claim ? [claim] : []));
          expect(competing.filter(({ claim }) => claim)).toHaveLength(1);
          expect(applied).toMatchObject({ key: expected.key, destination: expected.destination });
          expect(wireRows()).toHaveLength(4);
          expect(wireRows().slice(2)).toMatchObject([
            { event: 'submitted', request: { key: expected.key, destination: expected.destination } },
            { event: 'applied', receipt: applied!.receipt },
          ]);
          const refreshed = await watch(recovered, restoredAt);
          const afterRecheck = await read(backupProbe, restoredAt, backup);
          expect(refreshed).toMatchObject({ owner_read: 'read', last_owner_due: at(300).toISOString() });
          expect(afterRecheck?.urgent[0]).toMatchObject({
            status: 'unacknowledged',
            accountableRole: 'duty',
            currentHolder: null,
            recoveryAck: null,
            humanAck: null,
            disposition: null,
            originalDueAt: originalDueAt.toISOString(),
            recoveryAction: 'duty_review',
            recoveryNextAt: at(300).toISOString(),
          });
          expect(await observe(300, { initial: false, probe: recovered })).toEqual({
            newlyPrepared: null,
            claim: null,
          });
          expect(wireRows()).toHaveLength(4);
          trace({
            checkpoint: 'second_escalation_after_store_and_observer_recovery',
            observed,
            lost,
            refreshed,
            recheckAt: at(recheckAt),
            restoredAt: at(restoredAt),
            planned,
            beforeResumed,
            competing,
            afterRecheck,
            wire: wireRows(),
          });
        } else {
          const concurrent = await Promise.all([
            ack(
              backupProbe,
              backup,
              Number(fault.steps.find((s) => s.id === 's08')!.input.expected_revision),
            ),
            ack(operator, backup, 4),
          ]);
          expect(concurrent.sort()).toEqual(['accepted', 'already_accepted']);
          const acknowledged = await read(backupProbe, second('s08'), backup);
          expect(acknowledged?.urgent[0]).toMatchObject({
            status: 'acknowledged',
            currentHolder: first.parties.admin,
            disposition: null,
            recoveryNextAt: null,
          });
          expect(await observe(240, { initial: false })).toEqual({ newlyPrepared: null, claim: null });
          expect(wireRows()).toHaveLength(2);
          trace({
            checkpoint: 'independent_ack',
            operatorPid: await operator.pid,
            backupPid: await backupProbe.pid,
            nobody,
            concurrent,
            acknowledged,
          });
        }
        const restart = spawn();
        const drain = await restart.request({
          ...args(second('s09')),
          kind: 'work',
          drain: true,
          captureWire: true,
        });
        const { row: stillRefused } = await queuePass(second('s09'), refusingPush);
        expect(stillRefused).toMatchObject({
          id: queued!.id,
          status: 'pending',
          attempts: 2,
          runAt: at(second('s09') + 60),
          lastError: 'Error: the night visit alert reached nobody',
        });
        expect(pushAttempts).toBe(2);
        expect(refusingPush.sent).toEqual([]);
        expect(await alerted()).toEqual([]);
        const beforeReorder = await read(restart, second('s10'), backup);
        const oldOffer = { visitId: nightVisit.id, offeredTo: field[0]! };
        const lateOfferExpiry = await scope((ctx) => runNightTick(ctx, oldOffer, at(second('s10'))));
        const restarted = await read(restart, second('s10'), backup);
        expect(lateOfferExpiry).toBe('stale');
        expect(restarted).toEqual(beforeReorder);
        trace({
          checkpoint: 'restarted_normal_consumer',
          oldPid: normalPid,
          newPid: await restart.pid,
          drain,
          stillRefused,
          oldOffer,
          lateOfferExpiry,
          beforeReorder,
          restarted,
          fixtureSourceClose: 'unrun, no native sequence-3 close command',
        });
        expect(restarted?.urgent[0]).toMatchObject({
          accountableRole: 'duty',
          originalDueAt: originalDueAt.toISOString(),
          humanAck: null,
          recoveryAck: nobodyAccepts ? null : { holderId: first.parties.admin },
          disposition: null,
        });
        const ended = await tick(officeVisit, 600);
        const expired = await read(restart, 601, backup);
        const delayedCopies = [await tick(officeVisit, 601), await tick(nightVisit, 602)];
        expect(ended).toBe('ended');
        expect(delayedCopies).toEqual(['stale', 'stale']);
        expect(await read(restart, 603, backup)).toEqual(expired);
        expect(provider.cardCharges()).toEqual(chargeBaseline);
        const charges = provider.cardCharges();
        trace({
          checkpoint: 'expired_visit_not_resolution',
          visit: await visitOf(),
          ended,
          expired,
          delayedCopies,
          charges,
        });
        expect(
          charges.filter((charge) => 'jobId' in charge.about && charge.about.jobId === nightVisit.visitJobId),
        ).toEqual([]);
        expect(expired?.urgent[0]).toMatchObject({
          visitState: 'off',
          humanAck: null,
          disposition: null,
          recoveryAck: nobodyAccepts ? null : { holderId: first.parties.admin },
        });
      } else {
        const pending = arm === 'pending payment';
        const attempts: object[] = [];
        const payment = pending
          ? {
              ...money,
              provider: {
                ...provider,
                cards: {
                  ...provider.cards!,
                  charge: async (request: Parameters<NonNullable<typeof provider.cards>['charge']>[0]) => {
                    attempts.push(request);
                    return { status: 'pending' as const, reference: 'synthetic-pending-night' };
                  },
                },
              },
            }
          : money;
        await expect(accept(field[1]!, 598, payment)).rejects.toMatchObject({ refusal: 'not_offered' });
        const accepted = await accept(field[0]!, 599, payment);
        const beforeTick = await read(operator, 599);
        const tick = await scope((ctx) =>
          runNightTick(ctx, { visitId: nightVisit.id, offeredTo: field[0]! }, at(600)),
        );
        const afterTick = await read(operator, 600);
        trace({
          checkpoint: 'payment_and_offer_expiry_boundary',
          accepted,
          tick,
          beforeTick,
          afterTick,
          attempts,
          providerCharges: provider.cardCharges(),
        });
        if (pending) {
          expect(accepted).toBe('waiting');
          const repeat = await accept(field[0]!, 601, payment);
          expect(repeat).toBe('waiting');
          expect(attempts).toHaveLength(1);
          expect(afterTick?.urgent[0]).toMatchObject({
            status: 'unacknowledged',
            visitState: 'offered',
            fieldAck: null,
            disposition: null,
          });
          const checkout = await scope((ctx) =>
            ctx.tx
              .select({
                status: schema.checkouts.status,
                providerReference: schema.checkouts.providerReference,
              })
              .from(schema.checkouts)
              .where(
                and(
                  eq(schema.checkouts.businessId, first.businessId),
                  eq(schema.checkouts.jobId, nightVisit.visitJobId),
                ),
              ),
          );
          expect(checkout).toEqual([{ status: 'open', providerReference: 'synthetic-pending-night' }]);
          trace({
            checkpoint: 'pending_payment_not_a_second_attempt_or_an_outcome',
            repeat,
            attempts,
            checkout,
          });
          return;
        }
        expect(accepted).toBe('accepted');
        expect(afterTick?.urgent[0]).toMatchObject({
          currentHolder: field[0],
          disposition: null,
          visitState: 'accepted',
        });
        const photoIds: string[] = [];
        await scope((ctx) =>
          reachNightVisit(ctx, { visitJobId: nightVisit.visitJobId, partyId: field[0]! }, at(620)),
        );
        const complete = (partyId: string) =>
          scope((ctx) => makeNightVisitSafe(ctx, { visitJobId: nightVisit.visitJobId, partyId }, at(660)));
        await expect(complete(field[1]!)).rejects.toMatchObject({ refusal: 'not_found' });
        await expect(complete(field[0]!)).rejects.toMatchObject({ refusal: 'photos_needed' });
        await scope(async (ctx) => {
          for (const kind of ['before', 'after'] as const) {
            const id = randomUUID();
            photoIds.push(id);
            await ctx.tx.insert(schema.documents).values({
              id,
              businessId: first.businessId,
              kind,
              storageKey: `night-visit-test/${id}.jpg`,
              durability: 'stored',
              retentionClass: 'job_record',
              jobId: nightVisit.visitJobId,
              partyId: field[0],
            });
            await appendEvent(ctx, {
              type: 'document.recorded',
              actor: partyActor(field[0]!),
              subjectId: id,
              payload: { kind },
              idempotencyKey: `fixture-photo:${id}`,
              jobId: nightVisit.visitJobId,
              occurredAt: at(650),
            });
          }
        });
        const before = provider.cardCharges();
        await complete(field[0]!);
        await complete(field[0]!);
        const fresh = spawn();
        const disposition = await read(fresh, 661);
        const after = provider.cardCharges();
        const repairCheckout = await scope((ctx) =>
          ctx.tx
            .select({ id: schema.checkouts.id })
            .from(schema.checkouts)
            .where(
              and(eq(schema.checkouts.businessId, first.businessId), eq(schema.checkouts.jobId, repairId)),
            ),
        );
        trace({
          checkpoint: 'qualified_owner_disposition',
          refusals: ['not_found', 'photos_needed'],
          photoIds,
          disposition,
          before,
          after,
          repairCheckout,
        });
        expect(disposition?.urgent[0]).toMatchObject({
          status: 'resolved',
          repairStage: 'enquiry',
          disposition: { kind: 'made_safe', actor: partyActor(field[0]!) },
        });
        const delayedExpiry = await scope((ctx) =>
          runNightTick(ctx, { visitId: nightVisit.id, offeredTo: field[0]! }, at(662)),
        );
        const afterDelayedExpiry = await read(fresh, 663);
        expect(delayedExpiry).toBe('stale');
        expect(afterDelayedExpiry).toEqual(disposition);
        trace({
          checkpoint: 'qualified_disposition_survives_old_offer_expiry',
          delayedExpiry,
          afterDelayedExpiry,
        });
        expect(repairCheckout).toEqual([]);
        expect(after).toEqual(before);
        expect(
          after.filter((charge) => 'jobId' in charge.about && charge.about.jobId === nightVisit.visitJobId),
        ).toHaveLength(1);
      }
    } finally {
      try {
        await Promise.all(children.map((child) => child.close()));
      } finally {
        try {
          await pg.close();
        } finally {
          if (scratch) rmSync(scratch, { recursive: true, force: true });
        }
      }
    }
  },
  120_000,
);
