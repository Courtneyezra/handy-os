/**
 * Erasing a landlord or a tenant. The intent is changes 1 and 2 of the approved landlord plan (homes,
 * tenant repairs) under the standing erasure rule: a verified request removes what identifies the person, ends what hangs
 * on them and keeps the record. For a landlord on the plan (change 5, monthly fee: "leaving stops
 * charges") that ends the plan and drops the saved card. An embedded Postgres and the fake card
 * provider; everyone here is invented, on Ofcom's drama
 * numbers.
 */
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  addHome,
  addLandlord,
  addNote,
  issueLandlordLink,
  customerDoorNotes,
  keepJobInPortal,
  loadPrincipal,
  portalLinkPrincipal,
  landlordOfLink,
  liveTenanciesOf,
  noteAccessTenant,
  noteLandlord,
  notesAbout,
  NoteSubjectNotFoundError,
  partyForTypedPhone,
  setAccessNotes,
  setCustomerDoorNotes,
  setPayerName,
} from '@handy-os/identity';
import { createFakePaymentProvider, runLandlordPlanClock } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import { draftAgentQuote, recordTenantDays } from '@handy-os/quoting';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eraseParty } from './erasure';
import { ERASED_NAME, ERASED_WORDS } from './redact';

const writing = { by: systemActor('test'), createdFrom: 'staff' as const };
const now = new Date('2026-10-20T10:00:00Z');
const files = { delete: async () => {} };

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

/** A landlord with one home, one tenant, a note of Ben's and a live link. */
async function aLetHome(n: number) {
  const tenant = { name: `Odalys Brankworth${n}`, phone: `+44770090093${n}` };
  return withBusiness(t.db, business, async (scope) => {
    const landlord = await addLandlord(scope, {
      ...writing,
      name: `Peregrine Ashcombe${n}`,
      phone: `+44770090094${n}`,
      kind: 'landlord',
    });
    const { propertyId } = await addHome(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      address: `${n} Test Road, Beeston, NG9 2AB`,
      tenants: [tenant],
    });
    await noteLandlord(scope, {
      landlordId: landlord.landlordId,
      text: `Peregrine${n} prefers mornings`,
      spoke: true,
      by: writing.by,
    });
    const { token } = await issueLandlordLink(scope, {
      landlordId: landlord.landlordId,
      by: writing.by,
      now,
    });
    const { partyId } = await partyForTypedPhone(scope, { ...writing, ...tenant });
    return { ...landlord, propertyId, tenantPartyId: partyId, token };
  });
}

/** A repair a tenant reported, now closed: the landlord its customer, with the days the tenant gave. */
async function aFinishedRepair(landlordPartyId: string, tenantPartyId: string) {
  return withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Rehang the back door',
      requestedByPartyId: tenantPartyId,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: writing.by,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `test:objective:${objectiveId}`,
    });
    const jobId = randomUUID();
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      customerPartyId: landlordPartyId,
      tenantPartyId,
      stage: 'closed',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: writing.by,
      subjectId: jobId,
      payload: { objectiveId, stage: 'closed' },
      idempotencyKey: `test:job:${jobId}`,
      jobId,
    });
    await recordTenantDays(scope, { jobId, days: [{ day: '2026-10-22', slot: 'am' }], by: writing.by });
    return jobId;
  });
}

/** What the landlord wrote and was quoted for their own job at the let home. */
const LANDLORD_WORDS = {
  title: 'Retile the bathroom wall Peregrine8 had refitted last spring',
  summary: 'Peregrine8 wants the grey tiles from the last refit, ordered by him',
  explanation: 'Peregrine8, this covers retiling the bathroom wall above the bath.',
  payer: 'Ashcombe Lettings Ltd',
};

/**
 * A landlord's own job at the home they let, quoted to them with a payer named, finished, and with
 * their tenant noted on it for the visit, who gave the days they are in.
 */
