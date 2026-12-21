import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { receiveMessage, setConversationControl } from '@handy-os/comms';
import { DESK_INBOUND_TOPIC, partyActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  refuseInserts,
  seedTestBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions } from '@handy-os/desk';
import { addHome, addLandlord, revokeRole } from '@handy-os/identity';
import { bookCallback, nextCallbackSlots, remindCallback } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

const digest = 'a52157a90c0512bfddc0e83c409b784eeca0862f37b4725f7fbe70560c311200';
const file = process.env.R15_MANIFEST;
const usePin = process.env.R15_ARM === 'pin';
type Step = { id: string; at_s: number; command: string; input: Record<string, unknown> };
type Fixture = { id: string; starts_at: string; initial: Record<string, unknown>; steps: Step[] };
type Observation = { id: string; at_s: number; evidence_ref: string; facts: Record<string, unknown> };
const observations: Record<string, { steps: Observation[]; provider_journal: never[] }> = {};
let t: TestDatabase | undefined;
let first: Awaited<ReturnType<typeof seedTestBusinesses>>['first'];
let second: typeof first;
let reportHome: string;
const tenantPhone = '+447700900812';

beforeEach(async () => {
  t = await createTestDatabase();
  ({ first, second } = await seedTestBusinesses(t.db));
  reportHome = await withBusiness(t.db, first, async (scope) => {
    const writing = { by: partyActor(first.parties.operator), createdFrom: 'staff' as const };
    const landlord = await addLandlord(scope, {
      ...writing,
      name: 'Owner Fixture',
      phone: '+447700900811',
      kind: 'landlord',
    });
    const home = await addHome(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      address: '812 Fixture Lane, Nottingham, NG1 3DF',
      tenants: [{ name: 'Mira Fixture', phone: tenantPhone }],
    });
    return home.propertyId;
  });
});
afterEach(async () => {
  await t?.close();
  t = undefined;
});
afterAll(() => {
  const path = process.env.R15_OBSERVATIONS;
  if (path) writeFileSync(path, JSON.stringify({ manifest_sha256: digest, cases: observations }, null, 2));
});

const iso = (value: string) => new Date(value);
const db = () => t!.db;

function fixture(id: string): Fixture {
  const bytes = readFileSync(file!);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(digest);
  const fixtures = JSON.parse(bytes.toString('utf8')) as { cases: Fixture[] };
  return fixtures.cases.find((entry) => entry.id === id)!;
}

async function inbound(
  kind: 'tenant' | 'customer',
  input: { at: Date; delivery: string; body: string; due?: Date },
) {
  const qualification =
    input.due && !usePin ? (await import('./r15-incumbent')).urgentReportQualification : null;
  return receiveMessage(
    db(),
    first,
    {
      channel: 'whatsapp',
      from: kind === 'tenant' ? tenantPhone : first.customerPhone,
      to: first.businessPhone,
      body: input.body,
      providerMessageId: input.delivery,
    },
    {
      now: () => input.at,
      ...(qualification && input.due
        ? { recordQualification: qualification({ propertyId: reportHome, originalDueAt: input.due }) }
        : {}),
    },
  );
}

async function ownerRead(at: Date, scope = first, operator = first.parties.operator) {
  if (usePin) return null;
  return (await import('./r15-incumbent')).readIncumbentObligations(db(), scope, operator, at);
}

async function legacyRead(report: { turnId: string; conversationId: string }) {
  return withBusiness(db(), first, async (scope) => {
    const cards = (await listOpenExceptions(scope)).filter(
      (row) => row.conversationId === report.conversationId,
    );
    const visits = await scope.tx
      .select({ id: schema.nightVisits.id })
      .from(schema.nightVisits)
      .where(
        and(
          eq(schema.nightVisits.businessId, first.businessId),
          eq(schema.nightVisits.propertyId, reportHome),
        ),
      );
    const [intake] = await scope.tx
      .select({ id: schema.events.id, occurredAt: schema.events.occurredAt })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, first.businessId),
          eq(schema.events.subjectId, report.turnId),
          eq(schema.events.type, 'turn.recorded'),
        ),
      );
    const [outbox] = await scope.tx
      .select({ status: schema.eventOutbox.status, attempts: schema.eventOutbox.attempts })
      .from(schema.eventOutbox)
      .where(
        and(
          eq(schema.eventOutbox.businessId, first.businessId),
          eq(schema.eventOutbox.eventId, intake!.id),
          eq(schema.eventOutbox.topic, DESK_INBOUND_TOPIC),
        ),
      );
    return { intake, outbox, cards: cards.map(({ id, reason }) => ({ id, reason })), visits };
  });
}

function trace(label: string, value: unknown) {
  console.log(`r15 ${label} ${JSON.stringify(value)}`);
}

