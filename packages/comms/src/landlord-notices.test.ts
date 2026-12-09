/**
 * Piece 3 of the approved landlord sign-up plan (spec items 19 to 23): every landlord notice goes on
 * WhatsApp to a number proven there, as plain words inside the 24-hour window and as its approved
 * template outside it, and by text otherwise. An embedded Postgres and fake providers; everyone here
 * is invented, on Ofcom's drama numbers.
 */
import {
  HOME_VISIT_BOOKED_WORDS,
  HOME_VISIT_REPORT_WORDS,
  LANDLORD_BOOKED_PAID_WORDS,
  LANDLORD_BOOKED_WORDS,
  LANDLORD_EMERGENCY_WORDS,
  LANDLORD_FINISHED_TEMPLATE,
  LANDLORD_FINISHED_WORDS,
  LANDLORD_PLAN_WORDS,
  LANDLORD_REMINDER_WORDS,
  LANDLORD_VISIT_WORDS,
  PROPOSED_TEMPLATES,
  systemActor,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addLandlord, addressesOfParty, proveIdentifier } from '@handy-os/identity';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sendMessage } from './gate';
import { recordInboundTurn } from './inbound';
import { customerInputSequence } from './inbound-currentness';
import { LANDLORD_NOTICES, landlordNoticeTemplate } from './landlord-notices';
import { createFakeProviders } from './providers/fakes';
import { setTestSetting } from './test-settings';

const writing = { by: systemActor('test'), createdFrom: 'staff' as const };
const SID = `HX${'e'.repeat(32)}`;
const fill = (words: string, slots: string[]) =>
  words.replace(/\{\{(\d+)\}\}/g, (_, slot: string) => slots[Number(slot) - 1]!);
const LINK = 'https://app.example.invalid/q/tok-123_abc';
const FINISHED = fill(LANDLORD_FINISHED_WORDS, ['Robin', LINK]);

let t: TestDatabase;
let business: SeededBusiness;
let serial = 0;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

/** A landlord on a fresh number, optionally proven on WhatsApp and optionally having written there. */
async function landlord(input: { proven: boolean; wrote: boolean; at: Date }) {
  const phone = `+4477009${String(10000 + ++serial).slice(-5)}`;
  return withBusiness(t.db, business, async (scope) => {
    const { partyId } = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone,
      kind: 'landlord',
    });
    const [identifier] = (await addressesOfParty(scope, partyId)).filter((a) => a.kind === 'phone_e164');
    if (input.proven)
      await proveIdentifier(scope, {
        identifier: identifier!,
        channel: 'whatsapp',
        at: input.at,
        by: writing.by,
      });
    if (input.wrote)
      await recordInboundTurn(scope, {
        from: identifier!,
        channel: 'whatsapp',
        body: 'Hello',
        deliveryId: `in-${serial}`,
        at: input.at,
      });
    return { partyId, phone };
  });
}

const tell = async (partyId: string, words: string, now: Date, channel: 'sms' | 'whatsapp' = 'sms') => {
  const providers = createFakeProviders(`n${serial}-`);
  const result = await sendMessage(
    t.db,
    business,
    {
      sender: 'system.notification',
      approver: systemActor('notification'),
      toPartyId: partyId,
      channel,
      body: words,
      preparedThrough: await withBusiness(t.db, business, (scope) => customerInputSequence(scope, partyId)),
      idempotencyKey: `notice:${serial}:${words.length}:${channel}`,
    },
    { providers, now: () => now },
  );
  return { result, sent: providers.messaging.sent };
};

const DAY = new Date('2026-12-08T10:00:00Z');
const LATER = new Date('2026-12-10T10:00:00Z');

