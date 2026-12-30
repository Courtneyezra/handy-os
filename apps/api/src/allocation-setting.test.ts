/**
 * The founder's strategy switch for who gets a booked day (HAO-876, Part 1; the plan card's answer
 * "strategy preview and rollback in the founder's settings"): changed only through its preview, with
 * Ben's co-sign, and `as_built` is the way back.
 */
import { systemActor, ALLOCATION_STRATEGY_NAMES } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses, type TestDatabase } from '@handy-os/db/testing';
import { ALLOCATION_STRATEGIES } from '@handy-os/domain';
import { readAllocationSettings } from '@handy-os/orchestration';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cosignerOf,
  currentEdit,
  decideProposal,
  previewSettingEdit,
  saveSettingEdit,
} from './founder-setting-edits';
import { founderSettings } from './views/founder-settings';

let t: TestDatabase;
let business: Awaited<ReturnType<typeof seedTestBusinesses>>['first'];
const by = systemActor('test');
const ben = systemActor('ben');
const cosign = (scope: Parameters<typeof decideProposal>[0], proposalId: string | null) =>
  decideProposal(scope, proposalId!, { decision: 'approve', by: ben, mayCosign: () => true });

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 300_000);
afterAll(() => t?.close());

describe('the strategy switch', () => {
  it('names the strategies the day packer orders by', () => {
    expect([...ALLOCATION_STRATEGY_NAMES]).toEqual([...ALLOCATION_STRATEGIES]);
  });

  it('is off, and Ben co-signs a change', async () => {
    expect(cosignerOf('allocation')).not.toBeNull();
    await withBusiness(t.db, business, async (scope) => {
      expect((await readAllocationSettings(scope)).strategy).toBe('as_built');
      const view = (
        await founderSettings(scope, { actor: 'system:test', mayCosign: () => false, may: () => false })
      ).groups
        .flatMap((g) => g.settings)
        .find((s) => s.id === 'allocation');
      expect(view?.summary).toMatch(/^Off:/);
      // Intent: HAO-1369 "show the real hand-back rule": off, everyone hears at once and the week's bar applies,
      // whatever head start and late hand-back value are saved.
      expect(view?.facts).toContainEqual({
        label: 'A hand-back inside 48 hours',
        value: 'bars him for 7 days',
      });
      expect(view?.facts?.find((f) => f.label === 'Head start on the Feed')?.value).toMatch(
        /^Everyone at once while off/,
      );
    });
  });

  it('switches on only with its own preview, and as_built brings the old rules back', async () => {
    await withBusiness(t.db, business, async (scope) => {
      const on = { strategy: 'full_days', headStartMinutes: 10, lateHandback: 'last_in_line' } as const;
      const preview = await previewSettingEdit(scope, 'allocation', on);
      // Switching on changes what is in force even though both saved values stay as they are.
      expect(preview.changes).toEqual([
        { label: 'Who gets a booked day', before: 'as_built', after: 'full_days' },
        { label: 'Head start on the Feed', before: 'everyone at once', after: '10 min' },
        { label: 'A hand-back inside 48 hours', before: 'bars him', after: 'last in line' },
      ]);
      await expect(
        saveSettingEdit(scope, 'allocation', { edit: on, previewKey: 'not-the-preview', by }),
      ).rejects.toThrow();
      expect((await readAllocationSettings(scope)).strategy).toBe('as_built');
      const asked = await saveSettingEdit(scope, 'allocation', {
        edit: on,
        previewKey: preview.previewKey,
        by,
      });
      // It waits for Ben's co-sign: nothing is live yet.
      expect((await readAllocationSettings(scope)).strategy).toBe('as_built');
      expect(await cosign(scope, asked.proposalId)).toBe('approved');
      expect((await readAllocationSettings(scope)).strategy).toBe('full_days');

      const back = { ...on, strategy: 'as_built' } as const;
      const undo = await previewSettingEdit(scope, 'allocation', back);
      expect(undo.notes.join(' ')).toMatch(/way back/);
      // Intent: HAO-1369 show-the-real-hand-back-rule: with the same head start and penalty still saved,
      // the rollback preview shows alerts returning to everyone and a late hand-back barring him again.
      expect(undo.changes).toEqual([
        { label: 'Who gets a booked day', before: 'full_days', after: 'as_built' },
        { label: 'Head start on the Feed', before: '10 min', after: 'everyone at once' },
        { label: 'A hand-back inside 48 hours', before: 'last in line', after: 'bars him' },
      ]);
      const undone = await saveSettingEdit(scope, 'allocation', {
        edit: back,
        previewKey: undo.previewKey,
        by,
      });
      expect(await cosign(scope, undone.proposalId)).toBe('approved');
      expect(await currentEdit(scope, 'allocation')).toEqual(back);
    });
  });

  it('refuses a head start or a name outside its range', async () => {
    await withBusiness(t.db, business, async (scope) => {
      await expect(
        previewSettingEdit(scope, 'allocation', {
          strategy: 'full_days',
          headStartMinutes: 500,
          lateHandback: 'bar',
        }),
      ).rejects.toThrow();
      await expect(
        previewSettingEdit(scope, 'allocation', {
          strategy: 'nearest',
          headStartMinutes: 10,
          lateHandback: 'bar',
        }),
      ).rejects.toThrow();
    });
  });
});