async function aLandlordsOwnJob(home: Awaited<ReturnType<typeof aLetHome>>) {
  const jobId = randomUUID();
  await withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: LANDLORD_WORDS.title,
      requestedByPartyId: home.partyId,
      propertyId: home.propertyId,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: writing.by,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `test:objective:${objectiveId}`,
    });
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      propertyId: home.propertyId,
      customerPartyId: home.partyId,
      scope: { summary: LANDLORD_WORDS.summary },
      stage: 'closed',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: writing.by,
      subjectId: jobId,
      payload: { objectiveId, stage: 'closed' },
      idempotencyKey: `test:job:${jobId}`,
      jobId,
    });
  });
  const draft = await draftAgentQuote(t.db, business, {
    jobId,
    pricedForPartyId: business.parties.contractor,
    lines: [
      {
        lineKey: 'tiles',
        description: 'Retile the bathroom wall',
        category: 'tiling',
        minutes: 300,
        materials: [],
        confidence: 0.8,
        assumptions: [],
      },
    ],
    openQuestions: [],
    explanation: LANDLORD_WORDS.explanation,
    headline: { contextualHeadline: 'A bathroom wall', jobTopLine: 'A bathroom wall' },
    flexDays: {},
    attemptKey: `test:${jobId}`,
  });
  await withBusiness(t.db, business, async (scope) => {
    await setPayerName(scope, { jobId, name: LANDLORD_WORDS.payer, createdFrom: 'staff', by: writing.by });
    expect(await noteAccessTenant(scope, { jobId, by: writing.by })).toBe(true);
    await recordTenantDays(scope, { jobId, days: [{ day: '2026-10-23', slot: 'pm' }], by: writing.by });
  });
  return { jobId, versionId: draft.versionId };
}

/** The landlord's words and the tenant's days as the job's records hold them now. */
const ownJobRecords = async (jobId: string, versionId: string) =>
  (
    await t.admin<Record<string, unknown>>(
      `select o.title, j.scope->>'summary' as summary, j.tenant_days, v.explanation, payer.display_name as payer
         from jobs j
         join objectives o on o.business_id = j.business_id and o.id = j.objective_id
         join parties payer on payer.business_id = j.business_id and payer.id = j.payer_party_id
         join quote_versions v on v.business_id = j.business_id and v.id = $2
        where j.id = $1`,
      [jobId, versionId],
    )
  )[0];

const erase = (partyId: string) =>
  eraseParty(
    t.db,
    business,
    { partyId, verifiedBy: 'call_back', by: partyActor(business.parties.operator), now },
    { files },
  );

const rows = <T extends Record<string, unknown>>(sql: string, id: string) => t.admin<T>(sql, [id]);

