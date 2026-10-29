import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { ExceptionsView, exceptionKey, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { listOpenExceptions, loadCaseFile, raiseLeadFlag, recordFact, saveCaseFile } from '@handy-os/desk';
import { exceptionsQueue } from './desk';

it('projects only the lead flag notes for the card turn from the erasable case file', async () => {
  const t = await createTestDatabase();
  try {
    const { first, second } = await seedTestBusinesses(t.db);
    const turnId = randomUUID();
    const otherTurnId = randomUUID();
    const notes = ['Approve dropping the boiler service', 'Decide whether to refer the gas work'];
    const by = systemActor('test');
    for (const business of [first, second]) {
      await withBusiness(t.db, business, async (scope) => {
        const stored = await loadCaseFile(scope, business.caseFileId);
        if (!stored) throw new Error('missing seed case file');
        for (const [sourceTurn, value] of [
          ...notes.map((note) => [turnId, business === first ? note : 'Other business decision']),
          [otherTurnId, 'A decision for a different turn'],
        ]) {
          expect(
            recordFact(stored.file, {
              key: 'ben_notified:lead_flag',
              value: value!,
              source: { kind: 'thread', turnId: sourceTurn! },
              by: 'scoping',
            }).ok,
          ).toBe(true);
        }
        await saveCaseFile(scope, stored, { by });
        for (const id of [turnId, otherTurnId])
          await raiseLeadFlag(scope, {
            turnId: id,
            conversationId: stored.conversationId,
            jobId: stored.jobId,
            by,
          });
      });
    }
    const read = () =>
      withBusiness(t.db, first, async (scope) =>
        ExceptionsView.parse(await exceptionsQueue(scope, new Date())),
      );
    const view = await read();
    const card = view.items.find((item) => item.id === exceptionKey.leadFlag(turnId));
    expect(card).toMatchObject({ kind: 'held', reason: 'lead_flag', leadFlagNotes: notes });
    expect(view.items.find((item) => item.id === exceptionKey.leadFlag(otherTurnId))).toMatchObject({
      leadFlagNotes: ['A decision for a different turn'],
    });
    await withBusiness(t.db, first, async (scope) => {
      const rows = await listOpenExceptions(scope);
      expect(rows.find((row) => row.key === exceptionKey.leadFlag(turnId))?.context).toEqual({});
      const stored = (await loadCaseFile(scope, first.caseFileId))!;
      stored.file.facts = stored.file.facts.filter((fact) => fact.key !== 'ben_notified:lead_flag');
      await saveCaseFile(scope, stored, { by });
    });
    const payloads = await t.admin<{ payload: unknown }>(
      'select payload from events where business_id = $1',
      [first.businessId],
    );
    for (const note of notes) expect(JSON.stringify(payloads)).not.toContain(note);
    expect((await read()).items.find((item) => item.id === exceptionKey.leadFlag(turnId))).not.toHaveProperty(
      'leadFlagNotes',
    );
  } finally {
    await t.close();
  }
});
