/**
 * The record the desk answers a landlord from (@handy-os/desk `noteLandlordHomes`). Read on every
 * message from the same readers their own page uses, so a chat and the page never disagree.
 */
import { HOME_PAPER_DUE_DAYS, HOME_PAPER_KINDS, type HomePaperKind } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import type { LandlordHomeSummary, LandlordSummary } from '@handy-os/desk';
import { homeVisitPaidFor, ukDay } from '@handy-os/scheduling';
import { and, asc, desc, eq, inArray, isNull, ne } from 'drizzle-orm';
import { homeIssuesOf } from './home-issues';
import { papersOfLandlord } from './home-papers';
import { myPlan, type MyPlanDeps } from './landlord-plan-view';
import { heldBy, landlordOfParty, repairsOf } from './landlord-record';

const { homeVisitChecks, homeVisits, parties, properties } = schema;

/**
 * A manager with more homes than this is told about every one with something open, and about another
 * once they name it, by its street or its postcode.
 */
export const LANDLORD_HOMES_IN_FULL = 15;
/** Finished repairs kept per home beside the open ones, so "was it done?" has an answer. */
const DONE_REPAIRS_SHOWN = 2;

const daysAfter = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

const squashed = (words: string) => words.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** Naming one too many homes only tells a landlord more about their own, so the match is loose. */
function namedIn(address: string, words: string): boolean {
  const parts = address.split(',').map((part) => part.trim());
  const street = parts
    .map((part) => squashed(part.replace(/^(?:(?:flat|apartment|unit|room)\s+)?\d+\w?\b/i, '')))
    .find((part) => part.length > 0);
  const said = squashed(words);
  return [street, squashed(parts.at(-1)!)].some((part) => !!part && said.includes(part));
}

async function visitsAt(
  scope: BusinessScope,
  landlordId: string,
  propertyId: string,
): Promise<Pick<LandlordHomeSummary, 'nextVisit' | 'lastVisit'>> {
  const ofHome = and(
    eq(homeVisits.businessId, scope.businessId),
    eq(homeVisits.landlordId, landlordId),
    eq(homeVisits.propertyId, propertyId),
  );
  const [open] = await scope.tx
    .select()
    .from(homeVisits)
    .where(and(ofHome, ne(homeVisits.status, 'done')));
  let nextVisit: LandlordHomeSummary['nextVisit'] = null;
  // Without a paid plan there is no planned visit to speak of; a booked one is still theirs.
  if (open && (open.status !== 'planned' || (await homeVisitPaidFor(scope, open)))) {
    const [handyman] = open.contractorPartyId
      ? await scope.tx
          .select({ name: parties.displayName })
          .from(parties)
          .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, open.contractorPartyId)))
      : [];
    nextVisit = {
      day: open.day,
      dueOn: open.dueOn,
      half: open.slot === 'am' || open.slot === 'pm' ? open.slot : null,
      handyman: handyman?.name.split(' ')[0] ?? null,
      booked: open.status === 'booked',
    };
  }
  const [last] = await scope.tx
    .select()
    .from(homeVisits)
    .where(and(ofHome, eq(homeVisits.status, 'done')))
    .orderBy(desc(homeVisits.finishedAt))
    .limit(1);
  if (!last) return { nextVisit, lastVisit: null };
  const needsWork = await scope.tx
    .select({ name: homeVisitChecks.name })
    .from(homeVisitChecks)
    .where(
      and(
        eq(homeVisitChecks.businessId, scope.businessId),
        eq(homeVisitChecks.visitId, last.id),
        eq(homeVisitChecks.state, 'needs_work'),
        isNull(homeVisitChecks.redactedAt),
      ),
    )
    .orderBy(asc(homeVisitChecks.position));
  return {
    nextVisit,
    lastVisit: {
      day: ukDay(last.finishedAt!),
      needsWork: needsWork.map((check) => check.name),
      reportSent: !!last.reportSentAt,
    },
  };
}

