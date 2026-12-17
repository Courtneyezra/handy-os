import { randomUUID } from 'node:crypto';
import { HomeRecapSnapshot, systemActor, type LandlordRecapView } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { addressLine, hashLinkToken, homesOf, landlordById, newInvitationToken } from '@handy-os/identity';
import { planHomeIds } from '@handy-os/money';
import { and, desc, eq, gt } from 'drizzle-orm';
import { landlordRecapFacts } from './landlord-recap';

const { businesses, landlordPlans, landlordRecaps, parties } = schema;
const BY = systemActor('landlord_recap');
const LINK_DAYS = 365;

/** Each retry keeps its own link valid, so a recorded send never points at a replaced token. */
export async function issueLandlordRecap(
  scope: BusinessScope,
  input: { planId: string; from: Date; until: Date; now: Date },
): Promise<{ token: string } | null> {
  if (input.until > input.now) throw new RangeError('a recap cannot include future activity');
  const [plan] = await scope.tx
    .select()
    .from(landlordPlans)
    .where(and(eq(landlordPlans.businessId, scope.businessId), eq(landlordPlans.id, input.planId)))
    .for('update');
  if (!plan || plan.status !== 'active' || plan.endsOn) return null;
  const onPlan = new Set(await planHomeIds(scope, plan.id));
  const facts = (
    await landlordRecapFacts(scope, { landlordId: plan.landlordId, from: input.from, until: input.until })
  )
    .filter((home) => onPlan.has(home.propertyId))
    .map(({ address: _, ...home }) => HomeRecapSnapshot.parse(home));
  if (!facts.some((home) => home.repairs || home.sorted || home.visits || home.spentPence)) return null;
  const token = newInvitationToken(scope.businessId);
  const id = randomUUID();
  await scope.tx.insert(landlordRecaps).values({
    id,
    businessId: scope.businessId,
    landlordId: plan.landlordId,
    planId: plan.id,
    fromAt: input.from,
    untilAt: input.until,
    snapshot: facts,
    tokenHash: hashLinkToken(token),
    expiresAt: new Date(input.now.getTime() + LINK_DAYS * 86_400_000),
  });
  await appendEvent(scope, {
    type: 'landlord_recap.issued',
    actor: BY,
    subjectId: id,
    payload: { planId: plan.id },
    idempotencyKey: `landlord_recap.issued:${id}`,
    occurredAt: input.now,
  });
  return { token };
}

/** A recap link grants only its snapshot and never grants edit access to a home. */
export async function landlordRecapOfLink(
  scope: BusinessScope,
  token: string,
  now: Date,
): Promise<LandlordRecapView | null> {
  const [recap] = await scope.tx
    .select()
    .from(landlordRecaps)
    .where(
      and(
        eq(landlordRecaps.businessId, scope.businessId),
        eq(landlordRecaps.tokenHash, hashLinkToken(token)),
        gt(landlordRecaps.expiresAt, now),
      ),
    );
  return recap ? recapView(scope, recap) : null;
}

/** A signed-in landlord can return to the last issued story without retaining its link. */
export async function latestLandlordRecap(
  scope: BusinessScope,
  landlordId: string,
): Promise<LandlordRecapView | null> {
  const [recap] = await scope.tx
    .select()
    .from(landlordRecaps)
    .where(and(eq(landlordRecaps.businessId, scope.businessId), eq(landlordRecaps.landlordId, landlordId)))
    .orderBy(desc(landlordRecaps.untilAt), desc(landlordRecaps.createdAt))
    .limit(1);
  return recap ? recapView(scope, recap) : null;
}

async function recapView(
  scope: BusinessScope,
  recap: typeof landlordRecaps.$inferSelect,
): Promise<LandlordRecapView | null> {
  const landlord = await landlordById(scope, recap.landlordId);
  if (!landlord) return null;
  const [person] = await scope.tx
    .select({ erasedAt: parties.erasedAt })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, landlord.partyId)));
  if (!person || person.erasedAt) return null;
  const current = new Map(
    (await homesOf(scope, landlord.partyId)).map((home) => [
      home.propertyId,
      addressLine(home.address, home.postcode),
    ]),
  );
  const homes = recap.snapshot.flatMap((home) => {
    const address = current.get(home.propertyId);
    return address ? [{ ...HomeRecapSnapshot.parse(home), address }] : [];
  });
  if (!homes.some((home) => home.repairs || home.sorted || home.visits || home.spentPence)) return null;
  const [business] = await scope.tx
    .select({ name: businesses.tradingName })
    .from(businesses)
    .where(eq(businesses.id, scope.businessId));
  return {
    business: business!.name,
    from: recap.fromAt.toISOString(),
    until: recap.untilAt.toISOString(),
    homes,
  };
}
