/** The comms settings' checked setters: what each stores, what each refuses, and the history it keeps. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APPROVED_TEMPLATES, APPROVED_TEMPLATE_SETTING, systemActor } from '@handy-os/contracts';
import { readSettingHistory, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadCallSettings } from './call-settings';
import { originOf } from './handyman-notice';
import { setMaskedNumber } from './masked-numbers';
import {
  CallSettingError,
  CommsSettingError,
  setApprovedTemplates,
  setCallSetting,
  setPublicOrigin,
  setSenderSwitch,
} from './settings';

const BY = systemActor('test');
const SID = (digit: string) => `HX${digit.repeat(32)}`;

describe("comms's checked setters", () => {
  let t: TestDatabase;
  let seeded: SeededBusinesses;
  beforeAll(async () => {
    t = await createTestDatabase();
    seeded = await seedTestBusinesses(t.db);
  }, 120_000);
  afterAll(() => t.close());

  it('stores a handset as E.164 and keeps its history, and writes nothing for the same value again', async () => {
    const business = seeded.first;
    await withBusiness(t.db, business, async (scope) => {
      expect(await setCallSetting(scope, 'benPhone', '07700 900123', BY)).toEqual({ changed: true });
      expect(await setCallSetting(scope, 'benPhone', '+447700900123', BY)).toEqual({ changed: false });
      expect((await loadCallSettings(scope)).benPhone).toBe('+447700900123');
      expect(await readSettingHistory(scope, 'call.ben_e164')).toEqual([
        expect.objectContaining({ version: 1, value: '+447700900123', changedBy: BY }),
      ]);
    });
    // The other business reads its own default: nothing crossed.
    expect((await withBusiness(t.db, seeded.second, loadCallSettings)).benPhone).toBeNull();
  });

  it('refuses a call value its reader would ignore', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      await expect(setCallSetting(scope, 'benPhone', 'not a number', BY)).rejects.toThrow(CallSettingError);
      await expect(setCallSetting(scope, 'recordingNotice', ' ', BY)).rejects.toThrow(/1 to 240/);
      await expect(setCallSetting(scope, 'recordingNotice', 'x'.repeat(241), BY)).rejects.toThrow(
        CallSettingError,
      );
      await expect(setCallSetting(scope, 'recording', 'yes', BY)).rejects.toThrow(/true or false/);
      await expect(setCallSetting(scope, 'maskedGraceDays', 91, BY)).rejects.toThrow(/0 to 90/);
      await expect(setCallSetting(scope, 'callbackTargetMinutes', 1.5, BY)).rejects.toThrow(CallSettingError);
      await expect(setCallSetting(scope, 'voice', 'a voice with spaces', BY)).rejects.toThrow(
        CallSettingError,
      );
      await expect(setCallSetting(scope, 'keyterms', [], BY)).rejects.toThrow(CallSettingError);
      await expect(setCallSetting(scope, 'nonsense' as 'voice', 'x', BY)).rejects.toThrow(
        /not a call setting/,
      );
    });
  });

  it('keeps the pool to UK mobiles, each once, and will not drop a number a handyman holds', async () => {
    const business = seeded.first;
    await withBusiness(t.db, business, async (scope) => {
      await expect(setCallSetting(scope, 'poolNumbers', '+447700900201', BY)).rejects.toThrow(/list/);
      await expect(setCallSetting(scope, 'poolNumbers', ['+441632960201'], BY)).rejects.toThrow(/UK mobile/);
      await expect(
        setCallSetting(scope, 'poolNumbers', ['+447700900201', '07700 900201'], BY),
      ).rejects.toThrow(/twice/);
      await setCallSetting(scope, 'poolNumbers', ['07700 900201', '+447700900202'], BY);
      expect((await loadCallSettings(scope)).poolNumbers).toEqual(['+447700900201', '+447700900202']);
      await setMaskedNumber(scope, {
        partyId: business.parties.contractor,
        maskedNumber: '+447700900201',
        by: BY,
      });
      await expect(setCallSetting(scope, 'poolNumbers', ['+447700900202'], BY)).rejects.toThrow(
        /held by a handyman/,
      );
      expect(await setCallSetting(scope, 'poolNumbers', ['+447700900201'], BY)).toEqual({ changed: true });
    });
  });

  it('takes the public origin only as an https origin with no path', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      for (const bad of [
        'http://app.example.invalid',
        'https://app.example.invalid/',
        'https://app.example.invalid/jobs',
        'https://APP.example.invalid',
        'app.example.invalid',
      ])
        await expect(setPublicOrigin(scope, bad, BY)).rejects.toThrow(CommsSettingError);
      expect(await setPublicOrigin(scope, 'https://app.example.invalid', BY)).toEqual({ changed: true });
      expect(await originOf(scope)).toBe('https://app.example.invalid');
    });
  });

  it('takes a proposed template only with its approval, and an approved one by its ContentSid', async () => {
    const approved = Object.keys(APPROVED_TEMPLATES)[0]!;
    await withBusiness(t.db, seeded.second, async (scope) => {
      const refused: unknown[] = [
        [SID('a')],
        { not_a_purpose: SID('a') },
        { [approved]: 'HX123' },
        { [approved]: { id: SID('a'), note: 'extra' } },
        { [approved]: { id: SID('a'), approved: false } },
        // Proposed copy: a bare SID, or an id without the approval, does not attest that Meta approved it.
        { handy_handyman_notice: SID('a') },
        { handy_handyman_notice: { id: SID('a') } },
        { handy_handyman_notice: { id: 'HX123', approved: true } },
      ];
      for (const value of refused)
        await expect(setApprovedTemplates(scope, value, BY)).rejects.toThrow(CommsSettingError);
      const value = {
        [approved]: SID('b'),
        handy_handyman_notice: { id: SID('c'), approved: true },
      };
      expect(await setApprovedTemplates(scope, value, BY)).toEqual({ changed: true });
      const [latest] = await readSettingHistory(scope, APPROVED_TEMPLATE_SETTING);
      expect(latest).toMatchObject({ value, changedBy: BY });
    });
  });

  it('switches only a sender the gate lets be switched', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      await expect(setSenderSwitch(scope, 'no.such_sender', false, BY)).rejects.toThrow(/no such sender/);
      await expect(setSenderSwitch(scope, 'desk.human_reply', false, BY)).rejects.toThrow(
        /cannot be switched off/,
      );
      expect(await setSenderSwitch(scope, 'system.inbound_holding', false, BY)).toEqual({ changed: true });
      expect(await readSettingHistory(scope, 'comms.senders.system.inbound_holding.enabled')).toEqual([
        expect.objectContaining({ version: 1, value: false }),
      ]);
    });
  });
});
