/**
 * The landlord offer's public form: it makes a landlord from a name and a number, has them confirm the
 * number on WhatsApp and gets the browser into their page; a number that is a landlord already never
 * makes a second person; a bot's post keeps nothing; "call me first" sends nothing; and the count of
 * founding homes left is the plans' own. The confirm step is piece 2 of the captain's approved plan for
 * landlords without a login: a four digit code that lasts 30 minutes, sent as "Join Handy 4821" from
 * the same number, caught before the desk; "Text me my link instead"; and a handyman's or staff
 * member's number is told to call. The real routes over an embedded Postgres with fake providers;
 * everyone here is invented, on Ofcom's drama numbers.
 */
import { answerLandlordJoin, receiveMessage, retireSenderIdentity } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import {
  FOUNDING_OFFER,
  LANDLORD_SESSION_API_PATH,
  landlordConfirmationPath,
  landlordOfferPath,
  landlordTextLinkPath,
  systemActor,
  type LandlordConfirmationView,
  type LandlordOfferAccepted,
  type LandlordOfferView,
} from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import {
  addHome,
  addIdentifier,
  addLandlord,
  createStubAuthProvider,
  issueLandlordLink,
  hasMarketingConsent,
  landlordWithPhone,
  liftOptOut,
} from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import { count, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';

const ORIGIN = 'https://api.handy-os.example.invalid';
const APP_ORIGIN = 'https://app.handy-os.example.invalid';
let clock = new Date('2026-12-07T10:00:00Z');

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
let providers: FakeProviders;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  providers = createFakeProviders();
});
afterAll(() => t.close());

const app = () =>
  createApp({
    photos: memoryObjectStore(),
    providers,
    delivery: { providers, publicSiteOrigin: APP_ORIGIN },
    auth: {
      db: t.db,
      now: () => clock,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider({}),
    },
  });

const business = () => seeded.first.businessId;
const post = (body: unknown, businessId = business()) =>
  app().request(`${ORIGIN}${landlordOfferPath(businessId)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const form = (over: Record<string, unknown> = {}) => ({
  submissionId: randomUUID(),
  name: 'Pat Example',
  mobile: '07700 900301',
  kind: 'landlord',
  homes: 3,
  callFirst: false,
  elapsedMs: 9000,
  ...over,
});

const landlords = () =>
  withBusiness(
    t.db,
    seeded.first,
    async (scope) =>
      (
        await scope.tx
          .select({ n: count() })
          .from(schema.landlords)
          .where(eq(schema.landlords.businessId, scope.businessId))
      )[0]!.n,
  );
const texts = (to: string) => providers.messaging.sent.filter((message) => message.to === to);
/** Everything sent to a number, by text or WhatsApp. */
const sentTo = (phone: string) => texts(phone).concat(texts(`whatsapp:${phone}`));

const send = (path: string, body: unknown) =>
  app().request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const join = async (over: Record<string, unknown> = {}) => {
  const answered = (await (await post(form(over))).json()) as LandlordOfferAccepted;
  return answered.confirm!;
};
const stateOf = async (token: string) =>
  ((await (await send(landlordConfirmationPath(business()), { token })).json()) as LandlordConfirmationView)
    .state;

/** The message arrives on WhatsApp and the worker's `landlord.join` work answers it. */
const whatsapp = async (from: string, body: string) => {
  const arrived = await receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'whatsapp',
      from: `whatsapp:${from}`,
      to: `whatsapp:${seeded.first.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => clock },
  );
  const turnId = (arrived as { turnId: string }).turnId;
  await answerLandlordJoin(t.db, seeded.first, turnId, {
    providers,
    now: () => clock,
    publicSiteOrigin: APP_ORIGIN,
  });
  return turnId;
};
const deskWork = (turnId: string) =>
  t.admin<{ n: number }>(
    `select count(*)::int as n from event_outbox o join events e on e.id = o.event_id where e.subject_id = $1`,
    [turnId],
  );
const anotherCode = (message: string) => `Join Handy ${message.endsWith('1111') ? '2222' : '1111'}`;

