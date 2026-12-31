/** The comms settings' checked setters: what each stores, what each refuses, and the history it keeps. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  APPROVED_TEMPLATES,
  APPROVED_TEMPLATE_SETTING,
  PROPOSED_TEMPLATES,
  systemActor,
} from '@handy-os/contracts';
import { readSettingHistory, withBusiness, writeSetting } from '@handy-os/db';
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
  type CallSettingName,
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

  it("takes the office's SIP address only on a Twilio SIP domain, exactly, and rings it ahead of both handsets", async () => {
    const SIP = 'sip:office.desk-1@handy-test.sip.twilio.com';
    await withBusiness(t.db, seeded.second, async (scope) => {
      for (const bad of [
        'sip:office@example.invalid',
        'sip:office@sip.twilio.com',
        'sip:office@handy-test.sip.twilio.com.example.invalid',
        'sip:office@handy-test.sip.twilio.com:5061',
        'sip:office@handy-test.sip.twilio.com;transport=tls',
        'sip:office@handy-test.sip.twilio.com?X-Header=1',
        'sip:office:secret@handy-test.sip.twilio.com',
        'sip:@handy-test.sip.twilio.com',
        'sips:office@handy-test.sip.twilio.com',
        'tel:+447700900123',
        '+447700900123',
        'office@handy-test.sip.twilio.com',
        'SIP:office@handy-test.sip.twilio.com',
        'sip:Office@handy-test.sip.twilio.com',
        'sip:office@Handy-Test.sip.twilio.com',
        'sip:off ice@handy-test.sip.twilio.com',
        ' sip:office@handy-test.sip.twilio.com',
        'sip:office@handy-test.sip.twilio.com\n',
        '',
        null,
        ['sip:office@handy-test.sip.twilio.com'],
      ])
        await expect(setCallSetting(scope, 'officeSip', bad, BY), JSON.stringify(bad)).rejects.toThrow(
          CallSettingError,
        );
      expect(await readSettingHistory(scope, 'call.office_sip')).toEqual([]);

      // Unset, the office leg is the handset: Ben's, else the office's.
      await setCallSetting(scope, 'businessFallback', '+447700900131', BY);
      expect(await loadCallSettings(scope)).toMatchObject({ officeSip: null, officeLeg: '+447700900131' });
      await setCallSetting(scope, 'benPhone', '+447700900132', BY);
      expect(await loadCallSettings(scope)).toMatchObject({ officeSip: null, officeLeg: '+447700900132' });

      expect(await setCallSetting(scope, 'officeSip', SIP, BY)).toEqual({ changed: true });
      expect(await setCallSetting(scope, 'officeSip', SIP, BY)).toEqual({ changed: false });
      expect(await loadCallSettings(scope)).toMatchObject({
        officeSip: SIP,
        officeLeg: SIP,
        benPhone: '+447700900132',
        businessFallback: '+447700900131',
      });
      expect(await readSettingHistory(scope, 'call.office_sip')).toEqual([
        expect.objectContaining({ version: 1, value: SIP, changedBy: BY }),
      ]);
    });
    expect((await withBusiness(t.db, seeded.first, loadCallSettings)).officeSip).toBeNull();
  });

  it('keeps the inbound hours to office or always, office until set', async () => {
    await withBusiness(t.db, seeded.second, async (scope) => {
      expect((await loadCallSettings(scope)).inboundHours).toBe('office');
      for (const bad of ['sometimes', 'Always', '', null, 24])
        await expect(setCallSetting(scope, 'inboundHours', bad, BY), JSON.stringify(bad)).rejects.toThrow(
          CallSettingError,
        );
      expect(await setCallSetting(scope, 'inboundHours', 'always', BY)).toEqual({ changed: true });
      expect((await loadCallSettings(scope)).inboundHours).toBe('always');
    });
    expect((await withBusiness(t.db, seeded.first, loadCallSettings)).inboundHours).toBe('office');
  });

  it('says no recording notice until one is set, and an empty value clears it again', async () => {
    await withBusiness(t.db, seeded.second, async (scope) => {
      expect((await loadCallSettings(scope)).recordingNotice).toBe('');
      expect(await setCallSetting(scope, 'recordingNotice', 'This call is recorded.', BY)).toEqual({
        changed: true,
      });
      expect((await loadCallSettings(scope)).recordingNotice).toBe('This call is recorded.');
      // The founder's instruction of 23 Nov 2026: cleared, calls are still recorded and nothing is said.
      expect(await setCallSetting(scope, 'recordingNotice', '', BY)).toEqual({ changed: true });
      const cleared = await loadCallSettings(scope);
      expect(cleared.recordingNotice).toBe('');
      expect(cleared.recording).toBe(true);
    });
  });

  it('keeps the ring-back window and the least talk time to whole numbers in range, 10 and 20 until set', async () => {
    await withBusiness(t.db, seeded.second, async (scope) => {
      const fresh = await loadCallSettings(scope);
      expect([fresh.ringbackMinutes, fresh.minTalkSeconds]).toEqual([10, 20]);
      for (const bad of [-1, 121, 2.5, '10', null])
        await expect(setCallSetting(scope, 'ringbackMinutes', bad, BY), JSON.stringify(bad)).rejects.toThrow(
          CallSettingError,
        );
      for (const bad of [-1, 601, 0.5, '20', null])
        await expect(setCallSetting(scope, 'minTalkSeconds', bad, BY), JSON.stringify(bad)).rejects.toThrow(
          CallSettingError,
        );
      expect(await setCallSetting(scope, 'ringbackMinutes', 0, BY)).toEqual({ changed: true });
      expect(await setCallSetting(scope, 'minTalkSeconds', 45, BY)).toEqual({ changed: true });
      const set = await loadCallSettings(scope);
      expect([set.ringbackMinutes, set.minTalkSeconds]).toEqual([0, 45]);
    });
  });

  it('keeps the office ring time to 15 to 60 seconds and the heads-up wait to 30 to 150, 40 and 120 until set', async () => {
    await withBusiness(t.db, seeded.second, async (scope) => {
      const fresh = await loadCallSettings(scope);
      expect([fresh.officeRingSeconds, fresh.headsUpSeconds]).toEqual([40, 120]);
      for (const bad of [14, 61, 25.5, '40', null])
        await expect(
          setCallSetting(scope, 'officeRingSeconds', bad, BY),
          JSON.stringify(bad),
        ).rejects.toThrow(CallSettingError);
      for (const bad of [29, 151, 60.5, '120', null])
        await expect(setCallSetting(scope, 'headsUpSeconds', bad, BY), JSON.stringify(bad)).rejects.toThrow(
          CallSettingError,
        );
      expect(await setCallSetting(scope, 'officeRingSeconds', 55, BY)).toEqual({ changed: true });
      expect(await setCallSetting(scope, 'headsUpSeconds', 90, BY)).toEqual({ changed: true });
      const set = await loadCallSettings(scope);
      expect([set.officeRingSeconds, set.headsUpSeconds]).toEqual([55, 90]);
    });
  });

  it('keeps the call alert to a list of Pushover user keys, nobody until set', async () => {
    const key = 'u'.repeat(30);
    await withBusiness(t.db, seeded.second, async (scope) => {
      expect((await loadCallSettings(scope)).alertPushoverKeys).toEqual([]);
      for (const bad of ['u'.repeat(30), ['short'], [`${'u'.repeat(29)}!`], [1], null, Array(11).fill(key)])
        await expect(
          setCallSetting(scope, 'alertPushoverKeys', bad, BY),
          JSON.stringify(bad),
        ).rejects.toThrow(CallSettingError);
      expect(await setCallSetting(scope, 'alertPushoverKeys', [key, key, 'A1'.repeat(15)], BY)).toEqual({
        changed: true,
      });
      expect((await loadCallSettings(scope)).alertPushoverKeys).toEqual([key, 'A1'.repeat(15)]);
      expect(await setCallSetting(scope, 'alertPushoverKeys', [], BY)).toEqual({ changed: true });
      expect((await loadCallSettings(scope)).alertPushoverKeys).toEqual([]);
    });
    expect((await withBusiness(t.db, seeded.first, loadCallSettings)).alertPushoverKeys).toEqual([]);
  });

  it('refuses a call value its reader would ignore', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      await expect(setCallSetting(scope, 'benPhone', 'not a number', BY)).rejects.toThrow(CallSettingError);
      await expect(setCallSetting(scope, 'recordingNotice', 'x'.repeat(241), BY)).rejects.toThrow(
        CallSettingError,
      );
      for (const name of [
        'enabled',
        'recording',
        'missedCallText',
        'customerMissedText',
        'voice',
        'maskedGraceDays',
        'callbackTargetMinutes',
        'keyterms',
        'nonsense',
      ])
        await expect(setCallSetting(scope, name as CallSettingName, true, BY)).rejects.toThrow(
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

  // Production held landlord_plan_reminder_v1 after the reminder's words moved to a v2 template, and
  // the setter refused every map that carried it, so no new approval could be recorded.
  it('keeps a stored purpose the code no longer sends as it was stored, and refuses a change to it', async () => {
    const STALE = 'landlord_plan_reminder_v1';
    expect(Object.hasOwn(PROPOSED_TEMPLATES, STALE) || Object.hasOwn(APPROVED_TEMPLATES, STALE)).toBe(false);
    const stored = { id: SID('d'), approved: true };
    const notice = { id: SID('e'), approved: true };
    const held = { [STALE]: stored, handy_handyman_notice: notice };
    const history = (scope: Parameters<typeof readSettingHistory>[0]) =>
      readSettingHistory(scope, APPROVED_TEMPLATE_SETTING);
    await withBusiness(t.db, seeded.first, async (scope) => {
      await writeSetting(scope, { key: APPROVED_TEMPLATE_SETTING, value: { [STALE]: stored }, by: BY });
      // Left out of the map given, it stays.
      expect(await setApprovedTemplates(scope, { handy_handyman_notice: notice }, BY)).toEqual({
        changed: true,
      });
      const versions = await history(scope);
      expect(versions[0]?.value).toEqual(held);
      // Given as it is stored, in any key order, the same map changes nothing.
      const again = { handy_handyman_notice: notice, [STALE]: { approved: true, id: SID('d') } };
      expect(await setApprovedTemplates(scope, again, BY)).toEqual({ changed: false });
      for (const changed of [SID('d'), { id: SID('f'), approved: true }])
        await expect(
          setApprovedTemplates(scope, { handy_handyman_notice: notice, [STALE]: changed }, BY),
        ).rejects.toThrow(/no longer sends/);
      expect(await history(scope)).toEqual(versions);
    });
  });

  it('switches only a sender the gate lets be switched', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      await expect(setSenderSwitch(scope, 'no.such_sender', false, BY)).rejects.toThrow(/no such sender/);
      await expect(setSenderSwitch(scope, 'desk.human_reply', false, BY)).rejects.toThrow(
        /cannot be switched off/,
      );
      expect(await setSenderSwitch(scope, 'system.quote_wait', false, BY)).toEqual({ changed: true });
      expect(await readSettingHistory(scope, 'comms.senders.system.quote_wait.enabled')).toEqual([
        expect.objectContaining({ version: 1, value: false }),
      ]);
    });
  });
});
