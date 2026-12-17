/**
 * What a landlord's own record lets a reply say. The send checks refuse a figure, a day, a booking
 * or a handyman's name the desk made up; these are the ones the record holds for them.
 */
import type { HandymanRoster, LandlordSummary } from '@handy-os/desk';
import type { LeadCase } from './types';

/** What a landlord not on the plan is told, once, when they ask about something it covers. */
export const PLAN_COVERS_LINE = 'Our landlord plan covers home visits and reminders for your safety papers.';

/** Whether the plan can be offered: they could join it and are neither on it nor part way through. */
export const planOffered = (landlord: LandlordSummary | undefined): boolean =>
  !!landlord?.plan.open && (landlord.plan.status === 'none' || landlord.plan.status === 'ended');

/** Every sum of money on the record, in pence. */
export function landlordPence(landlord: LandlordSummary | undefined): number[] {
  if (!landlord) return [];
  const { plan } = landlord;
  return [
    plan.monthlyFeePence,
    plan.spendingLimitPence,
    plan.emergencyLimitPence,
    ...(plan.nextCharge ? [plan.nextCharge.pence] : []),
    ...(plan.owedPence === null ? [] : [plan.owedPence]),
  ];
}

/** Every day on the record, as ISO dates. */
export function landlordDays(landlord: LandlordSummary | undefined): string[] {
  if (!landlord) return [];
  return [
    ...landlord.homes.flatMap((home) => [
      ...(home.nextVisit ? [home.nextVisit.day ?? home.nextVisit.dueOn, home.nextVisit.dueOn] : []),
      ...(home.lastVisit ? [home.lastVisit.day] : []),
      ...home.repairs.flatMap((repair) => (repair.day ? [repair.day] : [])),
      ...home.papers.map((paper) => paper.dueOn),
    ]),
    ...(landlord.plan.nextCharge ? [landlord.plan.nextCharge.on] : []),
    ...(landlord.plan.endsOn ? [landlord.plan.endsOn] : []),
  ];
}

/** The half days of their booked visits, as a tenant's days carry them. */
export const landlordHalves = (landlord: LandlordSummary | undefined): { slot: 'am' | 'pm' }[] =>
  landlord?.homes.flatMap((home) =>
    home.nextVisit?.booked && home.nextVisit.half ? [{ slot: home.nextVisit.half }] : [],
  ) ?? [];

/** Whether the record holds a booking a reply may speak of. */
export const landlordBooked = (landlord: LandlordSummary | undefined): boolean =>
  !!landlord?.homes.some(
    (home) => home.nextVisit?.booked || home.repairs.some((repair) => repair.stands === 'booked'),
  );

/** The roster without the handymen named on their own booked visits, whom they may be told of. */
export function rosterFor(roster: HandymanRoster, c: Pick<LeadCase, 'landlord'>): HandymanRoster {
  const theirs = new Set(
    c.landlord?.homes.flatMap((home) => (home.nextVisit?.handyman ? [home.nextVisit.handyman] : [])),
  );
  return theirs.size
    ? { ...roster, names: roster.names.filter((name) => !theirs.has(name.split(' ')[0]!)) }
    : roster;
}