describe('the landlord offer form', () => {
  it('makes the landlord, texts nothing and gives the browser the WhatsApp message to send', async () => {
    const before = await landlords();
    const answered = await post(form());

    expect(answered.status).toBe(200);
    const body = (await answered.json()) as LandlordOfferAccepted;
    expect(body.confirm!.message).toMatch(/^Join Handy \d{4}$/);
    const code = body.confirm!.message.slice(-4);
    expect(body.confirm!.url).toBe(
      `https://wa.me/${seeded.first.businessPhone.slice(1)}?text=Join%20Handy%20${code}`,
    );
    expect(await landlords()).toBe(before + 1);
    expect(sentTo('+447700900301')).toHaveLength(0);
    expect(await stateOf(body.confirm!.token)).toBe('waiting');
    const notes = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx.select({ body: schema.landlordNotes.body }).from(schema.landlordNotes),
    );
    expect(notes.some((note) => note.body.includes('Joined from the offer page'))).toBe(true);
  });

  it('texts the link where the business has no WhatsApp number', async () => {
    await withBusiness(t.db, seeded.second, (scope) =>
      retireSenderIdentity(scope, { channel: 'whatsapp', by: systemActor('test') }),
    );

    const answered = await post(form({ mobile: '07700 900313' }), seeded.second.businessId);

    expect(await answered.json()).toEqual({ ok: true, callFirst: false });
    expect(texts('+447700900313')).toHaveLength(1);
    expect(texts('+447700900313')[0]!.body).toContain(`${APP_ORIGIN}/landlord/`);
  });

  it('never makes a second person of a known number, in any spelling', async () => {
    await join({ mobile: '07700 900306' });
    const before = await landlords();

    await join({ mobile: '+44 7700 900306', name: 'Patricia Example' });

    expect(await landlords()).toBe(before);
  });

  it('confirms the same number with the live code: one reply with the link, a session, no desk work', async () => {
    const confirm = await join({ mobile: '07700 900307' });

    const turnId = await whatsapp('+447700900307', confirm.message);

    // The worker's own handler runs this work: apps/worker/src/landlord-join.test.ts.
    expect(
      await t.admin(`select payload from queue.jobs where type = 'landlord.join' and dedupe_key = $1`, [
        `landlord.join:${turnId}`,
      ]),
    ).toEqual([{ payload: { turnId } }]);
    expect(await stateOf(confirm.token)).toBe('confirmed');
    const sent = texts('whatsapp:+447700900307').concat(texts('+447700900307'));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toContain('your number is confirmed');
    expect(sent[0]!.body).toContain(`${APP_ORIGIN}/landlord/`);
    expect((await deskWork(turnId))[0]!.n).toBe(0);
    const session = await send(LANDLORD_SESSION_API_PATH, { token: confirm.token });
    expect(session.status).toBe(200);
    expect(session.headers.get('set-cookie')).toContain(`handy_landlord=${confirm.token}`);
  });

  // A private link's session "ends with it: replaced, run out or erased".
  it('closes the browser’s way in once a new link replaces the one it was confirmed with', async () => {
    const confirm = await join({ mobile: '07700 900312' });
    await whatsapp('+447700900312', confirm.message);

    await withBusiness(t.db, seeded.first, async (scope) => {
      const landlord = await landlordWithPhone(scope, '+447700900312');
      await issueLandlordLink(scope, { landlordId: landlord!.landlordId, by: systemActor('test') });
    });

    expect((await send(LANDLORD_SESSION_API_PATH, { token: confirm.token })).status).toBe(404);
  });

  it('confirms nothing for a wrong code or another number, and says the code no longer works', async () => {
    const confirm = await join({ mobile: '07700 900308' });

    await whatsapp('+447700900308', anotherCode(confirm.message));
    await whatsapp('+447700900309', confirm.message);

    expect(await stateOf(confirm.token)).toBe('waiting');
    expect((await send(LANDLORD_SESSION_API_PATH, { token: confirm.token })).status).toBe(404);
    for (const number of ['+447700900308', '+447700900309']) {
      const sent = texts(`whatsapp:${number}`).concat(texts(number));
      expect(sent.map((message) => message.body)).toEqual([
        'That code no longer works. Go back to the page and press Send again for a new one.',
      ]);
    }
  });

  it('confirms nothing once the code is 30 minutes old', async () => {
    const confirm = await join({ mobile: '07700 900310' });
    clock = new Date(clock.getTime() + 30 * 60_000);

    await whatsapp('+447700900310', confirm.message);

    expect(await stateOf(confirm.token)).toBe('expired');
    const sent = texts('whatsapp:+447700900310').concat(texts('+447700900310'));
    expect(sent[0]!.body).toContain('That code no longer works');
    expect((await send(LANDLORD_SESSION_API_PATH, { token: confirm.token })).status).toBe(404);
  });

  it('texts the link instead when asked, once in an hour, and not for a token it never gave', async () => {
    const confirm = await join({ mobile: '07700 900311' });
    const path = landlordTextLinkPath(business());

    expect((await send(path, { token: confirm.token })).status).toBe(200);
    expect((await send(path, { token: confirm.token })).status).toBe(200);

    expect(texts('+447700900311')).toHaveLength(1);
    expect(texts('+447700900311')[0]!.body).toContain(`${APP_ORIGIN}/landlord/`);
    const stranger = `${confirm.token.slice(0, -4)}${confirm.token.endsWith('AAAA') ? 'BBBB' : 'AAAA'}`;
    const before = providers.messaging.sent.length;
    expect((await send(path, { token: stranger })).status).toBe(200);
    expect(providers.messaging.sent).toHaveLength(before);

    clock = new Date(clock.getTime() + 2 * 60 * 60_000);
    await send(path, { token: confirm.token });
    expect(texts('+447700900311')).toHaveLength(2);
  });

  it('tells a handyman’s number to call, and makes no landlord of it', async () => {
    const before = await landlords();

    const answered = await post(form({ mobile: seeded.first.contractorPhone }));

    expect(answered.status).toBe(422);
    expect(await answered.json()).toEqual({ error: 'held_by_team' });
    expect(await landlords()).toBe(before);
  });

  it('keeps nothing from a post with the hidden field filled, or one sent too fast', async () => {
    const before = await landlords();
    const trapped = await post(form({ mobile: '07700 900302', honeypot: 'http://spam.invalid' }));
    const fast = await post(form({ mobile: '07700 900303', elapsedMs: 200 }));
    const unmeasured = await post(form({ mobile: '07700 900304', elapsedMs: undefined }));

    for (const response of [trapped, fast, unmeasured]) expect(response.status).toBe(200);
    expect(await landlords()).toBe(before);
    expect(texts('+447700900302')).toHaveLength(0);
  });

  it('with call me first makes the landlord and texts nothing', async () => {
    const before = await landlords();
    const answered = await post(form({ mobile: '07700 900305', callFirst: true }));

    expect(await answered.json()).toEqual({ ok: true, callFirst: true });
    expect(await landlords()).toBe(before + 1);
    expect(sentTo('+447700900305')).toHaveLength(0);
  });

  // The unticked box on the sign-up form: a tick on a typed number becomes consent only once that
  // number sends the confirmation code, and the consent sits on that number.
  describe('the marketing box', () => {
    const consented = (phone: string, source = seeded.first) =>
      withBusiness(t.db, source, async (scope) => {
        const landlord = await landlordWithPhone(scope, phone);
        return landlord ? hasMarketingConsent(scope, landlord.partyId) : null;
      });

    it('waits for the number to be confirmed, and records nothing without a tick', async () => {
      const ticked = await join({ mobile: '07700 900381', marketingConsent: true });
      const unticked = await join({ mobile: '07700 900382' });
      expect(await consented('+447700900381')).toBe(false);

      await whatsapp('+447700900381', ticked.message);
      await whatsapp('+447700900382', unticked.message);
      expect(await consented('+447700900381')).toBe(true);
      expect(await consented('+447700900382')).toBe(false);
      expect(
        await t.admin(
          `select i.value, c.channel from consents c join party_identifiers i on i.id = c.party_identifier_id where c.kind = 'consent' and c.scope = 'marketing' and i.value = '+447700900381'`,
        ),
      ).toEqual([{ value: '+447700900381', channel: 'form' }]);
    });

    it('is never recorded for a call-first request or a bot, nor for the other business', async () => {
      await post(form({ mobile: '07700 900383', marketingConsent: true, callFirst: true }));
      await post(form({ mobile: '07700 900384', marketingConsent: true, elapsedMs: 10 }));
      expect(await consented('+447700900383')).toBe(false);
      expect(await consented('+447700900384')).toBeNull();
      const confirm = await join({ mobile: '07700 900385', marketingConsent: true });
      await whatsapp('+447700900385', confirm.message);
      expect(await consented('+447700900385', seeded.second)).toBeNull();
    });

    it('is not given by another number of the same person, only by the one typed beside the box', async () => {
      const joined = await join({ mobile: '07700 900387', marketingConsent: true });
      await withBusiness(t.db, seeded.first, async (scope) => {
        const landlord = await landlordWithPhone(scope, '+447700900387');
        await addIdentifier(scope, {
          partyId: landlord!.partyId,
          address: { kind: 'phone_e164', value: '+447700900388' },
          source: 'test',
          by: systemActor('test'),
        });
      });
      await whatsapp('+447700900388', joined.message);
      expect(await consented('+447700900387')).toBe(false);
    });

    it('is dropped by a STOP sent while the number is still to be confirmed', async () => {
      const joined = await join({ mobile: '07700 900389', marketingConsent: true });
      await whatsapp('+447700900389', 'STOP');
      await whatsapp('+447700900389', joined.message);
      expect(await consented('+447700900389')).toBe(false);
      // Not merely masked by the STOP: no consent was written at all.
      expect(
        await t.admin(
          `select c.id from consents c join party_identifiers i on i.id = c.party_identifier_id where c.kind = 'consent' and c.scope = 'marketing' and i.value = '+447700900389'`,
        ),
      ).toEqual([]);
    });

    it('is dropped by a repeated STOP, even where an earlier STOP already blocks the person', async () => {
      await whatsapp('+447700900390', 'STOP');
      // The form is sent after that STOP was recorded, so only a STOP still live can hold the tick back.
      const saved = clock;
      clock = new Date(Date.now() + 24 * 60 * 60_000);
      try {
        const joined = await join({ mobile: '07700 900390', marketingConsent: true });
        await whatsapp('+447700900390', 'STOP');
        await whatsapp('+447700900390', joined.message);
      } finally {
        clock = saved;
      }
      expect(
        await t.admin(
          `select c.id from consents c join party_identifiers i on i.id = c.party_identifier_id where c.kind = 'consent' and c.scope = 'marketing' and i.value = '+447700900390'`,
        ),
      ).toEqual([]);
    });

    // The earlier STOP keeps its old time, so lifting it later must not bring the waiting tick back.
    it('is not brought back by lifting the earlier STOP after a repeated one', async () => {
      await whatsapp('+447700900391', 'STOP');
      const saved = clock;
      clock = new Date(Date.now() + 24 * 60 * 60_000);
      let joined;
      try {
        joined = await join({ mobile: '07700 900391', marketingConsent: true });
        await whatsapp('+447700900391', 'STOP');
      } finally {
        clock = saved;
      }
      const stops = await t.admin<{ id: string }>(
        `select c.id from consents c join party_identifiers i on i.id = c.party_identifier_id where c.kind = 'opt_out' and i.value = '+447700900391'`,
      );
      await withBusiness(t.db, seeded.first, async (scope) => {
        for (const stop of stops) await liftOptOut(scope, { consentId: stop.id, by: systemActor('test') });
      });
      clock = new Date(Date.now() + 24 * 60 * 60_000);
      try {
        await whatsapp('+447700900391', joined.message);
      } finally {
        clock = saved;
      }
      expect(
        await t.admin(
          `select c.id from consents c join party_identifiers i on i.id = c.party_identifier_id where c.kind = 'consent' and c.scope = 'marketing' and i.value = '+447700900391'`,
        ),
      ).toEqual([]);
    });

    it('takes an earlier tick back when the form is sent again unticked', async () => {
      await join({ mobile: '07700 900386', marketingConsent: true });
      const again = await join({ mobile: '07700 900386' });
      await whatsapp('+447700900386', again.message);
      expect(await consented('+447700900386')).toBe(false);
    });
  });

  it('refuses what is not a phone number, and a business that does not exist', async () => {
    const bad = await post(form({ mobile: 'not a number' }));
    expect(bad.status).toBe(422);
    expect(await bad.json()).toEqual({ error: 'phone_invalid' });
    expect((await post(form(), randomUUID())).status).toBe(404);
    expect((await post({ name: 'x' })).status).toBe(400);
  });
});

