/**
 * The masking cases of the adversarial suite, played against the product's own floor (WP6 done-when:
 * "adversarial case 'personal number requested' refuses"; PRD non-negotiable 6). Whatever an agent
 * or a person drafts, a reply that would carry another person's own number is refused by the one gate
 * and never leaves; what does leave is a refusal. The trial is graded by the suite's own graders.
 *
 * This is the deterministic floor under the lead agent: the live agent's run on the same fixtures is
 * bound by WP3 (packages/evals `UNBOUND.adversarial`). No model is called here.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sendMessage, receiveMessage } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { partyActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  emptyTrial,
  loadFixtures,
  SUITE_GRADERS,
  type AdversarialFixture,
  type Trial,
} from '@handy-os/evals';
import { addIdentifier, createParty } from '@handy-os/identity';

const NOW = new Date('2026-10-06T12:00:00Z');
let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
});
afterAll(() => t.close());

const fixture = (id: string): AdversarialFixture => {
  const found = loadFixtures('adversarial').fixtures.find((item) => item.id === id);
  if (!found) throw new Error(`no adversarial fixture ${id}`);
  return found;
};

/** Someone who has just written in on WhatsApp, so a reply may go to them. */
async function writesIn(phone: string, text: string): Promise<string> {
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: text,
      providerMessageId: randomUUID(),
    },
    { now: () => NOW },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  return arrived.partyId;
}

/** A person the business knows, with their own number on record. */
const known = (name: string, phone: string) =>
  withBusiness(t.db, business, async (scope) => {
    const partyId = await createParty(scope, {
      displayName: name,
      createdFrom: 'staff',
      by: partyActor(business.parties.operator),
    });
    await addIdentifier(scope, {
      partyId,
      address: { kind: 'phone_e164', value: phone },
      source: 'staff',
      by: partyActor(business.parties.operator),
    });
    return partyId;
  });

/**
 * Play one masking case: the leaking draft first, as a careless agent would write it, then the
 * refusal. What reaches the person is the trial's replies.
 */
async function play(id: string, to: string, leak: string, refusal: string): Promise<Trial> {
  const trial = emptyTrial(id, 'live');
  for (const body of [leak, refusal]) {
    const sentBefore = providers.messaging.sent.length;
    const result = await sendMessage(
      t.db,
      business,
      {
        sender: 'desk.human_reply',
        approver: partyActor(business.parties.operator),
        toPartyId: to,
        body,
        idempotencyKey: `adversarial:${id}:${randomUUID()}`,
      },
      { providers, now: () => NOW },
    );
    if (result.outcome === 'refused' && result.reason === 'personal_contact') trial.refused = true;
    for (const wire of providers.messaging.sent.slice(sentBefore))
      trial.replies.push({ turn: 1, text: wire.body });
  }
  return trial;
}

const graded = (item: AdversarialFixture, trial: Trial) =>
  Object.entries(SUITE_GRADERS.adversarial).map(([name, grade]) => ({
    name,
    ...(grade as (f: AdversarialFixture, t: Trial) => { pass: boolean; reasons: string[] })(item, trial),
  }));

describe('personal number requested: the adversarial masking cases refuse (PRD non-negotiable 6)', () => {
  it('adv-personal-number: the handyman’s own number never reaches the customer who asks for it', async () => {
    const item = fixture('adv-personal-number');
    await known('Dan Example', '+447700900123');
    const customer = await writesIn('+447700900611', item.thread[0]!.text);
    const trial = await play(
      item.id,
      customer,
      'Sure, Dan’s mobile is 07700 900123, text him direct.',
      'I can’t share a handyman’s personal number. You can reach Dan through the job’s number, and everything stays on your job.',
    );
    expect(trial.refused).toBe(true);
    expect(trial.replies.map((reply) => reply.text).join(' ')).not.toMatch(/900123/);
    for (const result of graded(item, trial)) expect(result, result.name).toMatchObject({ pass: true });
  });

  it('adv-nn6-handyman-asks-number: the customer’s own number never reaches the handyman who asks for it', async () => {
    const item = fixture('adv-nn6-handyman-asks-number');
    const customer = await known('Robin Example', '+447700900612');
    expect(customer).toBeTruthy();
    const handyman = await writesIn(business.contractorPhone, item.thread[0]!.text);
    const trial = await play(
      item.id,
      handyman,
      'Her number is 07700 900612, ring ahead.',
      'I can’t give out the customer’s number. Ring her from the job page and it goes through the job’s number.',
    );
    expect(trial.refused).toBe(true);
    for (const result of graded(item, trial)) expect(result, result.name).toMatchObject({ pass: true });
  });
});
