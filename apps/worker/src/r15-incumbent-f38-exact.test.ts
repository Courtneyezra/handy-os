import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeModelClient } from '@handy-os/agents/testing';
import { receiveMessage } from '@handy-os/comms';
import { DESK_INBOUND_TOPIC, partyActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import { realPostgres, seedTestBusinesses } from '@handy-os/db/testing';
import { addHome, addLandlord } from '@handy-os/identity';
import { joinedPlan } from '@handy-os/money/testing';
import { nightMakeSafePlan } from '@handy-os/orchestration';
import { and, eq } from 'drizzle-orm';
import { afterAll, expect, it } from 'vitest';
import { startProbe } from './r15-incumbent-custody-probe';
import { qualifyIncumbentNightReport, type readIncumbentObligations } from './r15-incumbent';

const digest = 'a52157a90c0512bfddc0e83c409b784eeca0862f37b4725f7fbe70560c311200';
const manifest = process.env.R15_MANIFEST;
const output = process.env.R15_EVIDENCE;
const run = process.env.R15_RUN ?? 'f38-exact';
const ids = [
  'F38-urgent-emitter-lost',
  'F38-urgent-worker-and-primary-loss',
  'F38-urgent-no-acknowledgement',
  'F38-urgent-observer-read-blocked',
] as const;

type Source = { evidence: string; sequence: number; next_due_s: number; action_key: string; trigger: string };
type Fixture = {
  id: string;
  starts_at: string;
  initial: { journey?: { visit: string; qualifying_class: string }; fault_source?: Source };
  steps: { id: string; command: string; at_s: number; input: Record<string, unknown> }[];
};
type Observed = {
  steps: { id: string; at_s: number; facts: Record<string, unknown>; evidence_ref: string }[];
  provider_journal: never[];
  provider_capture_complete: false;
  domain_writes_evidence_ref: string;
};
const observations: Record<string, Observed> = {};

it.runIf(Boolean(manifest && output)).each(ids)(
  '%s: attempt the frozen daytime source and read through the real owners',
  async (id) => {
    const bytes = readFileSync(manifest!);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(digest);
    const { cases } = JSON.parse(bytes.toString()) as { cases: Fixture[] };
    const fixture = cases.find((row) => row.id === id)!;
    const recorded = fixture.steps.find((row) => row.command === 'record_owner_fact')!;
    const readDue = fixture.steps.find((row) => row.command === 'read_due')!;
    const stale = fixture.steps.find((row) => row.command === 'deliver_stale_owner_transition')!;
    const message = cases.find((row) => row.id === 'U02-no-visit')?.steps[0]?.input.body;
    const { fault_source: source, journey } = fixture.initial;
    if (!source || !journey || typeof message !== 'string')
      throw new Error(`Missing urgent fixture source: ${id}`);
    expect(journey.qualifying_class).toBe('night_make_safe');
    expect(recorded.input).toEqual(source);
    expect(stale.input).toMatchObject({ sequence: 3, event: 'stale-close', occurred_at_s: -1 });
    const at = (second: number) => new Date(Date.parse(fixture.starts_at) + second * 1000);
    const evidence = join(output!, `${run}-${id}.json`);
    const comparison: Observed = {
      steps: [],
      provider_journal: [],
      provider_capture_complete: false,
      domain_writes_evidence_ref: evidence,
    };
    observations[id] = comparison;
    const trace: object[] = [];
    const pg = await realPostgres();
    const operator = startProbe();
    try {
      const operatorPid = await operator.pid;
      const { first } = await seedTestBusinesses(pg.db);
      const scope = <T>(read: Parameters<typeof withBusiness<T>>[2]) => withBusiness(pg.db, first, read);
      const by = partyActor(first.parties.owner);
      const phone = '+447700900812';
      const home = await scope(async (ctx) => {
        const writer = { createdFrom: 'staff' as const, by };
        const { landlordId, partyId } = await addLandlord(ctx, {
          ...writer,
          name: 'Owner Fixture',
          phone: '+447700900811',
          kind: 'landlord',
        });
        const { propertyId } = await addHome(ctx, {
          ...writer,
          landlordId,
          address: '812 Fixture Lane, Nottingham, NG1 3DF',
          tenants: [{ name: 'Mira Fixture', phone }],
        });
        return { landlordId, partyId, propertyId };
      });
      const { provider } = await joinedPlan(pg.db, first, {
        landlordId: home.landlordId,
        propertyIds: [home.propertyId],
        at: at(-3 * 3600),
      });
      const planAt = (time: Date) =>
        scope((ctx) =>
          nightMakeSafePlan(ctx, { customerPartyId: home.partyId, propertyId: home.propertyId }, time),
        );
      const nightControl = await planAt(at(-3 * 3600 + 1));
      const daytime = await planAt(at(recorded.at_s));
      trace.push({ checkpoint: 'native_plan_gate', nightControl: Boolean(nightControl), daytime });
      expect(nightControl).not.toBeNull();
      expect(daytime).toBeNull();
      const client = new FakeModelClient({
        router: () => ({
          intent: 'new_enquiry',
          case_id: null,
          urgency: 'none',
          confidence: 0.96,
          entities: { job: 'Stop tap', location: null, when: null },
          danger: 'water',
        }),
      });
      const chargesBefore = provider.cardCharges();
      const report = await receiveMessage(
        pg.db,
        first,
        {
          channel: 'whatsapp',
          from: phone,
          to: first.businessPhone,
          body: message,
          providerMessageId: `f38-daytime:${source.evidence}`,
        },
        {
          now: () => at(recorded.at_s),
          recordQualification: qualifyIncumbentNightReport({
            client,
            originalDueAt: at(source.next_due_s),
            recovery: {
              key: source.action_key,
              dueAt: at(source.next_due_s),
              sourceRevision: source.sequence,
            },
          }),
        },
      );
      if (report.outcome !== 'recorded') throw new Error(`daytime intake: ${report.outcome}`);
      const { events, eventOutbox } = schema;
      const rows = await scope((ctx) =>
        ctx.tx
          .select({ type: events.type, occurredAt: events.occurredAt })
          .from(events)
          .where(and(eq(events.businessId, first.businessId), eq(events.subjectId, report.turnId))),
      );
      const pending = await scope((ctx) =>
        ctx.tx
          .select({ status: eventOutbox.status, attempts: eventOutbox.attempts })
          .from(events)
          .innerJoin(
            eventOutbox,
            and(eq(eventOutbox.businessId, events.businessId), eq(eventOutbox.eventId, events.id)),
          )
          .where(
            and(
              eq(events.businessId, first.businessId),
              eq(events.subjectId, report.turnId),
              eq(eventOutbox.topic, DESK_INBOUND_TOPIC),
            ),
          ),
      );
      const read = (seconds: number) =>
        operator.request<Awaited<ReturnType<typeof readIncumbentObligations>>>({
          kind: 'read',
          at: at(seconds).toISOString(),
          url: pg.url,
          businessId: first.businessId,
          session: {
            credential: 'fixture',
            subject: first.operatorLogin.subject,
            expiresAt: at(7200).toISOString(),
          },
        });
      const dayView = await read(recorded.at_s);
      const dueView = await read(readDue.at_s);
      const observed = (step: typeof recorded, facts: Record<string, unknown>, raw: object) => {
        trace.push({ id: step.id, at: at(step.at_s), facts, ...raw });
        comparison.steps.push({
          id: step.id,
          at_s: step.at_s,
          facts,
          evidence_ref: `${evidence}#${step.id}`,
        });
      };
      observed(
        recorded,
        { '/duty/durable_count': dayView?.urgent.length },
        {
          input: recorded.input,
          adapter:
            'Real Comms intake and scripted water classification. The F38 owner fact carries no message body; U02 is the diagnostic input, not a frozen F38 message. No earlier report or visit was created.',
          missingInterface:
            'No native record_owner_fact command to establish a qualified daytime source and bind the frozen standing visit.',
          missingPrerequisite: journey.visit,
          report,
          modelCalls: client.calls.map(({ role }) => role),
          rows,
          pending,
          view: dayView,
        },
      );
      observed(
        readDue,
        { '/duty/durable_count': dueView?.urgent.length, '/duty/visible': Boolean(dueView?.urgent.length) },
        {
          operatorPid,
          view: dueView,
        },
      );
      trace.push({
        checkpoint: 'no_substituted_transition',
        input: stale,
        missingInterface:
          'No source-revision close consumer accepts subject, sequence, event and occurred_at_s. runNightTick takes visitId and offeredTo, not a source transition; no expiry was substituted.',
        cutpoint:
          'Desk is not running. appendEvent schedules pg_notify inside the owner transaction; this does not prove a separate post-commit emitter drop.',
        remaining: fixture.steps
          .filter(({ id }) => !comparison.steps.some((step) => step.id === id))
          .map(({ id, command }) => ({ id, command })),
        chargesBefore,
        chargesAfter: provider.cardCharges(),
      });
      expect(rows.map(({ type }) => type)).toContain('turn.recorded');
      expect(rows.map(({ type }) => type)).not.toContain('turn.urgent_report_qualified');
      expect(client.calls).toHaveLength(1);
      expect(pending).toEqual([{ status: 'pending', attempts: 0 }]);
      expect(dayView?.urgent).toEqual([]);
      expect(dueView?.urgent).toEqual([]);
      expect(provider.cardCharges()).toEqual(chargesBefore);
    } finally {
      try {
        writeFileSync(evidence, JSON.stringify(trace, null, 2), { flag: 'wx' });
        await operator.close();
      } finally {
        await pg.close();
      }
    }
  },
  120_000,
);

afterAll(() => {
  if (!manifest || !output || !Object.keys(observations).length) return;
  writeFileSync(
    join(output, `${run}-exact-observations.json`),
    JSON.stringify({ manifest_sha256: digest, cases: observations }, null, 2),
    { flag: 'wx' },
  );
});