it('reads the original callback deadline from the booking and its missed continuation', async () => {
  const at = iso('2027-04-16T09:00:00+01:00');
  const booked = await withBusiness(db(), first, async (scope) => {
    const [slot] = await nextCallbackSlots(scope, at);
    return bookCallback(scope, first.conversationId, slot!, at, first.jobId);
  });
  expect(booked.ok).toBe(true);
  if (!booked.ok) throw new Error('test callback was not booked');
  const due = iso(booked.slot.startsAt);
  const before = await ownerRead(due);
  const initialCards = await withBusiness(db(), first, listOpenExceptions);
  const initial = initialCards.find((card) => card.id === booked.exceptionId);
  expect(initial?.reason).toBe('callback_booked');
  const lookup = (read: Awaited<ReturnType<typeof ownerRead>>) =>
    read?.callbacks.find((entry) => entry.bookingId === booked.exceptionId);
  if (!usePin) expect(lookup(before)?.originalDueAt).toBe(booked.slot.startsAt);

  await withBusiness(db(), first, (scope) => remindCallback(scope, booked.exceptionId, due));
  const late = await ownerRead(due);
  const missedCards = await withBusiness(db(), first, listOpenExceptions);
  const missed = missedCards.find((card) => card.key === `call.remind:${booked.exceptionId}`);
  expect(missed?.reason).toBe('call_back_now');
  if (!usePin) {
    expect(lookup(late)).toMatchObject({
      state: 'missed',
      evidenceId: missed!.id,
      originalDueAt: booked.slot.startsAt,
    });
  }
  await inbound('customer', {
    at: new Date(due.getTime() + 1000),
    delivery: 'r15-unrelated-reply',
    body: 'Thanks for the separate booking.',
  });
  const afterReply = await ownerRead(due);
  const remaining = await withBusiness(db(), first, listOpenExceptions);
  expect(remaining.some((card) => card.id === missed?.id)).toBe(false);
  expect(lookup(afterReply)).toBeUndefined();
  trace('callback-owner', {
    original: initial,
    afterMiss: missed,
    reconstructed: { booked: lookup(before), missed: lookup(late) },
    activeAfterUnrelatedReply: remaining.some((card) => card.id === missed?.id),
  });
});

it.runIf(!usePin)(
  'does not infer urgency from identical prose or expose the report through a revoked operator read',
  async () => {
    const start = iso('2027-04-16T22:00:00+01:00');
    const due = new Date(start.getTime() + 180_000);
    const body = 'Water is still leaking from the indoor stop tap.';
    const ordinary = await inbound('tenant', { at: start, delivery: 'r15-ordinary', body });
    const qualified = await inbound('tenant', { at: start, delivery: 'r15-qualified', body, due });
    if (ordinary.outcome !== 'recorded' || qualified.outcome !== 'recorded')
      throw new Error('test intake refused');
    const prior = await ownerRead(new Date(due.getTime() - 1));
    expect(prior?.urgent).toMatchObject([{ reportId: qualified.turnId, due: false }]);
    expect(prior?.urgent.some((row) => row.reportId === ordinary.turnId)).toBe(false);
    await withBusiness(db(), first, (scope) =>
      setConversationControl(scope, {
        conversationId: qualified.conversationId,
        control: 'human',
        by: partyActor(first.parties.operator),
        at: due,
      }),
    );
    const afterHold = await ownerRead(due);
    expect(afterHold?.urgent).toMatchObject([
      { reportId: qualified.turnId, due: true, originalDueAt: due.toISOString() },
    ]);
    expect((await ownerRead(due, second, second.parties.operator))?.urgent).toEqual([]);
    const actor = partyActor(first.parties.owner);
    await withBusiness(db(), first, (scope) =>
      revokeRole(scope, { partyId: first.parties.operator, role: 'operator', by: actor }),
    );
    const revokedOperator = await ownerRead(due);
    expect(revokedOperator).toBeNull();
    expect((await ownerRead(due, first, first.parties.owner))?.urgent).toEqual(afterHold?.urgent);
    trace('urgency-provenance', {
      ordinary: ordinary.turnId,
      qualified: qualified.turnId,
      prior,
      afterHold,
      revokedOperator,
    });
  },
);