describe('erasing from a let home', () => {
  it('ends a tenant’s tenancy and takes the name they were added under off it', async () => {
    const home = await aLetHome(1);

    expect(await erase(home.tenantPartyId)).toMatchObject({ outcome: 'erased', redacted: { tenancies: 1 } });

    expect(await withBusiness(t.db, business, (scope) => liveTenanciesOf(scope, home.tenantPartyId))).toEqual(
      [],
    );
    const [tenancy] = await rows<{ given_name: string }>(
      'select given_name from tenancies where tenant_party_id = $1',
      home.tenantPartyId,
    );
    expect(tenancy!.given_name).not.toContain('Odalys');
    // The landlord is somebody else: their link and Ben's note stay.
    expect(
      await withBusiness(t.db, business, (scope) => landlordOfLink(scope, home.token, now)),
    ).toMatchObject({ id: home.landlordId });
  });

  it('takes the days and the words off a repair the erased tenant reported, which the landlord paid for', async () => {
    const home = await aLetHome(3);
    const jobId = await aFinishedRepair(home.partyId, home.tenantPartyId);

    expect(await erase(home.tenantPartyId)).toMatchObject({ outcome: 'erased' });

    const [job] = await rows<{ tenant_days: unknown; title: string }>(
      `select j.tenant_days, o.title from jobs j
         join objectives o on o.business_id = j.business_id and o.id = j.objective_id where j.id = $1`,
      jobId,
    );
    expect(job!.tenant_days).toBeNull();
    expect(job!.title).not.toContain('back door');
  });

  // The README's rule: erasing a tenant takes words only off the repairs they reported. A landlord's
  // own job at a home they let gains its tenant at booking (`job.tenant_noted`) and stays theirs.
  it('leaves the landlord’s words on their own job when the tenant noted for its visit is erased, and takes the tenant’s days', async () => {
    const home = await aLetHome(8);
    const { jobId, versionId } = await aLandlordsOwnJob(home);

    expect(await erase(home.tenantPartyId)).toMatchObject({ outcome: 'erased' });

    expect(await ownJobRecords(jobId, versionId)).toEqual({
      title: LANDLORD_WORDS.title,
      summary: LANDLORD_WORDS.summary,
      tenant_days: null,
      explanation: LANDLORD_WORDS.explanation,
      payer: LANDLORD_WORDS.payer,
    });
    const [tenant] = await rows<{ display_name: string }>(
      'select display_name from parties where id = $1',
      home.tenantPartyId,
    );
    expect(tenant!.display_name).toBe(ERASED_NAME);

    // The job is still the landlord's: erasing them takes their words off it.
    expect(await erase(home.partyId)).toMatchObject({ outcome: 'erased' });
    expect(await ownJobRecords(jobId, versionId)).toEqual({
      title: ERASED_WORDS,
      summary: ERASED_WORDS,
      tenant_days: null,
      explanation: ERASED_WORDS,
      payer: ERASED_NAME,
    });
  });

  it('ends an erased landlord’s plan, drops the saved card and takes nothing more', async () => {
    const home = await aLetHome(4);
    let time = now;
    const provider = createFakePaymentProvider({ now: () => time });
    const { planId } = await joinedPlan(t.db, business, {
      landlordId: home.landlordId,
      propertyIds: [home.propertyId],
      at: now,
      provider,
    });
    // The second month fails, so a charge is still waiting on the card.
    provider.declineCards('insufficient_funds');
    time = new Date('2026-11-20T10:00:00Z');
    const money = { db: t.db, context: business, provider };
    await runLandlordPlanClock(money, time);

    expect(await erase(home.partyId)).toMatchObject({ outcome: 'erased' });
    provider.declineCards(null);
    time = new Date('2026-12-21T10:00:00Z');
    await runLandlordPlanClock(money, time);

    expect(provider.cardCharges().map((charge) => charge.amountPence)).toEqual([3000]);
    const [plan] = await rows(
      'select status, end_reason, card_customer, card_method, card_brand, card_last4 from landlord_plans where id = $1',
      planId,
    );
    expect(plan).toEqual({
      status: 'ended',
      end_reason: 'erased',
      card_customer: null,
      card_method: null,
      card_brand: null,
      card_last4: null,
    });
    const charges = await rows<{ status: string }>(
      'select status from landlord_charges where plan_id = $1 order by period_number',
      planId,
    );
    expect(charges.map((charge) => charge.status)).toEqual(['paid', 'void']);
  });

  // The notes table of the approved records plan: erasure removes the words on a person or their home.
  it('removes the office’s notes with the person or home they are on, and takes no new one on them', async () => {
    const home = await aLetHome(7);
    const of = { partyIds: [home.tenantPartyId], propertyIds: [home.propertyId] };
    const read = () =>
      withBusiness(t.db, business, async (scope) => (await notesAbout(scope, of)).map((note) => note.text));
    const write = (about: { partyId: string } | { propertyId: string }, text: string) =>
      withBusiness(t.db, business, (scope) => addNote(scope, { about, text, by: writing.by }));
    await write({ partyId: home.tenantPartyId }, 'Odalys7 works nights.');
    await write({ propertyId: home.propertyId }, 'Dog in the yard.');

    expect(await erase(home.tenantPartyId)).toMatchObject({ outcome: 'erased', redacted: { notes: 1 } });
    // The home is the landlord's, so its note outlives the tenant.
    expect(await read()).toEqual(['Dog in the yard.']);
    await expect(write({ partyId: home.tenantPartyId }, 'Rang again.')).rejects.toThrow(
      NoteSubjectNotFoundError,
    );

    expect(await erase(home.partyId)).toMatchObject({ outcome: 'erased', redacted: { notes: 1 } });
    expect(await read()).toEqual([]);
    const kept = await rows<{ body: string }>(
      'select body from notes where property_id = $1',
      home.propertyId,
    );
    expect(kept.map((note) => note.body)).not.toContain('Dog in the yard.');
  });

  it('stops an erased landlord’s link, removes Ben’s words about them and ends their tenancies', async () => {
    const home = await aLetHome(2);

    expect(await erase(home.partyId)).toMatchObject({ outcome: 'erased', redacted: { landlord_notes: 1 } });

    expect(await withBusiness(t.db, business, (scope) => landlordOfLink(scope, home.token, now))).toBeNull();
    const [note] = await rows<{ body: string }>(
      'select body from landlord_notes where landlord_id = $1',
      home.landlordId,
    );
    expect(note!.body).not.toContain('mornings');
    expect(await withBusiness(t.db, business, (scope) => liveTenanciesOf(scope, home.tenantPartyId))).toEqual(
      [],
    );
  });

  // Piece 4 of the approved landlord offer plan: "erasure and retention cover" the home file.
  it('takes the words off an erased landlord’s home file and keeps the rows, and leaves another landlord’s file alone', async () => {
    const home = await aLetHome(5);
    const other = await aLetHome(6);
    // Written as the landlord's page writes them: the row and its event in one transaction.
    await withBusiness(t.db, business, async (scope) => {
      for (const each of [home, other]) {
        const placeId = randomUUID();
        await scope.tx.insert(schema.homePlaces).values({
          id: placeId,
          businessId: scope.businessId,
          landlordId: each.landlordId,
          propertyId: each.propertyId,
          kind: 'stopcock',
          location: `Behind the larder door of ${each.landlordId}`,
          note: 'Key on the hook',
          updatedBy: writing.by,
        });
        await appendEvent(scope, {
          type: 'home_place.set',
          actor: writing.by,
          subjectId: placeId,
          payload: { propertyId: each.propertyId, kind: 'stopcock' },
          idempotencyKey: `test:place:${placeId}`,
        });
        const photoId = randomUUID();
        await scope.tx.insert(schema.documents).values({
          id: photoId,
          businessId: scope.businessId,
          kind: 'home_item_photo',
          storageKey: `${scope.businessId}/home/${each.propertyId}/item/${photoId}`,
          durability: 'stored',
          contentHash: 'a'.repeat(64),
          retentionClass: 'job_record',
          partyId: each.partyId,
        });
        await appendEvent(scope, {
          type: 'document.recorded',
          actor: writing.by,
          subjectId: photoId,
          payload: { kind: 'home_item_photo' },
          idempotencyKey: `test:photo:${photoId}`,
          partyId: each.partyId,
        });
        const itemId = randomUUID();
        await scope.tx.insert(schema.homeItems).values({
          id: itemId,
          businessId: scope.businessId,
          landlordId: each.landlordId,
          propertyId: each.propertyId,
          item: 'Boiler',
          make: 'Vaillant',
          model: 'ecoTEC',
          year: 2018,
          photoId,
          addedBy: writing.by,
        });
        await appendEvent(scope, {
          type: 'home_item.added',
          actor: writing.by,
          subjectId: itemId,
          payload: { propertyId: each.propertyId },
          idempotencyKey: `test:item:${itemId}`,
        });
      }
    });

    expect(await erase(home.partyId)).toMatchObject({
      outcome: 'erased',
      redacted: { home_places: 1, home_items: 1 },
    });

    const [place] = await rows<{ location: string; note: string; redacted_at: Date | null }>(
      'select location, note, redacted_at from home_places where landlord_id = $1',
      home.landlordId,
    );
    expect(place!.location).not.toContain('larder');
    expect(place!.note).toBe('');
    expect(place!.redacted_at).not.toBeNull();
    const [item] = await rows<{ item: string; make: string; model: string }>(
      'select item, make, model from home_items where landlord_id = $1',
      home.landlordId,
    );
    expect([item!.make, item!.model]).toEqual(['', '']);
    expect(item!.item).not.toBe('Boiler');
    const photos = await t.admin<{ erased_at: Date | null; party_id: string }>(
      "select erased_at, party_id from documents where kind = 'home_item_photo' and party_id in ($1, $2)",
      [home.partyId, other.partyId],
    );
    expect(photos.find((photo) => photo.party_id === home.partyId)!.erased_at).not.toBeNull();
    expect(photos.find((photo) => photo.party_id === other.partyId)!.erased_at).toBeNull();
    const [kept] = await rows<{ location: string; make: string }>(
      'select p.location, i.make from home_places p join home_items i on i.landlord_id = p.landlord_id where p.landlord_id = $1',
      other.landlordId,
    );
    expect(kept).toEqual({ location: `Behind the larder door of ${other.landlordId}`, make: 'Vaillant' });
  });
});

