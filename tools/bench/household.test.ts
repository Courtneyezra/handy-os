/**
 * The playground's New household and per-party threads (HAO-1855, part playground-property-chats,
 * acceptances 1 and 3): the household comes from the builder a golden conversation's `setup.property`
 * uses, and what Handy sends another party lands in that party's thread. Invented people only.
 */
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { resetSpendMeterForTests } from '@handy-os/agents';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { createFakePaymentProvider } from '@handy-os/money';
import { setContractorProfile } from '@handy-os/orchestration';
import { scriptedClient } from '../conversations/fake';
import { openPlay } from '../conversations/harness';
import { buildHousehold } from '../conversations/household';
import { readScenario, SCENARIOS_DIR } from '../conversations/scenario';
import { benchHousehold, householdReplay, partiesOf, threadOf } from './household';

afterEach(resetSpendMeterForTests);

const phones = (first: number) => {
  let next = first;
  return () => `+447700900${String(next++).padStart(3, '0')}`;
};

it('builds a landlord with three homes, a tenant in each let home and a vetted handyman, as setup.property does', async () => {
  const database = await createTestDatabase();
  try {
    const { first: business } = await seedTestBusinesses(database.db);
    const now = () => new Date('2026-12-04T10:00:00Z');
    await withBusiness(database.db, business, (scope) =>
      setContractorProfile(
        scope,
        {
          partyId: business.parties.contractor,
          skills: ['door_fitting'],
          base: { latitude: 52.9548, longitude: -1.1581 },
          radiusMiles: 30,
          by: systemActor('household-test'),
        },
        now(),
      ),
    );
    const { setup, writers } = benchHousehold(1, phones(701));
    const note = await buildHousehold(
      { db: database.db, admin: database.admin, business, payments: createFakePaymentProvider({ now }), now },
      setup,
    );
    expect(note).toBe('property: landlord with 3 homes, 1 on the plan with a saved card');
    const homes = await database.admin(
      `select pr.address->>'line1' as address, p.display_name as tenant,
              exists(select 1 from landlord_plan_homes ph where ph.business_id=pr.business_id
                       and ph.property_id=pr.id and ph.removed_at is null) as on_plan
         from properties pr
         left join tenancies t on t.business_id=pr.business_id and t.property_id=pr.id and t.ended_at is null
         left join parties p on p.business_id=t.business_id and p.id=t.tenant_party_id
        where pr.business_id=$1 and pr.address->>'line1' like '%Test Road' order by 1`,
      [business.businessId],
    );
    expect(homes).toEqual([
      { address: '10 Test Road', tenant: 'Maya Example 1', on_plan: true },
      { address: '11 Test Road', tenant: 'Sam Example 1', on_plan: false },
      { address: '12 Test Road', tenant: null, on_plan: false },
    ]);
    const plan = await database.admin(
      'select status, card_last4 from landlord_plans where business_id=$1 and card_last4 is not null',
      [business.businessId],
    );
    expect(plan).toMatchObject([{ status: 'active' }]);
    expect(plan[0]!.card_last4).toBeTruthy();
    const vetted = await database.admin(
      'select approved_at is not null as vetted from contractor_profiles where business_id=$1',
      [business.businessId],
    );
    expect(vetted).toEqual([{ vetted: true }]);
    expect(writers.map((w) => [w.role, w.home])).toEqual([
      ['landlord', null],
      ['tenant', '10 Test Road, Beeston, NG9 1AA'],
      ['tenant', '11 Test Road, Beeston, NG9 1AA'],
    ]);
    // A second household from the same number source shares no number and no address.
    const next = phones(704);
    const again = benchHousehold(2, next);
    const numbers = [...writers, ...again.writers].map((w) => w.phone);
    expect(new Set(numbers).size).toBe(numbers.length);
    expect(again.setup.homes.map((h) => h.address)).toEqual([
      '20 Test Road, Beeston, NG9 1AA',
      '21 Test Road, Beeston, NG9 1AA',
      '22 Test Road, Beeston, NG9 1AA',
    ]);
  } finally {
    await database.close();
  }
}, 120_000);

