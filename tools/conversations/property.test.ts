/**
 * Golden conversations that start from a Handy Property household (HAO-1855, part
 * playground-property-setup): `setup.property`, `setup.as` and a turn's own `as:`, and a check
 * aimed with `to:`. Scripted models only; the household is invented, on drama numbers.
 */
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { resetSpendMeterForTests } from '@handy-os/agents';
import { evaluate, type Reply, type TurnObservation } from './checks';
import { scriptedClient } from './fake';
import { openPlay } from './harness';
import { parseCheck, readScenario, SCENARIOS_DIR, type Scenario } from './scenario';

afterEach(resetSpendMeterForTests);

const repair = () => readScenario(join(SCENARIOS_DIR, '284-tenant-repair-landlord-gets-the-price.yaml'));

/** The 284 household with a second home, on the landlord's plan, and the landlord replying last. */
function householdScenario(): Scenario {
  const scenario = repair();
  const property = scenario.setup.property!;
  return {
    ...scenario,
    setup: {
      ...scenario.setup,
      property: {
        ...property,
        homes: [
          ...property.homes,
          {
            address: '9 Test Lane, Beeston, NG9 2AC',
            tenant: { name: 'Sam Example', phone: '+447700900973' },
            on_plan: true,
          },
        ],
      },
    },
    turns: [
      ...scenario.turns.slice(0, 1),
      {
        customer: ['Yes, go ahead please.'],
        media: [],
        afterSeconds: null,
        channel: null,
        as: 'landlord',
        note: null,
        ifAsked: false,
        expect: { sample: ['Thanks, noted.'], checks: [], critical: [] },
      },
    ],
  };
}

it('puts a landlord, their homes and tenants, a plan with a saved card and a vetted handyman on record', async () => {
  const scenario = householdScenario();
  const play = await openPlay(scenario, scriptedClient(scenario).client);
  try {
    const id = play.businessId;
    const homes = await play.peek<{ postcode: string; tenant: string | null; on_plan: boolean }>(
      `select pr.postcode, p.display_name as tenant,
              exists(select 1 from landlord_plan_homes ph where ph.business_id=pr.business_id
                       and ph.property_id=pr.id and ph.removed_at is null) as on_plan
         from properties pr
         left join tenancies t on t.business_id=pr.business_id and t.property_id=pr.id and t.ended_at is null
         left join parties p on p.business_id=t.business_id and p.id=t.tenant_party_id
        where pr.business_id=$1 and pr.postcode like 'NG9%' order by pr.postcode`,
      [id],
    );
    expect(homes).toEqual([
      { postcode: 'NG9 2AB', tenant: 'Maya Example', on_plan: false },
      { postcode: 'NG9 2AC', tenant: 'Sam Example', on_plan: true },
    ]);
    const [plan] = await play.peek<{ status: string; card_last4: string | null }>(
      `select pl.status, pl.card_last4 from landlord_plans pl join landlords l on l.business_id=pl.business_id and l.id=pl.landlord_id
        join parties p on p.business_id=l.business_id and p.id=l.party_id where pl.business_id=$1 and p.display_name='Robin Example'`,
      [id],
    );
    expect(plan).toMatchObject({ status: 'active' });
    expect(plan!.card_last4).toBeTruthy();
    const [landlord] = await play.peek<{ name: string; email: string | null }>(
      `select p.display_name as name,
              (select value from party_identifiers i where i.business_id=l.business_id and i.party_id=l.party_id and i.kind='email') as email
         from landlords l join parties p on p.business_id=l.business_id and p.id=l.party_id where l.business_id=$1 and p.display_name='Robin Example'`,
      [id],
    );
    expect(landlord).toEqual({ name: 'Robin Example', email: 'robin@example.invalid' });
    const [handyman] = await play.peek<{ vetted: boolean; skills: string[] }>(
      'select approved_at is not null as vetted, skills from contractor_profiles where business_id=$1',
      [id],
    );
    expect(handyman).toEqual({ vetted: true, skills: ['door_fitting'] });
  } finally {
    await play.close();
  }
}, 300_000);

it('reads the tenant who writes first, and the landlord who writes next, as those parties', async () => {
  const scenario = householdScenario();
  const play = await openPlay(scenario, scriptedClient(scenario).client);
  try {
    const writers: string[] = [];
    for (const [i, turn] of scenario.turns.entries()) {
      await play.turn(turn, scenario.turns[i + 1]);
      const [who] = await play.peek<{ name: string }>(
        'select display_name as name from parties where business_id=$1 and id=$2',
        [play.businessId, play.partyId()],
      );
      writers.push(who!.name);
    }
    expect(writers).toEqual(['Maya Example', 'Robin Example']);
    const inbound = await play.peek<{ name: string }>(
      `select p.display_name as name from turns t
         join conversations c on c.business_id=t.business_id and c.id=t.conversation_id
         join parties p on p.business_id=c.business_id and p.id=c.party_id
        where t.business_id=$1 and t.direction='inbound' and t.delivery_id like 'SM%' order by t.occurred_at`,
      [play.businessId],
    );
    expect(inbound.map((row) => row.name)).toEqual(['Maya Example', 'Robin Example']);
  } finally {
    await play.close();
  }
}, 300_000);

it('reads a check aimed with to: against what that party was sent, not the writer', () => {
  const say = (body: string, quoteLink = false): Reply => ({
    body,
    channel: 'whatsapp',
    lines: [],
    template: null,
    turnId: body,
    quoteLink,
  });
  const turn: TurnObservation = {
    replies: [say("We're sending the price to your landlord.")],
    sentTo: {
      tenant: [say("We're sending the price to your landlord.")],
      landlord: [say('Your quote is ready: https://quotes.example.invalid/q/abc123', true)],
    },
    cards: [],
    held: [],
  } as unknown as TurnObservation;
  expect(evaluate(parseCheck('to:tenant:no_price'), turn).pass).toBe(true);
  expect(evaluate(parseCheck('to:landlord:has_quote_link'), turn).pass).toBe(true);
  // The tenant was sent no link, and a price to the tenant fails: each party is read on its own.
  expect(evaluate(parseCheck('to:tenant:has_quote_link'), turn).pass).toBe(false);
  const priced = { ...turn, sentTo: { ...turn.sentTo, tenant: [say('That will be £85.')] } };
  expect(evaluate(parseCheck('to:tenant:no_price'), priced).pass).toBe(false);
  expect(() => parseCheck('to:neighbour:no_price')).toThrow(/tenant or landlord/);
});