describe('erasing a homeowner who kept a job in Your homes', () => {
  // Intent: the approved homeowner-portal plan, "erasure, retention and two-business tests cover the account".
  it('closes the account, stops its link and withdraws the customer role, keeping the row and its events', async () => {
    const { owner, jobId } = await withBusiness(t.db, business, async (scope) => {
      const { partyId } = await partyForTypedPhone(scope, {
        phone: '+447700900781',
        name: 'Marguerite Holloway',
        createdFrom: 'staff',
        by: writing.by,
      });
      const propertyId = randomUUID();
      const objectiveId = randomUUID();
      const jobId = randomUUID();
      await scope.tx.insert(schema.properties).values({
        id: propertyId,
        businessId: scope.businessId,
        address: { line1: '1 Test Street', town: 'Nottingham' },
        postcode: 'NG1 1AA',
        dedupeKey: `portal-erase-${propertyId}`,
        ownerPartyId: partyId,
      });
      await appendEvent(scope, {
        type: 'property.created',
        actor: writing.by,
        subjectId: propertyId,
        payload: {},
        idempotencyKey: `property.created:${propertyId}`,
      });
      await scope.tx.insert(schema.objectives).values({
        id: objectiveId,
        businessId: scope.businessId,
        title: 'Fix the dripping kitchen tap',
        requestedByPartyId: partyId,
        propertyId,
      });
      await appendEvent(scope, {
        type: 'objective.created',
        actor: writing.by,
        subjectId: objectiveId,
        payload: {},
        idempotencyKey: `objective.created:${objectiveId}`,
      });
      await scope.tx.insert(schema.jobs).values({
        id: jobId,
        businessId: scope.businessId,
        objectiveId,
        propertyId,
        customerPartyId: partyId,
        stage: 'closed',
      });
      await appendEvent(scope, {
        type: 'job.created',
        actor: writing.by,
        subjectId: jobId,
        payload: { objectiveId, stage: 'closed' },
        idempotencyKey: `job.created:${jobId}`,
        jobId,
      });
      return { owner: partyId, jobId };
    });
    expect(jobId).toBeTruthy();
    const kept = await withBusiness(t.db, business, async (scope) => {
      const made = await keepJobInPortal(scope, { jobId: jobId!, by: writing.by, now });
      return made.link!.token;
    });
    expect(
      await withBusiness(t.db, business, (scope) => portalLinkPrincipal(scope, kept, now)),
    ).not.toBeNull();

    expect(await erase(owner)).toMatchObject({ outcome: 'erased' });

    expect(await withBusiness(t.db, business, (scope) => portalLinkPrincipal(scope, kept, now))).toBeNull();
    const [account] = await t.admin<{ left_at: Date | null; link_token_hash: string | null }>(
      `select left_at, link_token_hash from portal_accounts where business_id = $1 and party_id = $2`,
      [business.businessId, owner],
    );
    expect(account!.left_at).not.toBeNull();
    expect(account!.link_token_hash).toBeNull();
    const principal = await withBusiness(t.db, business, (scope) => loadPrincipal(scope, owner));
    expect(principal?.roles ?? []).not.toContain('customer');
  });

  // Intent: the approved homeowner-portal answers, "erasure clears what the customer wrote; office words stay".
  it('takes the door notes the homeowner wrote off a home another customer also books, and leaves the office’s notes and words', async () => {
    const jobAt = async (
      scope: Parameters<typeof partyForTypedPhone>[0],
      phone: string,
      propertyId: string,
    ) => {
      const { partyId } = await partyForTypedPhone(scope, {
        phone,
        name: 'Ingrid Falconer',
        createdFrom: 'staff',
        by: writing.by,
      });
      const objectiveId = randomUUID();
      const jobId = randomUUID();
      await scope.tx.insert(schema.objectives).values({
        id: objectiveId,
        businessId: scope.businessId,
        title: 'Hang a shelf',
        requestedByPartyId: partyId,
        propertyId,
      });
      await appendEvent(scope, {
        type: 'objective.created',
        actor: writing.by,
        subjectId: objectiveId,
        payload: {},
        idempotencyKey: `objective.created:${objectiveId}`,
      });
      await scope.tx.insert(schema.jobs).values({
        id: jobId,
        businessId: scope.businessId,
        objectiveId,
        propertyId,
        customerPartyId: partyId,
        stage: 'closed',
      });
      await appendEvent(scope, {
        type: 'job.created',
        actor: writing.by,
        subjectId: jobId,
        payload: { objectiveId, stage: 'closed' },
        idempotencyKey: `job.created:${jobId}`,
        jobId,
      });
      return partyId;
    };
    const made = await withBusiness(t.db, business, async (scope) => {
      const { partyId: owner } = await partyForTypedPhone(scope, {
        phone: '+447700900782',
        name: 'Marguerite Holloway',
        createdFrom: 'staff',
        by: writing.by,
      });
      const homes: string[] = [];
      for (const n of [1, 2]) {
        const propertyId = randomUUID();
        await scope.tx.insert(schema.properties).values({
          id: propertyId,
          businessId: scope.businessId,
          address: { line1: `${n} Shared Street`, town: 'Nottingham' },
          postcode: 'NG1 1AB',
          dedupeKey: `portal-erase-shared-${propertyId}`,
          ownerPartyId: owner,
        });
        await appendEvent(scope, {
          type: 'property.created',
          actor: writing.by,
          subjectId: propertyId,
          payload: {},
          idempotencyKey: `property.created:${propertyId}`,
        });
        await jobAt(scope, `+44770090079${n}`, propertyId);
        homes.push(propertyId);
      }
      const [writtenHome, officeHome] = homes as [string, string];
      const customer = partyActor(owner);
      await setCustomerDoorNotes(scope, {
        propertyId: writtenHome,
        accessNotes: 'Key under the blue pot',
        parkingNotes: '',
        customer,
      });
      await setCustomerDoorNotes(scope, {
        propertyId: officeHome,
        accessNotes: 'Key under the green pot',
        parkingNotes: '',
        customer,
      });
      await setAccessNotes(scope, {
        propertyId: officeHome,
        accessNotes: 'Alarm code with the office',
        parkingNotes: '',
        by: writing.by,
      });
      await addNote(scope, {
        about: { propertyId: writtenHome },
        text: 'Ben: dog in the garden',
        by: writing.by,
      });
      return { owner, writtenHome, officeHome };
    });

    expect(await erase(made.owner)).toMatchObject({ outcome: 'erased' });

    const door = async (propertyId: string) =>
      (
        await t.admin<{
          access_notes: string | null;
          address: { line1: string } | null;
          redacted_at: Date | null;
        }>(`select access_notes, address, redacted_at from properties where business_id = $1 and id = $2`, [
          business.businessId,
          propertyId,
        ])
      )[0]!;
    const written = await door(made.writtenHome);
    expect(written.access_notes).toBeNull();
    expect(written.redacted_at).toBeNull();
    expect(written.address?.line1).toBe('1 Shared Street');
    expect((await door(made.officeHome)).access_notes).toBe('Alarm code with the office');
    const officeNote = await t.admin<{ redacted_at: Date | null }>(
      `select redacted_at from notes where business_id = $1 and property_id = $2`,
      [business.businessId, made.writtenHome],
    );
    expect(officeNote).toHaveLength(1);
    expect(officeNote[0]!.redacted_at).toBeNull();
    expect(
      await withBusiness(t.db, business, (scope) =>
        customerDoorNotes(scope, { propertyId: made.officeHome, customer: partyActor(made.owner) }),
      ),
    ).toBeNull();
  });
});
