import { randomUUID } from 'node:crypto';
import { conversationControl, ensureConversation, setConversationControl } from '@handy-os/comms';
import { raiseCommunicationRecovery, resolveException } from './exceptions';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  addIdentifier,
  createParty,
  loadPrincipal,
  optOutsOfParty,
  PermissionDeniedError,
  recordOptOut,
} from '@handy-os/identity';
import { allContactStops, liftAllContactStops, liftStop } from './lift-stop';

const BY = systemActor('test-fixture');
const AT = new Date('2026-10-22T09:00:00Z');
/** Drama-range mobiles, one per invented person. */
const PHONES = ['', '+447700900701', '+447700900702', '+447700900703'];

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t.close());

/** An invented person with a drama-range phone and an .invalid email, stopped on both and on marketing. */
const stoppedPerson = (n: number) =>
  withBusiness(t.db, business, async (scope) => {
    const partyId = await createParty(scope, { displayName: 'Ivy Test', createdFrom: 'staff', by: BY });
    const phone = await addIdentifier(scope, {
      partyId,
      address: { kind: 'phone_e164', value: PHONES[n]! },
      source: 'staff',
      by: BY,
    });
    const email = await addIdentifier(scope, {
      partyId,
      address: { kind: 'email', value: `ivy${n}@example.invalid` },
      source: 'staff',
      by: BY,
    });
    for (const identifierId of [phone, email])
      await recordOptOut(scope, { identifierId, partyId, scope: 'all', by: BY });
    await recordOptOut(scope, { identifierId: phone, partyId, scope: 'marketing', by: BY });
    return { partyId, phone, email };
  });

const operator = () =>
  withBusiness(t.db, business, (scope) => loadPrincipal(scope, business.parties.operator));

it('lifts nothing and reports it when an address the stop is on is left unnamed (ruling 131)', async () => {
  const person = await stoppedPerson(1);
  const principal = (await operator())!;
  const outcome = await withBusiness(t.db, business, (scope) =>
    liftStop(scope, {
      principal,
      partyId: person.partyId,
      identifierIds: [person.phone],
      reason: 'sent_in_error',
      at: AT,
    }),
  );
  expect(outcome).toEqual({ outcome: 'not_fully_named', unnamed: 1 });
  const live = await withBusiness(t.db, business, (scope) => optOutsOfParty(scope, person.partyId));
  expect(live.map((o) => o.scope).sort()).toEqual(['all', 'all', 'marketing']);
});

it('lifts every all-contact stop once fully named, with the reason on each event, and keeps marketing', async () => {
  const person = await stoppedPerson(2);
  const principal = (await operator())!;
  const stops = await withBusiness(t.db, business, (scope) => allContactStops(scope, person.partyId));
  expect(stops.map((s) => s.identifierId).sort()).toEqual([person.phone, person.email].sort());
  const outcome = await withBusiness(t.db, business, (scope) =>
    liftStop(scope, {
      principal,
      partyId: person.partyId,
      identifierIds: stops.map((s) => s.identifierId),
      reason: 'misread',
      at: AT,
    }),
  );
  expect(outcome).toEqual({ outcome: 'lifted', lifted: 2 });
  const live = await withBusiness(t.db, business, (scope) => optOutsOfParty(scope, person.partyId));
  expect(live.map((o) => o.scope)).toEqual(['marketing']);
  const events = await t.admin<{ actor: string; payload: unknown }>(
    `select e.actor, e.payload from events e join consents c
       on c.business_id = e.business_id and c.id = e.subject_id
     where e.business_id = $1 and e.type = 'consent.lifted' and c.party_identifier_id = any($2)`,
    [business.businessId, [person.phone, person.email]],
  );
  expect(events).toEqual([
    { actor: `party:${business.parties.operator}`, payload: { reason: 'misread' } },
    { actor: `party:${business.parties.operator}`, payload: { reason: 'misread' } },
  ]);
  const again = await withBusiness(t.db, business, (scope) =>
    liftStop(scope, {
      principal,
      partyId: person.partyId,
      identifierIds: [person.phone],
      reason: 'misread',
      at: AT,
    }),
  );
  expect(again).toEqual({ outcome: 'no_stop' });
});

it('refuses a person without the capability, and an address that is not the person’s', async () => {
  const person = await stoppedPerson(3);
  const contractor = (await withBusiness(t.db, business, (scope) =>
    loadPrincipal(scope, business.parties.contractor),
  ))!;
  await expect(
    withBusiness(t.db, business, (scope) =>
      liftStop(scope, {
        principal: contractor,
        partyId: person.partyId,
        identifierIds: [person.phone, person.email],
        reason: 'sent_in_error',
        at: AT,
      }),
    ),
  ).rejects.toThrow(PermissionDeniedError);
  const principal = (await operator())!;
  await expect(
    withBusiness(t.db, business, (scope) =>
      liftStop(scope, {
        principal,
        partyId: person.partyId,
        identifierIds: [person.phone, person.email, business.customerPhoneIdentifierId],
        reason: 'sent_in_error',
        at: AT,
      }),
    ),
  ).rejects.toThrow(TypeError);
  const live = await withBusiness(t.db, business, (scope) => optOutsOfParty(scope, person.partyId));
  expect(live.filter((o) => o.scope === 'all')).toHaveLength(2);
});