export async function landlordSummary(
  scope: BusinessScope,
  partyId: string,
  deps: MyPlanDeps,
  now: Date,
  /** What they have written on this conversation: a home they name there is read in full. */
  asked = '',
): Promise<LandlordSummary> {
  const landlord = (await landlordOfParty(scope, partyId))!;
  const plan = await myPlan(scope, partyId, deps, now);
  const held = await heldBy(scope, landlord);
  const repairs = await repairsOf(scope, held, now);
  const wishes = (await homeIssuesOf(scope, landlord.id)).filter(
    (issue) => issue.kind === 'wish' && (issue.status === 'wished' || issue.status === 'next_visit'),
  );
  const today = ukDay(now);
  // The same pick as the page's: of each kind at a home, the paper that runs out last.
  const latest = new Map<string, { propertyId: string; kind: HomePaperKind; dueOn: string }>();
  for (const paper of await papersOfLandlord(scope, landlord.id)) {
    const slot = `${paper.propertyId}:${paper.kind}`;
    if ((latest.get(slot)?.dueOn ?? '') < paper.dueOn) latest.set(slot, paper);
  }
  const noGas = new Set(
    held.addresses.size
      ? (
          await scope.tx
            .select({ id: properties.id })
            .from(properties)
            .where(
              and(
                eq(properties.businessId, scope.businessId),
                inArray(properties.id, [...held.addresses.keys()]),
                eq(properties.noGas, true),
              ),
            )
        ).map((row) => row.id)
      : [],
  );
  const onPlan = new Set(plan.homes.filter((home) => home.onPlan).map((home) => home.propertyId));

  const homes: LandlordHomeSummary[] = [];
  const moreHomes: string[] = [];
  for (const [propertyId, address] of held.addresses) {
    const tenants = held.lived
      .filter((tenancy) => tenancy.propertyId === propertyId && !tenancy.endedAt)
      .map((tenancy) => tenancy.givenName || 'a tenant');
    const papers = HOME_PAPER_KINDS.flatMap((kind) => {
      const paper = latest.get(`${propertyId}:${kind}`);
      if (!paper) return [];
      const state =
        paper.dueOn < today
          ? ('overdue' as const)
          : paper.dueOn <= daysAfter(today, HOME_PAPER_DUE_DAYS)
            ? ('runs out soon' as const)
            : ('in date' as const);
      return [{ kind, dueOn: paper.dueOn, state }];
    });
    const here = repairs.filter((repair) => repair.propertyId === propertyId);
    const home: LandlordHomeSummary = {
      propertyId,
      address,
      onPlan: onPlan.has(propertyId),
      tenants,
      ...(await visitsAt(scope, landlord.id, propertyId)),
      repairs: [
        ...here.filter((repair) => repair.state !== 'done'),
        ...here.filter((repair) => repair.state === 'done').slice(0, DONE_REPAIRS_SHOWN),
      ].map((repair) => ({
        title: repair.title,
        stands:
          repair.state === 'done'
            ? 'done'
            : repair.signOff === 'checking'
              ? 'confirmed by you, Handy is checking it'
              : repair.signOff === 'asked'
                ? 'you asked Handy to look at it'
                : repair.price
                  ? 'price waiting for your yes'
                  : repair.toConfirm
                    ? 'work done, waiting for you to confirm it'
                    : repair.state === 'with_handy'
                      ? 'with us, being priced'
                      : repair.booking?.day
                        ? 'booked'
                        : 'agreed, day to be booked',
        day: repair.state === 'done' || repair.signOff !== 'none' ? null : (repair.booking?.day ?? null),
      })),
      papers,
      // A home with a tenant is let: it needs a gas record unless it has no gas, and the other two.
      missingPapers: tenants.length
        ? (['gas_safety', 'electrical', 'energy'] as const).filter(
            (kind) =>
              !(kind === 'gas_safety' && noGas.has(propertyId)) && !latest.has(`${propertyId}:${kind}`),
          )
        : [],
      wishes: wishes.filter((wish) => wish.propertyId === propertyId).map((wish) => wish.title),
    };
    const open =
      !!home.nextVisit?.booked ||
      home.repairs.some((repair) => repair.stands !== 'done') ||
      home.wishes.length > 0 ||
      home.missingPapers.length > 0 ||
      home.papers.some((paper) => paper.state !== 'in date');
    if (held.addresses.size <= LANDLORD_HOMES_IN_FULL || open || namedIn(address, asked)) homes.push(home);
    else moreHomes.push(address);
  }
  return {
    homes,
    moreHomes,
    plan: {
      open: plan.open,
      status: plan.status,
      monthlyFeePence: plan.monthlyFeePence,
      homesOnPlan: onPlan.size,
      nextCharge: plan.nextCharge,
      owedPence: plan.owed ? plan.owed.pence + (plan.owed.later?.pence ?? 0) : null,
      spendingLimitPence: plan.spendingLimitPence,
      emergencyLimitPence: plan.emergencyLimitPence,
      cardSaved: !!plan.card,
      foundingHomesLeft: plan.foundingHomesLeft,
      endsOn: plan.endsOn,
    },
  };
}
