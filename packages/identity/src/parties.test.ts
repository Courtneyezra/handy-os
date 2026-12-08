/**
 * Parties, their addresses and the opt-out ledger kept on them, over two seeded businesses.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor, UNNAMED_PARTY } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { eq } from 'drizzle-orm';
import { parseAddress } from './addresses';
import { liftOptOut, optOutBarring, optOutCovers, optOutsOfParty, recordOptOut } from './consent';
import {
  addIdentifier,
  addressesOfParty,
  confirmPartyName,
  createParty,
  findPartyByAddress,
  partyArrivedFrom,
  replaceIdentifier,
} from './parties';

const TEST = systemActor('test');

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const first = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, seeded.first, work);
const phone = (value: string) => ({ kind: 'phone_e164', value }) as const;

describe('who holds an address', () => {
  it('finds the party by any spelling of their number, in their own business only', async () => {
    const spelt = parseAddress(
      `0${seeded.first.customerPhone.slice(3, 7)} ${seeded.first.customerPhone.slice(7)}`,
    )!;
    expect(await first((scope) => findPartyByAddress(scope, spelt))).toMatchObject({
      partyId: seeded.first.parties.customer,
      identifierId: seeded.first.customerPhoneIdentifierId,
      value: seeded.first.customerPhone,
    });
    expect(await withBusiness(t.db, seeded.second, (scope) => findPartyByAddress(scope, spelt))).toBeNull();
    expect(await first((scope) => findPartyByAddress(scope, phone('+447700900999')))).toBeNull();
  });

  it('follows a merge to the party to use', async () => {
    const merged = await first(async (scope) => {
      const partyId = await createParty(scope, { displayName: 'Duplicate', createdFrom: 'staff', by: TEST });
      await addIdentifier(scope, { partyId, address: phone('+447700900998'), source: 'staff', by: TEST });
      await scope.tx
        .update(schema.parties)
        .set({ mergedIntoPartyId: seeded.first.parties.customer })
        .where(eq(schema.parties.id, partyId));
      // The merge command is a later change; the event here is the seed's own kind.
      await appendEvent(scope, {
        type: 'party.created',
        actor: TEST,
        subjectId: partyId,
        payload: { kind: 'person', createdFrom: 'staff' },
        idempotencyKey: `test:merged:${partyId}`,
      });
      return findPartyByAddress(scope, phone('+447700900998'));
    });
    expect(merged?.partyId).toBe(seeded.first.parties.customer);
  });

  it('a turn arriving from a new address makes a party with it proven; from a known one, proves it once', async () => {
    const arrived = await first((scope) =>
      partyArrivedFrom(scope, {
        address: phone('+447700900997'),
        channel: 'sms',
        createdFrom: 'sms',
        by: TEST,
      }),
    );
    expect(arrived).toMatchObject({ created: true, provenOn: 'sms' });
    const again = await first((scope) =>
      partyArrivedFrom(scope, {
        address: phone('+447700900997'),
        channel: 'whatsapp',
        createdFrom: 'whatsapp',
        by: TEST,
      }),
    );
    expect(again).toMatchObject({ created: false, partyId: arrived.partyId, provenOn: 'sms' });

    // The seed's customer has a number nobody has proven yet.
    const known = await first((scope) =>
      partyArrivedFrom(scope, {
        address: phone(seeded.first.customerPhone),
        channel: 'call',
        createdFrom: 'call',
        by: TEST,
      }),
    );
    expect(known).toMatchObject({ created: false, partyId: seeded.first.parties.customer, provenOn: 'call' });
    const proofs = await t.admin(
      `select type, payload from events where subject_id = $1 and type = 'party.identifier_proven'`,
      [seeded.first.customerPhoneIdentifierId],
    );
    expect(proofs).toEqual([
      {
        type: 'party.identifier_proven',
        payload: { partyId: seeded.first.parties.customer, channel: 'call' },
      },
    ]);
    expect(
      (await first((scope) => addressesOfParty(scope, seeded.first.parties.customer))).map((a) => a.value),
    ).toEqual([seeded.first.customerPhone, seeded.first.customerEmail]);
  });

  it('one address is one party’s: the database refuses it to a second', async () => {
    const taken = first(async (scope) => {
      const partyId = await createParty(scope, { createdFrom: 'staff', by: TEST });
      return addIdentifier(scope, {
        partyId,
        address: phone(seeded.first.customerPhone),
        source: 'staff',
        by: TEST,
      });
    });
    expect(await failure(taken)).toMatch(/party_identifiers_value_key/);
  });

  it('a corrected number replaces the one held, unproven, as one event; the same number again changes nothing', async () => {
    const partyId = await first((scope) =>
      createParty(scope, { displayName: 'Casey Example', createdFrom: 'staff', by: TEST }),
    );
    expect(
      await first((scope) =>
        replaceIdentifier(scope, { partyId, address: phone('+447700900861'), source: 'staff', by: TEST }),
      ),
    ).toEqual({ changed: true });
    expect(
      await first((scope) =>
        replaceIdentifier(scope, { partyId, address: phone('+447700900862'), source: 'staff', by: TEST }),
      ),
    ).toEqual({ changed: true });
    expect(
      await first((scope) =>
        replaceIdentifier(scope, { partyId, address: phone('+447700900862'), source: 'staff', by: TEST }),
      ),
    ).toEqual({ changed: false });
    const held = await first((scope) => addressesOfParty(scope, partyId));
    expect(held.map((a) => [a.value, a.provenOn])).toEqual([['+447700900862', null]]);
    expect(await first((scope) => findPartyByAddress(scope, phone('+447700900861')))).toBeNull();
    const types = await t.admin(`select type from events where subject_id = $1 order by seq`, [
      held[0]!.identifierId,
    ]);
    expect(types.map((r) => r.type)).toEqual(['party.identifier_added', 'party.identifier_changed']);
    // Another party's number is still refused by the database.
    expect(
      await failure(
        first((scope) =>
          replaceIdentifier(scope, {
            partyId,
            address: phone(seeded.first.customerPhone),
            source: 'staff',
            by: TEST,
          }),
        ),
      ),
    ).toMatch(/party_identifiers_value_key/);
  });
});

describe("a party's name", () => {
  it('stores a placeholder given as a name as no name, and refuses one as a confirmed name', async () => {
    const partyId = await first((scope) =>
      createParty(scope, { displayName: ' n/a ', createdFrom: 'call', by: TEST }),
    );
    const [party] = await first((scope) =>
      scope.tx
        .select({ name: schema.parties.displayName })
        .from(schema.parties)
        .where(eq(schema.parties.id, partyId)),
    );
    expect(party?.name).toBe(UNNAMED_PARTY);
    for (const name of ['Unknown', 'unknown', 'Not given', 'caller'])
      await expect(
        first((scope) =>
          confirmPartyName(scope, { partyId, name, by: TEST, idempotencyKey: `test:name:${name}` }),
        ),
      ).rejects.toThrow(TypeError);
  });
});

describe('the opt-out ledger', () => {
  it('reads scope against purpose in one place', () => {
    expect(optOutCovers('marketing', 'marketing')).toBe(true);
    expect(optOutCovers('marketing', 'service_reply')).toBe(false);
    expect(optOutCovers('all', 'service_reply')).toBe(true);
    expect(optOutCovers('all', 'marketing')).toBe(true);
    expect(optOutCovers('all', 'service_reply', { passesDoNotContact: true })).toBe(false);
    // The exception is a service reply's alone.
    expect(optOutCovers('all', 'marketing', { passesDoNotContact: true })).toBe(true);
  });

  it('records one live row per address and scope, and a lift lets sends through again, keeping the row', async () => {
    const tenant = seeded.first.parties.tenant;
    const [identifier] = await first((scope) => addressesOfParty(scope, tenant));
    const by = partyActor(tenant);
    const optOut = { identifierId: identifier!.identifierId, partyId: tenant, scope: 'all' as const, by };
    const recorded = await first((scope) => recordOptOut(scope, optOut));
    expect(recorded.recorded).toBe(true);
    expect(await first((scope) => recordOptOut(scope, optOut))).toEqual({
      consentId: recorded.consentId,
      recorded: false,
    });
    expect(await first((scope) => optOutBarring(scope, tenant, 'service_reply'))).toMatchObject({
      scope: 'all',
    });
    // The other business's tenant, seeded the same way, is untouched.
    expect(
      await withBusiness(t.db, seeded.second, (scope) => optOutsOfParty(scope, seeded.second.parties.tenant)),
    ).toEqual([]);

    const operator = partyActor(seeded.first.parties.operator);
    expect(
      await first((scope) => liftOptOut(scope, { consentId: recorded.consentId, by: operator })),
    ).toEqual({ lifted: true });
    expect(
      await first((scope) => liftOptOut(scope, { consentId: recorded.consentId, by: operator })),
    ).toEqual({ lifted: false });
    expect(await first((scope) => optOutBarring(scope, tenant, 'marketing'))).toBeNull();
    expect(
      await t.admin(`select lifted_by, lifted_at is not null as lifted from consents where id = $1`, [
        recorded.consentId,
      ]),
    ).toEqual([{ lifted_by: operator, lifted: true }]);
    const types = await t.admin<{ type: string }>(
      `select type from events where subject_id = $1 order by seq`,
      [recorded.consentId],
    );
    expect(types.map((e) => e.type)).toEqual(['consent.recorded', 'consent.lifted']);
  });

  it('the seed’s marketing opt-out bars marketing to the customer and nothing else', async () => {
    const customer = seeded.first.parties.customer;
    expect(await first((scope) => optOutBarring(scope, customer, 'marketing'))).toMatchObject({
      scope: 'marketing',
    });
    expect(await first((scope) => optOutBarring(scope, customer, 'service_reply'))).toBeNull();
  });
});

// HAO-651, the captain's choice: a WhatsApp name is used when it reads as a real first name.
describe('a WhatsApp profile name', () => {
  const nameOf = async (partyId: string) =>
    (await t.admin<{ display_name: string }>(`select display_name from parties where id = $1`, [partyId]))[0]!
      .display_name;
  const arrive = (value: string, displayName: string | null) =>
    first((scope) =>
      partyArrivedFrom(scope, {
        address: phone(value),
        channel: 'whatsapp',
        createdFrom: 'whatsapp',
        displayName,
        by: TEST,
      }),
    );

  it('names a new customer only when it reads as a real first name', async () => {
    const real = await arrive('+447700900961', 'Karen');
    expect(await nameOf(real.partyId)).toBe('Karen');
    const business = await arrive('+447700900962', "Dave's Plumbing Ltd");
    expect(await nameOf(business.partyId)).toBe(UNNAMED_PARTY);
    const emoji = await arrive('+447700900963', '🔥 Dave 🔥');
    expect(await nameOf(emoji.partyId)).toBe(UNNAMED_PARTY);
  });

  it('names a caller we only knew by number, and never replaces a name already held', async () => {
    const caller = await first((scope) =>
      partyArrivedFrom(scope, {
        address: phone('+447700900964'),
        channel: 'call',
        createdFrom: 'call',
        by: TEST,
      }),
    );
    expect(await nameOf(caller.partyId)).toBe(UNNAMED_PARTY);
    await arrive('+447700900964', "Dave's Plumbing Ltd");
    expect(await nameOf(caller.partyId)).toBe(UNNAMED_PARTY);
    await arrive('+447700900964', 'Priya');
    expect(await nameOf(caller.partyId)).toBe('Priya');
    await arrive('+447700900964', 'Someone Else');
    expect(await nameOf(caller.partyId)).toBe('Priya');
  });
});
