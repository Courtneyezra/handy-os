/**
 * The offer pack on a database (PRD requirement 16): the brief, Ben's call summary with contact
 * details taken out, the draft quote's time and materials, and the days with their route reason;
 * only for the handyman the offer is open to, and only while it is open. A late or second accept is
 * refused with a reason. Fakes only.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { ensureConversation } from '@handy-os/comms';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createCaseFile, recordFact } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { loadPrincipal, type Principal } from '@handy-os/identity';
import * as quoting from '@handy-os/quoting';
import { offerPack, offerRefusalReason } from './offer-pack';
import { expireOffer, respondToOffer, startOfferChain, OfferClosedError, OfferNotFoundError } from './offers';
import { addTestHandyman, addTestJob, milesNorth } from './testing';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

/** Tuesday 6 October 2026, 10:00 in the UK. */
const NOW = new Date('2026-10-06T09:00:00Z');
const DESK = systemActor('desk');
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

let n = 0;
const newSkill = () => `pack_skill_${++n}`;
const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const who = async (partyId: string): Promise<Principal> =>
  (await inFirst((scope) => loadPrincipal(scope, partyId)))!;

async function offeredJob() {
  const skill = newSkill();
  const near = await addTestHandyman(t.db, seeded.first, { skills: [skill], base: milesNorth(1), now: NOW });
  const far = await addTestHandyman(t.db, seeded.first, { skills: [skill], base: milesNorth(3), now: NOW });
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    skills: [skill],
    priced: true,
  });
  const step = await inFirst((scope) => startOfferChain(scope, { jobId, by: DESK }, NOW));
  if (step.outcome !== 'offered') throw new Error('expected an offer');
  return {
    near,
    far,
    nearBy: await who(near),
    farBy: await who(far),
    jobId,
    offerId: step.offerId,
    expiresAt: step.expiresAt,
  };
}

/** Ben's confirmed notes from the call, on the job's case, as the call bridge records them. */
async function benNoted(jobId: string, job: string) {
  await inFirst(async (scope) => {
    const customer = seeded.first.parties.customer;
    const conversation = await ensureConversation(scope, customer, DESK);
    const { file, turn } = openConversation(
      { personId: customer, text: 'Fence blew down' },
      { now: () => NOW, newId: () => randomUUID() },
    );
    const bridgeId = randomUUID();
    const noted = recordFact(file, {
      key: `call_record:${bridgeId}`,
      value: JSON.stringify({ name: 'Robin Example', postcode: 'NG5 1AB', job, fit: 'clear' }),
      source: { kind: 'thread', turnId: turn.id },
      by: 'ben',
    });
    if (!noted.ok) throw new Error(noted.reason);
    await createCaseFile(scope, {
      file,
      conversationId: conversation.conversationId,
      partyId: customer,
      jobId,
      by: DESK,
    });
  });
}