it.each(['desk', 'handyman'] as const)(
  'restores %s after lifting a confirmed uncertain stop, unless control changed',
  async (previousControl) => {
    const principal = (await operator())!;
    for (const changed of [false, true]) {
      await withBusiness(t.db, business, async (scope) => {
        const partyId = await createParty(scope, {
          displayName: 'Test Review',
          createdFrom: 'staff',
          by: BY,
        });
        const phone = await addIdentifier(scope, {
          partyId,
          address: { kind: 'email', value: `${randomUUID()}@example.invalid` },
          source: 'staff',
          by: BY,
        });
        const { conversationId } = await ensureConversation(scope, partyId, BY);
        await setConversationControl(scope, { conversationId, control: previousControl, by: BY });
        const prior = await conversationControl(scope, conversationId);
        await setConversationControl(scope, { conversationId, control: 'human', by: BY });
        const current = await conversationControl(scope, conversationId);
        const card = await raiseCommunicationRecovery(scope, {
          jobId: null,
          conversationId,
          sourceId: randomUUID(),
          failureKind: 'unresolved_hold',
          by: BY,
          communicationReview: {
            requiresConfirmation: true,
            sourceTurnIds: [randomUUID()],
            proposedKind: 'all_contact',
            confidence: 0.5,
            threshold: 0.9,
            previousControl,
            previousRevision: prior.revision,
            reviewRevision: current.revision,
          },
        });
        await recordOptOut(scope, { identifierId: phone, partyId, scope: 'all', by: BY });
        await resolveException(scope, {
          key: card.key,
          resolution: 'cleared',
          communicationDecision: 'confirm_opt_out',
          by: BY,
        });
        if (changed) {
          await setConversationControl(scope, { conversationId, control: previousControl, by: BY });
          await setConversationControl(scope, { conversationId, control: 'human', by: BY });
        }
        expect(
          await liftStop(scope, { principal, partyId, identifierIds: [phone], reason: 'misread', at: AT }),
        ).toEqual({ outcome: 'lifted', lifted: 1 });
        expect((await conversationControl(scope, conversationId)).control).toBe(
          changed ? 'human' : previousControl,
        );
      });
    }
  },
);

// Ruling 271: the customer's own clear yes lifts the stop through the same lift, unchecked, naming
// every address it is on. A card already open when the stop took the thread lived beside the control
// it goes back to; only one raised since the stop keeps the thread with a person.
it.each([false, true])(
  'lifts every stop for the customer, and a card raised since the stop keeps the thread: %s',
  async (since) => {
    await withBusiness(t.db, business, async (scope) => {
      const partyId = await createParty(scope, { displayName: 'Test Resume', createdFrom: 'staff', by: BY });
      const phone = await addIdentifier(scope, {
        partyId,
        address: { kind: 'email', value: `${randomUUID()}@example.invalid` },
        source: 'staff',
        by: BY,
      });
      const { conversationId } = await ensureConversation(scope, partyId, BY);
      await setConversationControl(scope, { conversationId, control: 'desk', by: BY });
      const prior = await conversationControl(scope, conversationId);
      const other = () =>
        raiseCommunicationRecovery(scope, {
          jobId: null,
          conversationId,
          sourceId: randomUUID(),
          failureKind: 'unresolved_hold',
          by: BY,
        });
      if (!since) await other();
      await setConversationControl(scope, { conversationId, control: 'human', by: BY });
      const current = await conversationControl(scope, conversationId);
      await raiseCommunicationRecovery(scope, {
        jobId: null,
        conversationId,
        sourceId: randomUUID(),
        failureKind: 'unresolved_hold',
        by: BY,
        communicationReview: {
          requiresConfirmation: false,
          sourceTurnIds: [randomUUID()],
          proposedKind: 'all_contact',
          confidence: 1,
          threshold: 0.9,
          previousControl: 'desk',
          previousRevision: prior.revision,
          reviewRevision: current.revision,
        },
      });
      await recordOptOut(scope, { identifierId: phone, partyId, scope: 'all', by: BY });
      if (since) await other();
      expect(
        await liftAllContactStops(scope, {
          partyId,
          reason: 'customer_asked_to_resume',
          by: partyActor(partyId),
          at: AT,
        }),
      ).toEqual({ outcome: 'lifted', lifted: 1 });
      expect(await optOutsOfParty(scope, partyId)).toEqual([]);
      expect((await conversationControl(scope, conversationId)).control).toBe(since ? 'human' : 'desk');
    });
  },
);
