import { FakeModelClient } from '@handy-os/agents/testing';
import { receiveMessage } from '@handy-os/comms';
import { partyActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import { realPostgres, seedTestBusinesses } from '@handy-os/db/testing';
import { joinedPlan } from '@handy-os/money/testing';
import { addHome, addLandlord, assignRole, endTenancy, liveTenanciesOf } from '@handy-os/identity';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { qualifyIncumbentNightReport } from './r15-incumbent';
import { acceptIncumbentDuty } from './r15-incumbent-custody';
import { linkCorroboration, reviewNoVisitEvidence } from './r15-incumbent-verification';

// The captain's no-visit rules (evidence: a first-hand account plus independent corroboration,
// both bound to the incident and property; reviewer separate from the attestor), applied at the
// incumbent's own owner boundary. Every person, number and time is invented.
const START = Date.parse('2027-04-17T09:00:00.000Z');
const at = (second: number) => new Date(START + second * 1000);
const { events } = schema;

const model = (danger: boolean) =>
  new FakeModelClient({
    router: ({ system }) =>
      system.includes('urgency: none for ordinary work')
        ? {
            intent: 'new_enquiry',
            case_id: null,
            urgency: danger ? 'emergency' : 'none',
            confidence: 0.96,
            entities: { job: 'Kitchen leak', location: null, when: null },
            danger: danger ? 'water' : 'none',
          }
        : { communication: { kind: 'none', confidence: 1 } },
  });

it('incident link: the holder binds a verified co-tenant source and an independent reviewer can rely on it', async () => {
  const pg = await realPostgres();
  try {
    const { first } = await seedTestBusinesses(pg.db);
    const scope = <T>(run: Parameters<typeof withBusiness<T>>[2]) => withBusiness(pg.db, first, run);
    const by = partyActor(first.parties.owner);
    const phones = {
      reporter: '+447700900821',
      coTenant: '+447700900822',
      neighbour: '+447700900823',
    };
    const { landlordId, propertyId } = await scope(async (ctx) => {
      const writer = { by, createdFrom: 'staff' as const };
      const { landlordId } = await addLandlord(ctx, {
        ...writer,
        name: 'Fictional Link Landlord',
        phone: '+447700900820',
        kind: 'landlord',
      });
      const home = await addHome(ctx, {
        ...writer,
        landlordId,
        address: '821 Fixture Lane, Nottingham, NG1 3DF',
        tenants: [
          { name: 'Fictional Link Tenant', phone: phones.reporter },
          { name: 'Fictional Link Co-tenant', phone: phones.coTenant },
        ],
      });
      await addHome(ctx, {
        ...writer,
        landlordId,
        address: '823 Fixture Lane, Nottingham, NG1 3DF',
        tenants: [{ name: 'Fictional Link Neighbour', phone: phones.neighbour }],
      });
      return { landlordId, propertyId: home.propertyId };
    });
    await joinedPlan(pg.db, first, { landlordId, propertyIds: [propertyId], at: at(-3_600) });
    const receive = async (
      from: keyof typeof phones,
      body: string,
      id: string,
      second: number,
      danger = false,
    ) => {
      const result = await receiveMessage(
        pg.db,
        first,
        { channel: 'whatsapp', from: phones[from], to: first.businessPhone, body, providerMessageId: id },
        {
          now: () => at(second),
          recordQualification: qualifyIncumbentNightReport({
            client: model(danger),
            originalDueAt: at(second + 1800),
            verificationRules: 'no-visit-v1',
          }),
        },
      );
      if (result.outcome !== 'recorded') throw new Error(`${id}: ${result.outcome}`);
      return result;
    };
    const coTenantParty = await scope(async (ctx) => {
      const [row] = await ctx.tx
        .select({ partyId: schema.partyIdentifiers.partyId })
        .from(schema.partyIdentifiers)
        .where(eq(schema.partyIdentifiers.value, phones.coTenant));
      // Staff as well as a tenant, so reviewing their own message can be attempted.
      await assignRole(ctx, { partyId: row!.partyId, role: 'admin', by });
      return row!.partyId;
    });
    const { operator, admin, contractor } = first.parties;

    const early = await receive('coTenant', 'It was damp earlier.', 'link-early', 100);
    const reportTurn = await receive(
      'reporter',
      'Water is pouring from under the kitchen sink.',
      'link-report',
      200,
      true,
    );
    const [qualified] = await scope((ctx) =>
      ctx.tx
        .select()
        .from(events)
        .where(and(eq(events.subjectId, reportTurn.turnId), eq(events.type, 'turn.urgent_report_qualified')))
        .orderBy(asc(events.seq)),
    );
    const qualificationId = qualified!.id;
    const reportId = reportTurn.turnId;
    const access = (readerId: string, second: number, id = reportId) => ({
      db: pg.db,
      business: first,
      readerId,
      reportId: id,
      at: at(second),
    });
    const link = (
      readerId: string,
      second: number,
      corroborationTurnId: string,
      evidence = qualificationId,
    ) => linkCorroboration(access(readerId, second), { qualificationId: evidence, corroborationTurnId });
    const review = (
      readerId: string,
      second: number,
      accountTurnId: string,
      corroborationTurnId: string | undefined,
      id = reportId,
    ) =>
      reviewNoVisitEvidence(access(readerId, second, id), {
        qualificationId,
        accountTurnId,
        corroborationTurnId,
      });

    const account = await receive(
      'reporter',
      'The stopcock is off and the floor is dry.',
      'link-account',
      1000,
    );
    const corroboration = await receive('coTenant', 'I live here too. The kitchen is dry.', 'link-co', 1100);
    const neighbour = await receive(
      'neighbour',
      'Mine is fine, I heard something next door.',
      'link-neighbour',
      1150,
    );

    expect(await link(operator, 250, corroboration.turnId)).toBe('not_verifying');
    expect(
      await acceptIncumbentDuty(
        pg.db,
        first,
        operator,
        { reportId, qualificationId, mode: 'primary' },
        at(300),
      ),
    ).toBe('accepted');

    const refused = {
      field: await link(contractor, 1200, corroboration.turnId),
      notHolder: await link(admin, 1200, corroboration.turnId),
      wrongQualification: await link(operator, 1200, corroboration.turnId, account.turnId),
      wrongReport: await linkCorroboration(access(operator, 1200, account.turnId), {
        qualificationId,
        corroborationTurnId: corroboration.turnId,
      }),
      attestorsOwnConversation: await link(operator, 1200, account.turnId),
      otherHome: await link(operator, 1200, neighbour.turnId),
      beforeAcceptance: await link(operator, 1200, early.turnId),
      notAMessage: await link(operator, 1200, qualificationId),
    };
    expect(refused).toEqual({
      field: 'forbidden',
      notHolder: 'not_holder',
      wrongQualification: 'stale',
      wrongReport: 'not_found',
      attestorsOwnConversation: 'not_independent',
      otherHome: 'unbound_corroborator',
      beforeAcceptance: 'stale_corroboration',
      notAMessage: 'unbound_corroborator',
    });

    // Before any link the same source is not bound to the incident.
    expect(await review(admin, 1250, account.turnId, corroboration.turnId)).toBe('unbound_corroboration');
    expect(await link(operator, 1260, corroboration.turnId)).toBe('linked');
    expect(await link(operator, 1261, corroboration.turnId)).toBe('already_linked');

    expect({
      independent: await review(admin, 1300, account.turnId, corroboration.turnId),
      holderIsLinker: await review(operator, 1300, account.turnId, corroboration.turnId),
      corroboratorReviewing: await review(coTenantParty, 1300, account.turnId, corroboration.turnId),
      field: await review(contractor, 1300, account.turnId, corroboration.turnId),
      attestorCited: await review(admin, 1300, account.turnId, account.turnId),
      neighbourUnlinked: await review(admin, 1300, account.turnId, neighbour.turnId),
      missing: await review(admin, 1300, account.turnId, undefined),
    }).toEqual({
      independent: 'corroborated',
      holderIsLinker: 'linker_review',
      corroboratorReviewing: 'self_review',
      field: 'forbidden',
      attestorCited: 'not_independent',
      neighbourUnlinked: 'unbound_corroboration',
      missing: 'missing_corroboration',
    });
    // Nothing is closed: the duty has no disposition, and only the one link was recorded.
    const recorded = await scope((ctx) =>
      ctx.tx
        .select({ type: events.type })
        .from(events)
        .where(
          and(
            eq(events.subjectId, reportId),
            inArray(events.type, ['turn.urgent_corroboration_linked', 'night_visit.made_safe']),
          ),
        ),
    );
    expect(recorded).toEqual([{ type: 'turn.urgent_corroboration_linked' }]);

    // A newer account from the reporter supersedes the old one, and still binds the same source.
    const drip = await receive('reporter', 'It has started dripping again.', 'link-drip', 1900);
    expect(await review(admin, 1905, account.turnId, corroboration.turnId)).toBe('newer_account');
    expect(await review(admin, 1905, drip.turnId, corroboration.turnId)).toBe('corroborated');

    // A newer message from the corroborator makes the linked one stale until it is linked afresh.
    const second = await receive('coTenant', 'Actually I can see drips here too.', 'link-co-2', 1910);
    expect(await review(admin, 1915, drip.turnId, corroboration.turnId)).toBe('stale_corroboration');
    expect(await review(admin, 1915, drip.turnId, second.turnId)).toBe('unbound_corroboration');
    expect(await link(operator, 1920, second.turnId)).toBe('linked');
    expect(await review(admin, 1925, drip.turnId, second.turnId)).toBe('corroborated');

    // The corroborator's tenancy ends: the source no longer sits within their authority at the home.
    await scope(async (ctx) => {
      const [home] = await liveTenanciesOf(ctx, coTenantParty);
      await endTenancy(ctx, { tenancyId: home!.tenancyId, by, at: at(1930) });
    });
    expect(await review(admin, 1935, drip.turnId, second.turnId)).toBe('unbound_corroborator');

    // Another qualified report at the same home since acceptance contradicts the account.
    await receive('reporter', 'Water is now coming through the ceiling below.', 'link-report-2', 1960, true);
    expect(await review(admin, 1965, drip.turnId, second.turnId)).toBe('contradicted');
  } finally {
    await pg.close();
  }
}, 180_000);
