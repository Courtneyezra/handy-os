import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrivacyNoticeView, systemActor } from '@handy-os/contracts';
import { readSettingHistory, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  loadPrivacyContact,
  loadPrivacyNotice,
  PRIVACY_CONTACT_SETTING,
  setPrivacyContact,
} from './privacy-notice';
import { PROCESSORS } from './processors';
import { DEFAULT_RETENTION_DAYS, setRetentionDays, setRetentionEnabled } from './retention-policy';

const BY = systemActor('compliance_test');
// Invented: the mailbox is under `.invalid` and the address is nowhere.
const CONTACT = {
  email: 'privacy@first.example.invalid',
  postalAddress: '1 Invented Yard\nNottingham\nNG1 9ZZ',
};

describe("the customer privacy notice's facts", () => {
  let t: TestDatabase;
  let seeded: SeededBusinesses;

  beforeAll(async () => {
    t = await createTestDatabase();
    seeded = await seedTestBusinesses(t.db);
  }, 120_000);
  afterAll(() => t.close());

  const notice = (business: { businessId: string }) => withBusiness(t.db, business, loadPrivacyNotice);

  it('names the business and gives the desk, with no contact and no period until they are set', async () => {
    const view = PrivacyNoticeView.parse(await notice(seeded.first));
    const [business] = await t.admin<{ trading_name: string }>(
      'select trading_name from businesses where id = $1',
      [seeded.first.businessId],
    );
    expect(view.business.name).toBe(business!.trading_name);
    // No privacy contact is set, and none is made up: the desk's own numbers are the route.
    expect(view.contact).toBeNull();
    expect(view.desk.whatsapp).toMatch(/^\+44/);
    expect(view.desk.phone).toMatch(/^\+44/);
    // The sweep is off by default, so no period is promised.
    expect(view.retention).toBeNull();
  });

  it('prints the routes use of Google Maps only while routing.outside_provider names google_traffic', async () => {
    const google = PROCESSORS.find((processor) => processor.id === 'google_maps')!;
    const printed = async () =>
      (await notice(seeded.first))!.processors.find((processor) => processor.name === google.name)!;
    expect((await printed()).purpose).toBe(google.purpose);
    await withBusiness(t.db, seeded.first, (scope) =>
      writeSetting(scope, { key: 'routing.outside_provider', value: 'google_traffic', by: BY }),
    );
    const on = await printed();
    expect(on.purpose).toContain(google.routesUse!.purpose);
    expect(on.data).toEqual([...google.data, ...google.routesUse!.data]);
    await withBusiness(t.db, seeded.first, (scope) =>
      writeSetting(scope, { key: 'routing.outside_provider', value: 'none', by: BY }),
    );
    expect((await printed()).purpose).toBe(google.purpose);
  });

  it('lists the processors the register records as in use, in its words and its order', async () => {
    const view = await notice(seeded.first);
    const inUse = PROCESSORS.filter((processor) => processor.status === 'in_use');
    expect(inUse.length).toBeGreaterThan(0);
    expect(view!.processors).toEqual(
      inUse.map(({ name, purpose, data, location }) => ({ name, purpose, data: [...data], location })),
    );
    for (const planned of PROCESSORS.filter((processor) => processor.status !== 'in_use'))
      expect(view!.processors.some((processor) => processor.name === planned.name)).toBe(false);
  });

  it('prints nothing a customer cannot read: no repository path and nothing still to be confirmed', async () => {
    // The register is also the operator's working list. What is still to be chosen or confirmed
    // belongs in `agreement`, which the notice does not print.
    const view = await notice(seeded.first);
    const internal =
      /docs\/|tools\/|packages\/|\.md\b|\bWP\d|\bPRD\b|\bconfirm|\bchoose\b|\bto be (chosen|confirmed)/i;
    for (const processor of view!.processors)
      for (const words of [processor.name, processor.purpose, processor.location, ...processor.data])
        expect(words, `${processor.name}: "${words}"`).not.toMatch(internal);
  });

  it('gives the contact the business set, to that business only, with its history kept', async () => {
    await withBusiness(t.db, seeded.first, (scope) => setPrivacyContact(scope, CONTACT, BY));
    expect((await notice(seeded.first))!.contact).toEqual(CONTACT);
    expect(await withBusiness(t.db, seeded.first, loadPrivacyContact)).toEqual(CONTACT);
    expect((await notice(seeded.second))!.contact).toBeNull();
    const history = await withBusiness(t.db, seeded.first, (scope) =>
      readSettingHistory(scope, PRIVACY_CONTACT_SETTING),
    );
    expect(history).toHaveLength(1);
  });

  it('refuses a contact with neither an email address nor a postal address, and a bad email address', async () => {
    for (const bad of [
      { email: null, postalAddress: null },
      { email: 'not an address', postalAddress: null },
      { email: null, postalAddress: '   ' },
      { email: 'privacy@first.example.invalid' },
    ])
      await expect(
        withBusiness(t.db, seeded.second, (scope) => setPrivacyContact(scope, bad, BY)),
      ).rejects.toThrow();
    expect((await notice(seeded.second))!.contact).toBeNull();
  });

  it('promises the periods the sweep applies, and only once it is switched on', async () => {
    await withBusiness(t.db, seeded.first, (scope) => setRetentionDays(scope, 'call_recording', 60, BY));
    // A period that is set while the sweep is off is still not applied, so it is still not promised.
    expect((await notice(seeded.first))!.retention).toBeNull();
    await withBusiness(t.db, seeded.first, (scope) => setRetentionEnabled(scope, true, BY));
    expect((await notice(seeded.first))!.retention).toEqual({
      callRecordingDays: 60,
      transcriptDays: DEFAULT_RETENTION_DAYS.transcript,
      customerMediaDays: DEFAULT_RETENTION_DAYS.customer_media,
      conversationDays: DEFAULT_RETENTION_DAYS.conversation,
    });
    expect((await notice(seeded.second))!.retention).toBeNull();
  });
});