it.runIf(!usePin)('rolls back intake if its qualification fact cannot commit', async () => {
  const at = iso('2027-04-16T22:00:00+01:00');
  const input = {
    at,
    delivery: 'r15-aborted-qualification',
    body: 'Water is still leaking from the indoor stop tap.',
    due: new Date(at.getTime() + 180_000),
  };
  const allowEvent = await refuseInserts(t!, 'events', "new.type = 'turn.urgent_report_qualified'");
  try {
    await expect(inbound('tenant', input)).rejects.toThrow();
    const turns = await withBusiness(db(), first, (scope) =>
      scope.tx
        .select({ id: schema.turns.id })
        .from(schema.turns)
        .where(
          and(eq(schema.turns.businessId, first.businessId), eq(schema.turns.deliveryId, input.delivery)),
        ),
    );
    const rolledBack = await ownerRead(at);
    expect(turns).toEqual([]);
    expect(rolledBack?.urgent).toEqual([]);
    trace('qualification-store-refusal', { turns, projectedUrgent: rolledBack?.urgent });
  } finally {
    await allowEvent();
  }
  const retried = await inbound('tenant', input);
  if (retried.outcome !== 'recorded') throw new Error('test intake refused after storage returned');
  const restored = await ownerRead(at);
  expect(restored?.urgent).toMatchObject([{ reportId: retried.turnId }]);
  trace('qualification-store-restored', { turn: retried.turnId, projectedUrgent: restored?.urgent });
});

describe.runIf(Boolean(file))('partial public replays, with no worker or outbound provider mounted', () => {
  it.each(['U02-no-visit', 'F38-urgent-emitter-lost'])(
    '%s reads committed owner facts without a wake',
    async (id) => {
      const entry = fixture(id);
      const start = Date.parse(entry.starts_at);
      const steps: Observation[] = [];
      observations[id] = { steps, provider_journal: [] };
      function step(command: string) {
        return entry.steps.find((value) => value.command === command)!;
      }
      function at(value: Step) {
        return new Date(start + value.at_s * 1000);
      }
      const opening = step(id === 'U02-no-visit' ? 'intake_report' : 'record_owner_fact');
      const fault = id.startsWith('F38-');
      const delivery = String(opening.input.event ?? opening.input.evidence);
      const body = typeof opening.input.body === 'string' ? opening.input.body : '';
      const due = new Date(
        start + (fault ? Number(opening.input.next_due_s) : Number(entry.initial.original_due_s)) * 1000,
      );
      const report = await inbound('tenant', { at: at(opening), delivery, body, due });
      if (report.outcome !== 'recorded') throw new Error(`report was ${report.outcome}`);
      const { turnId, conversationId } = report;

      async function read(value: Step, record: 'opened' | 'duplicate' | 'read') {
        const legacy = await legacyRead({ turnId, conversationId });
        const state = await ownerRead(at(value));
        const reports = state?.urgent.filter((item) => item.reportId === turnId);
        const row = reports?.[0];
        expect(legacy.outbox).toEqual({ status: 'pending', attempts: 0 });
        expect(legacy.visits).toEqual([]);
        expect(legacy.cards).toEqual([]);
        if (!usePin) {
          expect(reports).toHaveLength(1);
          expect(row?.originalDueAt).toBe(due.toISOString());
        }
        if (row) expect(row.due).toBe(at(value).getTime() >= due.getTime());
        const facts: Record<string, unknown> = {};
        if (row) {
          const dueS = (Date.parse(row.originalDueAt) - start) / 1000;
          if (fault) {
            facts['/duty/current_owner'] = row.accountableRole;
            facts['/duty/original_due_s'] = dueS;
            facts['/duty/durable_count'] = reports?.length;
            if (record === 'read') facts['/duty/visible'] = true;
          } else if (record === 'opened') {
            facts['/urgent/accountable_role'] = row.accountableRole;
            facts['/urgent/original_due_s'] = dueS;
          } else if (record === 'read') {
            facts['/urgent/visible'] = true;
            facts['/urgent/original_due_s'] = dueS;
          } else {
            facts['/urgent/count_for_report'] = reports?.length;
          }
        } else if (record === 'read') {
          // Negative control: the incumbent's actual desk cards and visit reads have no such entry.
          facts[fault ? '/duty/visible' : '/urgent/visible'] = legacy.cards.length + legacy.visits.length > 0;
        }
        if (!fault && record === 'read') facts['/visit/id'] = legacy.visits[0]?.id ?? null;
        const label = `${id} ${value.id}`;
        trace(label, { at: at(value), facts, legacy, state: row });
        steps.push({ id: value.id, at_s: value.at_s, evidence_ref: `r15 ${label} in raw run log`, facts });
      }

      await read(opening, 'opened');
      if (fault) await read(step('read_due'), 'read');
      const replay = fault
        ? step('redeliver_owner_fact')
        : entry.steps.filter((value) => value.command === 'intake_report')[1]!;
      const duplicate = await inbound('tenant', { at: at(replay), delivery, body, due });
      expect(duplicate.outcome).toBe('duplicate');
      await read(replay, 'duplicate');
      if (!fault) await read(step('reopen_service_view'), 'read');
    },
  );
});
