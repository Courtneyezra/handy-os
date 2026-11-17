/**
 * Ruling 276 over the embedded database: while the job's offer to a handyman is open, the case the
 * lead reads names nobody and says none has accepted; the reply guard knows his name and refuses
 * the production reply "Your job has been offered to <him>, who'll be the one doing it."; once he
 * accepts, the case names him and the guard lets his name through. Invented people only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderCase, stateConfigMap, type LeadCase } from '@handy-os/agents';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadCaseFile, unacceptedHandymanNamed } from '@handy-os/desk';
import { loadPrincipal } from '@handy-os/identity';
import { respondToOffer, startOfferChain } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob, milesNorth } from '@handy-os/orchestration/testing';
import { leadAgentFor } from './lead-agent';

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

const T0 = new Date('2026-10-06T09:00:00Z');
const PRODUCTION = "Your job has been offered to Ezekiel, who'll be the one doing it.";

describe('a job offered to a handyman who has not accepted (ruling 276)', () => {
  it('names nobody to the lead until he accepts, and the guard refuses his name until then', async () => {
    const handyman = await addTestHandyman(t.db, business, {
      skills: ['skill_named'],
      base: milesNorth(1),
      now: T0,
      displayName: 'Ezekiel Testerton',
    });
    const jobId = await addTestJob(t.db, business, {
      priced: true,
      skills: ['skill_named'],
      customerPartyId: business.parties.customer,
    });
    const step = await withBusiness(t.db, business, (scope) =>
      startOfferChain(scope, { jobId, by: systemActor('desk') }, T0),
    );
    if (step.outcome !== 'offered') throw new Error(`expected an offer, got ${step.outcome}`);

    const stored = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, business.caseFileId));
    if (!stored) throw new Error('missing seed case');
    const read: LeadCase = {
      caseId: stored.file.id,
      jobId,
      state: 'quoted',
      thread: [{ n: 1, from: 'customer', text: 'Who is doing my job?', at: null, media: [] }],
      channel: 'whatsapp',
      window: { open: true },
      identity: { proven: true },
      workingHours: true,
      brief: { category: null, fields: {}, questions: [] },
      questionsAsked: 0,
      callOffered: false,
      prefersText: false,
      spokeToPerson: false,
      quote: null,
      repliesToday: 0,
      humanHoldsThread: false,
    };
    const lead = leadAgentFor(t.db, business, () => T0);
    const config = stateConfigMap().get('quoted')!;

    // The offer is open: the case carries no name and says none has accepted.
    const offered = await lead.enrich!(stored.file, read);
    expect(offered.handyman).toEqual({ accepted: null });
    const words = renderCase(offered, 'inbound', config);
    expect(words).toMatch(/no handyman has accepted this job yet/);
    expect(words).not.toMatch(/Ezekiel|Testerton/);
    // The guard alone knows his name, and refuses it.
    const open = await lead.ports(stored.file, offered).handymen!();
    expect(open.names).toContain('Ezekiel Testerton');
    expect(open.accepted).toBeNull();
    expect(unacceptedHandymanNamed(PRODUCTION, open)).toBe('Ezekiel');

    // He accepts: now he is the one doing it, and may be named.
    const by = (await withBusiness(t.db, business, (scope) => loadPrincipal(scope, handyman)))!;
    await withBusiness(t.db, business, (scope) =>
      respondToOffer(scope, { offerId: step.offerId, response: 'accepted', by }, T0),
    );
    const accepted = await lead.enrich!(stored.file, read);
    expect(accepted.handyman).toEqual({ accepted: 'Ezekiel' });
    expect(renderCase(accepted, 'inbound', config)).toMatch(/Ezekiel has accepted this job/);
    const taken = await lead.ports(stored.file, accepted).handymen!();
    expect(taken.accepted).toBe('Ezekiel Testerton');
    expect(unacceptedHandymanNamed("Good news, Ezekiel's taking your job.", taken)).toBeNull();
  });
});
