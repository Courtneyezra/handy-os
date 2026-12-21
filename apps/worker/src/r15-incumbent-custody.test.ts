import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { receiveMessage } from '@handy-os/comms';
import { DESK_INBOUND_TOPIC, partyActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { realPostgres, seedTestBusinesses, type SeededBusiness } from '@handy-os/db/testing';
import { addHome, addLandlord, linkLogin, revokeRole } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { urgentReportQualification, type readIncumbentObligations } from './r15-incumbent';
import type { CustodyProbeRequest } from './r15-incumbent-custody-process';

const digest = 'a52157a90c0512bfddc0e83c409b784eeca0862f37b4725f7fbe70560c311200';
const manifest = process.env.R15_MANIFEST;
const output = process.env.R15_EVIDENCE;
const run = process.env.R15_RUN ?? 'custody-v2';
const phone = '+447700900812';
const workerFile = fileURLToPath(new URL('./r15-incumbent-custody-process.ts', import.meta.url));
const backup = 'synthetic-incumbent-backup';

type Case = {
  id: string;
  starts_at: string;
  initial: { original_due_s: number };
  steps: { id: string; at_s: number; input: { event: string; body: string } }[];
};
type View = Awaited<ReturnType<typeof readIncumbentObligations>>;
type Duty = NonNullable<View>['urgent'][number];
type ProbeInput<T = CustodyProbeRequest> = T extends CustodyProbeRequest ? Omit<T, 'requestId'> : never;
type Reply = { requestId: number; result: unknown; error?: string };

function frozen() {
  const bytes = readFileSync(manifest!);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(digest);
  const cases = (JSON.parse(bytes.toString()) as { cases: Case[] }).cases;
  const fixture = cases.find((row) => row.id === 'U02-no-visit');
  if (!fixture) throw new Error('Frozen U02 case is missing');
  return fixture;
}

function startProbe() {
  const child = fork(workerFile, {
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  const exit = once(child, 'exit');
  let sequence = 0;
  async function response<T>(requestId: number, send?: () => void): Promise<T> {
    const controller = new AbortController();
    const receive = (resolve: (reply: Reply) => void) => {
      child.on('message', onMessage);
      controller.signal.addEventListener('abort', () => child.off('message', onMessage), { once: true });
      function onMessage(reply: Reply) {
        if (reply.requestId === requestId) resolve(reply);
      }
    };
    try {
      const answer = new Promise<Reply>(receive);
      send?.();
      const reply = await Promise.race([
        answer,
        exit.then(([code, signal]) => {
          throw new Error(`probe exited before replying (${code ?? signal})`);
        }),
      ]);
      if (reply.error) throw new Error(reply.error);
      return reply.result as T;
    } finally {
      controller.abort();
    }
  }
  return {
    pid: response<number>(0),
    request<T>(input: ProbeInput) {
      const requestId = ++sequence;
      return response<T>(requestId, () => child.send({ ...input, requestId }));
    },
    async stop() {
      child.kill('SIGTERM');
      return exit;
    },
    async close() {
      if (child.connected) child.disconnect();
      await exit;
    },
  };
}

it.runIf(Boolean(manifest && output)).each(['recovers backup', 'nobody accepts'] as const)(
  'incumbent persisted no-visit duty: %s',
  async (branch) => {
    const fixture = frozen();
    const step = (id: string) => fixture.steps.find((row) => row.id === id)!;
    const input = step('s01').input;
    const now = (second: number) => new Date(Date.parse(fixture.starts_at) + second * 1000);
    const due = fixture.initial.original_due_s;
    const secondOf = (value: string) => (Date.parse(value) - now(0).getTime()) / 1000;
    const log = join(output!, `${run}-${branch.replaceAll(' ', '-')}.ndjson`);
    const trace = (value: object) => appendFileSync(log, `${JSON.stringify(value)}\n`);
    const pg = await realPostgres();
    const children: ReturnType<typeof startProbe>[] = [];
    const spawn = () => {
      const child = startProbe();
      children.push(child);
      return child;
    };
    try {
      const normal = spawn();
      const normalPid = await normal.pid;
      const { first, second } = await seedTestBusinesses(pg.db);
      const home = (business: SeededBusiness) =>
        withBusiness(pg.db, business, async (scope) => {
          const by = partyActor(business.parties.owner);
          const writer = { by, createdFrom: 'staff' as const };
          const landlord = await addLandlord(scope, {
            ...writer,
            name: 'Owner Fixture',
            phone: '+447700900811',
            kind: 'landlord',
          });
          const address =
            business === first
              ? '812 Fixture Lane, Nottingham, NG1 3DF'
              : '815 Fixture Lane, Nottingham, NG1 3DF';
          return (
            await addHome(scope, {
              ...writer,
              landlordId: landlord.landlordId,
              address,
              tenants: [{ name: 'Mira Fixture', phone }],
            })
          ).propertyId;
        });
      const property = await home(first);
      await withBusiness(pg.db, first, (scope) =>
        linkLogin(
          scope,
          {
            partyId: first.parties.admin,
            provider: 'clerk',
            subject: backup,
            by: partyActor(first.parties.owner),
          },
          now(0),
        ),
      );
      const intake = (business: SeededBusiness, propertyId: string, sec: number) =>
        receiveMessage(
          pg.db,
          business,
          {
            channel: 'whatsapp',
            from: phone,
            to: business.businessPhone,
            body: input.body,
            providerMessageId: input.event,
          },
          {
            now: () => now(sec),
            recordQualification:
              process.env.R15_INTEGRATION_ARM === 'without-hook'
                ? undefined
                : urgentReportQualification({ propertyId, originalDueAt: now(due) }),
          },
        );
      const inbound = await intake(first, property, step('s01').at_s);
      if (inbound.outcome !== 'recorded') throw new Error(`Report not persisted: ${inbound.outcome}`);
      const request = (business: SeededBusiness, sec: number) => ({
        url: pg.url,
        businessId: business.businessId,
        at: now(sec).toISOString(),
      });
      const session = (subject: string, expires = due + 600) => ({
        credential: 'synthetic-session',
        subject,
        expiresAt: now(expires).toISOString(),
      });
      const read = (probe: typeof normal, business: SeededBusiness, sec: number, subject: string) =>
        probe.request<View>({ ...request(business, sec), kind: 'read', session: session(subject) });
      const accept = (
        probe: typeof normal,
        business: SeededBusiness,
        sec: number,
        subject: string,
        duty: Duty,
        mode: 'primary' | 'backup',
        expires?: number,
      ) =>
        probe.request<string>({
          ...request(business, sec),
          kind: 'accept',
          session: session(subject, expires),
          duty: {
            reportId: duty.reportId,
            qualificationId: duty.evidenceId,
            mode,
          },
        });
      const primary = first.operatorLogin.subject;
      const outboxFilter = and(
        eq(schema.events.businessId, first.businessId),
        eq(schema.events.subjectId, inbound.turnId),
        eq(schema.eventOutbox.topic, DESK_INBOUND_TOPIC),
      );
      const outbox = (scope: BusinessScope) =>
        scope.tx
          .select({
            status: schema.eventOutbox.status,
            attempts: schema.eventOutbox.attempts,
            claim: schema.eventOutbox.claimToken,
            availableAt: schema.eventOutbox.availableAt,
          })
          .from(schema.events)
          .innerJoin(
            schema.eventOutbox,
            and(
              eq(schema.eventOutbox.businessId, schema.events.businessId),
              eq(schema.eventOutbox.eventId, schema.events.id),
            ),
          )
          .where(outboxFilter);
      const snapshot = () =>
        withBusiness(pg.db, first, async (scope) => {
          const queue = await outbox(scope);
          const visits = await scope.tx
            .select({ id: schema.nightVisits.id })
            .from(schema.nightVisits)
            .where(
              and(
                eq(schema.nightVisits.businessId, first.businessId),
                eq(schema.nightVisits.propertyId, property),
              ),
            );
          const events = await scope.tx
            .select({ type: schema.events.type, payload: schema.events.payload, actor: schema.events.actor })
            .from(schema.events)
            .where(
              and(
                eq(schema.events.businessId, first.businessId),
                eq(schema.events.subjectId, inbound.turnId),
              ),
            );
          return { queue, visits, events };
        });
      const pending = { status: 'pending', attempts: 0, claim: null, availableAt: now(step('s01').at_s) };
      const committed = await snapshot();
      expect(committed.queue).toEqual([pending]);
      expect(committed.visits).toEqual([]);
      trace({ checkpoint: 'intake_commit', inbound, committed });

      // Hold only the committed outbox row so the real claim query skips this report at the fault cut.
      await withBusiness(pg.db, first, async (scope) => {
        expect(await outbox(scope).for('update', { of: schema.eventOutbox })).toEqual([pending]);
        const pass = await normal.request({ ...request(first, 1), kind: 'work', keepRunning: true });
        const [code, signal] = await normal.stop();
        trace({ checkpoint: 'normal_worker_stopped', normalPid, code, signal, pass });
        expect(pass).toEqual({ pass: { turns: [] }, outbound: 0, modelCalls: 0 });
        expect([code, signal]).toEqual([null, 'SIGTERM']);
      });
      const retried = await intake(first, property, step('s03').at_s);
      expect(retried.outcome).toBe('duplicate');
      const fresh = spawn();
      const freshPid = await fresh.pid;
      expect(freshPid).not.toBe(normalPid);
      const afterDuplicate = await read(fresh, first, step('s03').at_s, primary);
      trace({ checkpoint: 'duplicate_read', retried, afterDuplicate });
      const reopened = await read(fresh, first, step('s04').at_s, primary);
      const state = await snapshot();
      trace({ checkpoint: 'fresh_operator', freshPid, retried, reopened, state });
      expect(state.queue).toEqual([pending]);
      expect(state.visits).toEqual([]);
      expect(reopened?.urgent).toMatchObject([
        {
          incidentId: inbound.turnId,
          reportId: inbound.turnId,
          propertyId: property,
          accountableRole: 'duty',
          originalDueAt: now(due).toISOString(),
          nextDueAt: now(due).toISOString(),
          status: 'unacknowledged',
          humanAck: null,
          currentHolder: null,
          disposition: null,
          nextAction: 'accept_primary',
        },
      ]);
      expect(committed.events.filter((row) => row.type === 'turn.urgent_report_qualified')).toMatchObject([
        { payload: { accountableRole: 'duty', originalDueAt: now(due).toISOString() } },
      ]);
      const [duty] = reopened!.urgent;
      expect(afterDuplicate?.urgent.map((row) => row.evidenceId)).toEqual([duty!.evidenceId]);
      const [offer] = (await read(fresh, first, due, backup))!.urgent;
      expect(offer).toMatchObject({
        status: 'unacknowledged',
        currentHolder: null,
        humanAck: null,
        nextAction: 'accept_backup',
        nextDueAt: duty!.originalDueAt,
      });
      const stale = await accept(fresh, first, due, primary, duty!, 'primary');
      const beforeDue = await accept(fresh, first, due - 1, backup, offer!, 'backup');
      expect(stale).toBe('stale');
      expect(beforeDue).toBe('stale');
      trace({ checkpoint: 'original_deadline', offer, stale, beforeDue });
      if (branch === 'recovers backup') {
        const backupProbe = spawn();
        const backupPid = await backupProbe.pid;
        const revocation = await withBusiness(pg.db, first, (scope) =>
          revokeRole(
            scope,
            {
              partyId: first.parties.operator,
              role: 'operator',
              by: partyActor(first.parties.owner),
            },
            now(due),
          ),
        );
        const revoked = await accept(fresh, first, due + 1, primary, offer!, 'backup');
        const expired = await accept(fresh, first, due + 1, backup, offer!, 'backup', due + 1);
        expect(revocation.revoked).toBe(true);
        expect(revoked).toBe('forbidden');
        expect(expired).toBe('forbidden');
        expect(await read(fresh, first, due + 1, primary)).toBeNull();
        expect((await read(fresh, second, due + 1, second.operatorLogin.subject))?.urgent).toEqual([]);
        expect(await accept(fresh, second, due + 1, second.operatorLogin.subject, offer!, 'backup')).toBe(
          'not_found',
        );
        const ack = await Promise.all([
          accept(backupProbe, first, due + 2, backup, offer!, 'backup'),
          accept(fresh, first, due + 2, backup, offer!, 'backup'),
        ]);
        expect(ack.sort()).toEqual(['accepted', 'already_accepted']);
        const accepted = await snapshot();
        expect(accepted.events.filter((row) => row.type === 'turn.urgent_custody_accepted')).toMatchObject([
          {
            actor: partyActor(first.parties.admin),
            payload: { qualificationId: duty!.evidenceId, holderId: first.parties.admin, mode: 'backup' },
          },
        ]);
        trace({
          checkpoint: 'independent_acknowledgement',
          backupPid,
          revoked,
          expired,
          crossBusiness: 'not_found',
          ack,
          accepted,
        });
        const other = await intake(second, await home(second), 0);
        if (other.outcome !== 'recorded') throw new Error(`Second business intake: ${other.outcome}`);
        const [otherDuty] = (await read(fresh, second, 2, second.operatorLogin.subject))!.urgent;
        expect(otherDuty?.reportId).toBe(other.turnId);
        const ordinary = await accept(fresh, second, 2, second.operatorLogin.subject, otherDuty!, 'primary');
        expect(ordinary).toBe('accepted');
        const ordinaryView = await read(fresh, second, 3, second.operatorLogin.subject);
        expect(ordinaryView?.urgent).toMatchObject([
          {
            status: 'acknowledged',
            currentHolder: second.parties.operator,
            humanAck: { mode: 'primary' },
            disposition: null,
          },
        ]);
        trace({ checkpoint: 'ordinary_primary_in_second_business', ordinary, ordinaryView });

        const obs = {
          manifest_sha256: digest,
          cases: {
            [fixture.id]: {
              steps: [
                {
                  id: 's03',
                  at_s: step('s03').at_s,
                  evidence_ref: `${log}#duplicate_read`,
                  facts: { '/urgent/count_for_report': afterDuplicate!.urgent.length },
                },
                {
                  id: 's04',
                  at_s: step('s04').at_s,
                  evidence_ref: `${log}#fresh_operator`,
                  facts: {
                    '/urgent/visible': Boolean(duty),
                    '/urgent/original_due_s': secondOf(duty!.originalDueAt),
                    '/urgent/disposition': duty!.disposition,
                    '/urgent/human_ack': duty!.humanAck,
                    '/urgent/status': duty!.status,
                    '/urgent/next_due_s': secondOf(duty!.nextDueAt!),
                    '/visit/id': state.visits[0]?.id ?? null,
                  },
                },
              ],
              provider_journal: [],
              provider_capture_complete: false,
              domain_writes_evidence_ref: log,
            },
          },
        };
        writeFileSync(join(output!, `${run}-public-observations.json`), JSON.stringify(obs, null, 2));
      }

      await fresh.close();
      const restart = spawn();
      expect(await restart.pid).not.toBe(normalPid);
      const drain = await restart.request({ ...request(first, due + 50), kind: 'work', drain: true });
      expect(drain).toEqual({ pass: { turns: [] }, outbound: 0, modelCalls: 0 });
      const after = await read(restart, first, due + 51, backup);
      const restarted = await snapshot();
      expect(restarted.queue).toEqual([{ ...pending, availableAt: now(due + 50) }]);
      expect(restarted.visits).toEqual([]);
      expect(after?.urgent).toMatchObject([
        {
          evidenceId: duty!.evidenceId,
          originalDueAt: duty!.originalDueAt,
          disposition: null,
          ...(branch === 'recovers backup'
            ? {
                status: 'acknowledged',
                currentHolder: first.parties.admin,
                humanAck: { mode: 'backup' },
                nextAction: 'verify_outcome',
              }
            : {
                status: 'unacknowledged',
                currentHolder: null,
                humanAck: null,
                nextAction: 'accept_backup',
                nextDueAt: duty!.originalDueAt,
              }),
        },
      ]);
      trace({ checkpoint: 'restart', workerPid: await restart.pid, drain, after, restarted });
    } finally {
      try {
        await Promise.all(children.map((child) => child.close()));
      } finally {
        await pg.close();
      }
    }
  },
  120_000,
);