describe('the offer pack (PRD requirement 16)', () => {
  it('shows the brief, Ben’s call summary without contact details, the draft quote and the days with their route reason', async () => {
    const { nearBy, jobId, offerId } = await offeredJob();
    await benNoted(
      jobId,
      'Robin Example wants two fence panels replaced; call 07700 900123; 12 Elm Grove NG5 1AB',
    );
    const pack = await inFirst((scope) => offerPack(scope, { offerId, by: nearBy }, NOW));
    expect(pack).toMatchObject({ offerId, jobId, brief: { title: expect.any(String) } });
    expect(pack.callSummary).toBe(
      'the customer wants two fence panels replaced; call [number removed]; [address removed] NG5',
    );
    expect(pack.draftQuote.length).toBeGreaterThan(0);
    expect(pack.draftQuote.every((line) => line.minutes > 0)).toBe(true);
    expect(JSON.stringify(pack.draftQuote)).not.toMatch(/Pence|£/);
    expect(pack.suggestedDays.length).toBeGreaterThan(0);
    expect(pack.suggestedDays[0]).toMatchObject({
      day: '2026-10-06',
      reason: 'A clear day: this would be your first job',
    });
  });

  it('removes contact details from quote descriptions and material names', async () => {
    const { nearBy, jobId, offerId } = await offeredJob();
    const quotes = await inFirst((scope) => quoting.loadCurrentQuoteVersions(scope, [jobId]));
    const quote = quotes.get(jobId)!;
    quote.lines[0]!.description = 'Repair gate; call (07700) 900123 or robin@example.invalid';
    quote.lines[0]!.materials = [
      {
        skuId: null,
        skuCode: null,
        name: 'Panel; call 07700.900.123 or robin@example.invalid',
        quantity: 2,
        unitCostPence: 100,
      },
    ];
    const reader = vi.spyOn(quoting, 'loadCurrentQuoteVersions').mockResolvedValueOnce(quotes);
    try {
      const pack = await inFirst((scope) => offerPack(scope, { offerId, by: nearBy }, NOW));
      expect(pack.draftQuote[0]).toEqual({
        description: 'Repair gate; call [number removed] or [email removed]',
        minutes: quote.lines[0]!.minutes,
        materials: [{ name: 'Panel; call [number removed] or [email removed]', quantity: 2 }],
      });
    } finally {
      reader.mockRestore();
    }
  });

  it('gives no pack to anyone but the handyman it is open to, and none once it has closed', async () => {
    const { nearBy, farBy, offerId, expiresAt } = await offeredJob();
    await expect(inFirst((scope) => offerPack(scope, { offerId, by: farBy }, NOW))).rejects.toBeInstanceOf(
      OfferNotFoundError,
    );
    await expect(
      inFirst((scope) => offerPack(scope, { offerId, by: nearBy }, expiresAt)),
    ).rejects.toBeInstanceOf(OfferClosedError);
  });

  it('a suggested day near work he already has says so, with the area and never a door', async () => {
    const { near, far, nearBy, farBy, jobId: first, offerId } = await offeredJob();
    await inFirst((scope) => respondToOffer(scope, { offerId, response: 'accepted', by: nearBy }, later(1)));
    // A second job for him, next door to the first.
    const skill = (
      await t.admin<{ s: string[] }>('select skills as s from contractor_profiles where party_id = $1', [
        near,
      ])
    )[0]!.s[0]!;
    const second = await addTestJob(t.db, seeded.first, {
      customerPartyId: seeded.first.parties.customer,
      skills: [skill],
      priced: true,
      location: milesNorth(0.1),
    });
    let step = await inFirst((scope) => startOfferChain(scope, { jobId: second, by: DESK }, later(2)));
    // Fairness may put it to the other handyman first, who has had no job yet: he says no.
    if (step.outcome === 'offered' && step.contractorPartyId === far) {
      const offered = step.offerId;
      const answer = await inFirst((scope) =>
        respondToOffer(scope, { offerId: offered, response: 'declined', by: farBy }, later(2)),
      );
      if (answer.response !== 'declined' || !answer.next) throw new Error('expected a decline');
      step = answer.next;
    }
    if (step.outcome !== 'offered' || step.contractorPartyId !== near)
      throw new Error('expected an offer to him');
    const pack = await inFirst((scope) => offerPack(scope, { offerId: step.offerId, by: nearBy }, later(3)));
    const grouped = pack.suggestedDays.find((day) => day.grouped);
    expect(grouped?.reason).toMatch(/^Near your 1 job( in [^,]+)? that day/);
    expect(grouped?.reason).not.toMatch(/\d+ [A-Z][a-z]+ (Road|Street|Lane|Grove)/);
    expect(first).not.toBe(second);
  });
});

describe('accept takes the job; a second accept is refused with a reason', () => {
  it('the first yes holds the job; a late yes from the handyman whose time ran out is told the job was taken', async () => {
    const { near, nearBy, farBy, offerId, expiresAt } = await offeredJob();
    const lapsed = await inFirst((scope) => expireOffer(scope, { offerId }, expiresAt));
    if (lapsed.next?.outcome !== 'offered') throw new Error('expected the next offer');
    const nextOffer = lapsed.next.offerId;
    await inFirst((scope) =>
      respondToOffer(scope, { offerId: nextOffer, response: 'accepted', by: farBy }, later(40)),
    );
    const refused = await inFirst((scope) =>
      respondToOffer(scope, { offerId, response: 'accepted', by: nearBy }, later(41)).catch(
        (e: unknown) => e,
      ),
    );
    expect(refused).toBeInstanceOf(OfferClosedError);
    expect(await inFirst((scope) => offerRefusalReason(scope, { offerId, partyId: near }, refused))).toBe(
      'taken',
    );
  });

  it('a yes after the time ran out, with nobody holding the job yet, is told it expired', async () => {
    const { near, nearBy, offerId, expiresAt } = await offeredJob();
    const refused = await inFirst((scope) =>
      respondToOffer(scope, { offerId, response: 'accepted', by: nearBy }, expiresAt).catch(
        (e: unknown) => e,
      ),
    );
    expect(await inFirst((scope) => offerRefusalReason(scope, { offerId, partyId: near }, refused))).toBe(
      'expired',
    );
  });
});