describe('the count of founding homes', () => {
  it('starts with every founding home left', async () => {
    const view = (await (
      await app().request(`${ORIGIN}${landlordOfferPath(business())}`)
    ).json()) as LandlordOfferView;

    expect(view).toEqual({
      foundingTotal: FOUNDING_OFFER.homes,
      foundingTaken: 0,
      foundingLeft: FOUNDING_OFFER.homes,
    });
  });

  it('drops by the homes of a landlord who joined with a free first month', async () => {
    const context = { businessId: business() };
    const { landlordId, propertyIds } = await withBusiness(t.db, context, async (scope) => {
      const writing = { by: systemActor('test'), createdFrom: 'staff' as const };
      const landlord = await addLandlord(scope, {
        ...writing,
        name: 'Sam Example',
        phone: '+447700900321',
        kind: 'landlord',
      });
      const homes = [];
      for (const address of ['1 Test Road, Beeston, NG9 2AB', '2 Test Road, Beeston, NG9 2AB'])
        homes.push(
          (await addHome(scope, { ...writing, landlordId: landlord.landlordId, address, tenants: [] }))
            .propertyId,
        );
      return { landlordId: landlord.landlordId, propertyIds: homes };
    });
    await joinedPlan(t.db, context, {
      landlordId,
      propertyIds,
      at: clock,
      foundingHomes: FOUNDING_OFFER.homes,
    });

    const view = (await (
      await app().request(`${ORIGIN}${landlordOfferPath(business())}`)
    ).json()) as LandlordOfferView;

    expect(view).toEqual({
      foundingTotal: FOUNDING_OFFER.homes,
      foundingTaken: 2,
      foundingLeft: FOUNDING_OFFER.homes - 2,
    });
  });
});