// Journey tenant-repair-landlord-approves, as golden conversation 284 plays it with scripted models.
it("puts the price link in the landlord's thread and none in the tenant's", async () => {
  const scenario = readScenario(join(SCENARIOS_DIR, '284-tenant-repair-landlord-gets-the-price.yaml'));
  const property = scenario.setup.property!;
  const tenant = property.homes[0]!.tenant!.phone;
  const landlord = property.landlord.phone;
  const scripted = scriptedClient(scenario);
  const play = await openPlay(scenario, scripted.client, () => createTestDatabase());
  const inbound: { phone: string; at: string; body: string }[] = [];
  const outbound: { to: string; at: string; body: string }[] = [];
  try {
    let at = 0;
    for (const [i, turn] of scenario.turns.entries()) {
      scripted.beforeTurn(turn);
      const { observation: observed } = await play.turn(turn, scenario.turns[i + 1]);
      const stamp = () => new Date(Date.UTC(2026, 11, 4, 10, 0, at++)).toISOString();
      inbound.push({ phone: tenant, at: stamp(), body: 'customer' in turn ? turn.customer.join(' ') : '' });
      // The writer's own replies come back as the turn's replies; the others' as what was sent to them.
      for (const reply of observed.replies) outbound.push({ to: tenant, at: stamp(), body: reply.body });
      for (const [who, replies] of Object.entries(observed.sentTo ?? {}))
        if (who !== 'tenant')
          for (const reply of replies ?? []) outbound.push({ to: landlord, at: stamp(), body: reply.body });
    }
  } finally {
    await play.close();
  }
  const tenantThread = threadOf(tenant, inbound, outbound);
  const landlordThread = threadOf(landlord, inbound, outbound);
  expect(tenantThread.some((m) => m.from === 'handy')).toBe(true);
  expect(tenantThread.map((m) => m.body).join('\n')).not.toMatch(/£|\/q\//);
  expect(
    landlordThread
      .filter((m) => m.from === 'handy')
      .map((m) => m.body)
      .join('\n'),
  ).toMatch(/\/q\//);
  expect(landlordThread.some((m) => m.from === 'customer')).toBe(false);
  // The switch counts what Handy sent each number.
  const parties = partiesOf(
    [],
    [
      { phone: tenant, role: 'tenant', label: 'Tenant', home: null },
      { phone: landlord, role: 'landlord', label: 'Landlord', home: null },
    ],
    outbound,
  );
  expect(parties.map((p) => [p.role, p.sent])).toEqual([
    ['tenant', tenantThread.filter((m) => m.from === 'handy').length],
    ['landlord', landlordThread.length],
  ]);
}, 300_000);

// HAO-1855, part playground-property-flow, acceptance 6: Mark bad on a household's turn saves the household and who wrote each turn.
it('reads a household chat as the case that replays it: the setup, and each turn with its writer, up to the marked one', () => {
  const { setup, writers } = benchHousehold(1, phones(701));
  const tenant = writers[1]!;
  const said = [
    { phone: tenant.phone, at: '2026-12-04T10:00:00.000Z', body: "My back door won't close properly." },
    { phone: tenant.phone, at: '2026-12-04T10:00:01.000Z', body: 'It catches at the bottom.' },
    { phone: writers[0]!.phone, at: '2026-12-04T10:05:00.000Z', body: 'What will it cost?' },
    { phone: tenant.phone, at: '2026-12-04T10:10:00.000Z', body: "I'm in Tuesday." },
  ];
  const replay = householdReplay(setup, writers, said, {
    phone: writers[0]!.phone,
    at: new Date('2026-12-04T10:05:00.300Z'),
  });
  expect(replay.setup.property).toBe(setup);
  expect(replay.setup.as).toEqual({ tenant: tenant.home });
  expect(replay.turns.map((t) => [t.as, t.customer])).toEqual([
    [{ tenant: tenant.home }, ["My back door won't close properly.", 'It catches at the bottom.']],
    ['landlord', ['What will it cost?']],
  ]);
  expect(() =>
    householdReplay(setup, writers, said, { phone: writers[2]!.phone, at: new Date('2026-12-04T10:05:00Z') }),
  ).toThrow(/not one of this household/);
});