describe('a landlord notice on WhatsApp', () => {
  it('goes as the fixed words inside the window to a number proven on WhatsApp', async () => {
    const { partyId, phone } = await landlord({ proven: true, wrote: true, at: DAY });
    const { result, sent } = await tell(partyId, FINISHED, new Date('2026-12-08T12:00:00Z'));
    expect(result, JSON.stringify(result)).toMatchObject({ outcome: 'sent' });
    expect(sent).toMatchObject([{ channel: 'whatsapp', to: phone, body: FINISHED }]);
  });

  it('goes as its approved template outside the window, with the link in the button’s token', async () => {
    await setTestSetting(t.db, business, 'comms.approved_templates', {
      [LANDLORD_FINISHED_TEMPLATE]: { id: SID, approved: true },
    });
    const { partyId, phone } = await landlord({ proven: true, wrote: false, at: DAY });
    const { result, sent } = await tell(partyId, FINISHED, LATER);
    expect(result, JSON.stringify(result)).toMatchObject({ outcome: 'sent' });
    expect(sent).toMatchObject([
      {
        channel: 'whatsapp',
        to: phone,
        template: { id: SID, variables: { '1': 'Robin', '2': 'tok-123_abc' } },
      },
    ]);
  });

  it('goes by text outside the window while Meta has not approved its template', async () => {
    await setTestSetting(t.db, business, 'comms.approved_templates', {});
    const { partyId, phone } = await landlord({ proven: true, wrote: false, at: DAY });
    const { sent } = await tell(partyId, FINISHED, LATER);
    expect(sent).toMatchObject([{ channel: 'sms', to: phone, body: FINISHED }]);
  });

  it('goes as today to a number not proven on WhatsApp, even with its template approved', async () => {
    await setTestSetting(t.db, business, 'comms.approved_templates', {
      [LANDLORD_FINISHED_TEMPLATE]: { id: SID, approved: true },
    });
    const { partyId, phone } = await landlord({ proven: false, wrote: false, at: DAY });
    const { sent } = await tell(partyId, FINISHED, LATER);
    expect(sent).toMatchObject([{ channel: 'sms', to: phone, body: FINISHED }]);
  });

  it('carries a booked-and-paid notice, which was WhatsApp-only, outside the window as its template', async () => {
    await setTestSetting(t.db, business, 'comms.approved_templates', {
      landlord_booked_paid_v1: { id: SID, approved: true },
    });
    const { partyId } = await landlord({ proven: true, wrote: false, at: DAY });
    const { sent } = await tell(partyId, LANDLORD_BOOKED_PAID_WORDS, LATER, 'whatsapp');
    expect(sent).toMatchObject([{ channel: 'whatsapp', template: { id: SID, variables: {} } }]);
  });

  it('leaves words that are not a landlord notice alone', async () => {
    const { partyId } = await landlord({ proven: true, wrote: false, at: DAY });
    const { sent } = await tell(partyId, 'Hi Robin, are you free on Thursday?', LATER);
    expect(sent).toEqual([]);
  });
});

describe('every landlord notice has a template', () => {
  const filled: Record<string, string[]> = {
    [LANDLORD_BOOKED_WORDS]: ['Robin', 'https://app.example.invalid/q/tokB', '£25.00'],
    [LANDLORD_VISIT_WORDS]: ['Tue 8 Dec', '9am to 11am'],
    [LANDLORD_FINISHED_WORDS]: ['Robin', 'https://app.example.invalid/q/tokF'],
    [LANDLORD_REMINDER_WORDS]: ['Robin', 'https://app.example.invalid/q/tokR'],
    [LANDLORD_EMERGENCY_WORDS]: ['Robin', '14 Test Road, NG9 2AB'],
    [HOME_VISIT_BOOKED_WORDS]: ['Robin', '14 Test Road', 'Tue 8 Dec', '9am to 11am'],
    [HOME_VISIT_REPORT_WORDS]: ['Robin', '14 Test Road', 'https://app.example.invalid/visit-report/tokV'],
    ...Object.fromEntries(
      Object.values(LANDLORD_PLAN_WORDS).map((words) => [
        words,
        ['Robin', 'https://app.example.invalid/my-homes/plan'],
      ]),
    ),
  };

  it('fills every variable of the template the notice names, in the shape its copy asks', () => {
    // Fifteen notices: the booked-and-paid one has no slots, so it is checked by its own test above.
    expect(LANDLORD_NOTICES.length).toBe(Object.keys(filled).length + 1);
    for (const notice of LANDLORD_NOTICES) {
      const words =
        notice.words === LANDLORD_BOOKED_PAID_WORDS
          ? notice.words
          : fill(notice.words, filled[notice.words]!);
      const found = landlordNoticeTemplate(words);
      expect(found?.id, words).toBe(notice.template);
      expect(Object.keys(found!.variables).sort(), notice.template).toEqual(
        Object.keys(PROPOSED_TEMPLATES[notice.template]!.variables).sort(),
      );
      expect(
        Object.values(found!.variables).every((value) => value !== '' && !value.includes('/')),
        notice.template,
      ).toBe(true);
    }
  });

  it('reads the link’s token and the deposit from a booked notice', () => {
    expect(landlordNoticeTemplate(fill(LANDLORD_BOOKED_WORDS, filled[LANDLORD_BOOKED_WORDS]!))).toEqual({
      id: 'landlord_repair_booked_v1',
      variables: { '1': 'Robin', '2': '£25.00', '3': 'tokB' },
    });
  });
});
