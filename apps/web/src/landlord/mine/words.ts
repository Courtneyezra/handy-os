/** How the signed-in landlord's page says what the record holds. Only what is recorded is claimed. */
import {
  HOME_PLACE_KINDS,
  type HomeFileView,
  type HomePaperKind,
  type MyCost,
  type MyHome,
  type MyPaper,
  type MyRepair,
} from '@handy-os/contracts';
import { dateWords, SLOT_WORDS, visitDayWords } from '../../visits/words';
import { money } from './money';

export const STATE_CHIP: Readonly<Record<MyRepair['state'], { tone: 'a' | 'g' | 's'; words: string }>> = {
  needs_yes: { tone: 'a', words: 'Needs your yes' },
  with_handy: { tone: 's', words: 'Handy is on it' },
  booked: { tone: 'g', words: 'Booked' },
  done: { tone: 'g', words: 'Done' },
};

/** The chip a repair wears: a confirm or dispute still being looked at is not yet Done or Booked. */
export function chipOf(repair: MyRepair): { tone: 'a' | 'g' | 's'; words: string } {
  if (repair.signOff === 'checking') return { tone: 's', words: 'Handy is checking it' };
  if (repair.signOff === 'asked') return { tone: 's', words: 'Handy is looking at it' };
  if (repair.state === 'done' && repair.invoicePence !== null)
    return repair.owedPence > 0 ? { tone: 'a', words: 'Payment due' } : { tone: 'g', words: 'Done and paid' };
  return STATE_CHIP[repair.state];
}

export const STEP_WORDS: Readonly<Record<MyRepair['step'], string>> = {
  reported: 'Reported',
  priced: 'Priced',
  booked: 'Booked',
  done: 'Done',
};

export const PAPER_WORDS: Readonly<Record<HomePaperKind, string>> = {
  gas_safety: 'Gas safety certificate',
  electrical: 'Electrical safety report',
  energy: 'Energy certificate',
  licence: 'Council licence',
};

const PAPER_SHORT: Readonly<Record<HomePaperKind, string>> = {
  gas_safety: 'Gas check',
  electrical: 'Electrical check',
  energy: 'Energy certificate',
  licence: 'Council licence',
};

export const firstName = (name: string): string => name.split(' ')[0]!;

/** What a home's file holds, said on its fold, so a landlord knows what is missing before opening it. */
export function fileWords(file: HomeFileView): string {
  const listed = file.inventory.length;
  if (file.places.length === 0 && listed === 0) return 'Nothing on file yet';
  const places = `${file.places.length} of ${HOME_PLACE_KINDS.length} places on file`;
  return listed === 0 ? places : `${places}, ${listed} ${listed === 1 ? 'item' : 'items'} listed`;
}

const ukDayOfInstant = (iso: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date(iso));
export const instantDate = (iso: string): string => dateWords(ukDayOfInstant(iso));

/** The one line about a home's papers, and whether it is a date to act on. */
export function papersLine(papers: readonly MyPaper[]): { words: string; due: boolean } {
  const next = papers.find((paper) => paper.due);
  if (next)
    return {
      words: `${PAPER_SHORT[next.kind]} ${next.overdue ? 'was due' : 'due'} ${dateWords(next.dueOn)}`,
      due: true,
    };
  return { words: papers.length ? 'Papers: all in date' : 'No papers kept yet', due: false };
}

export const openWords = (home: MyHome): string =>
  home.openRepairs
    ? `${home.openRepairs} ${home.openRepairs === 1 ? 'repair' : 'repairs'} open`
    : 'Nothing open';

export const tenantDaysWords = (days: NonNullable<MyRepair['price']>['days']): string =>
  days
    .map(({ day, slot }) => (slot ? `${visitDayWords(day)}, ${SLOT_WORDS[slot]}` : visitDayWords(day)))
    .join(' or ');

export function bookedWords(repair: MyRepair): { head: string; line: string } {
  const handyman = repair.booking?.handyman;
  const told = repair.tenant && !repair.tenant.movedOut ? ` You don't need to do anything.` : '';
  return {
    head: repair.booking?.day ? dateWords(repair.booking.day) : 'Day to be set',
    line: `${handyman ? `${handyman} is doing it.` : 'Handy is arranging who does it.'}${told}`,
  };
}

export const paidWords = (repair: MyRepair): string | null =>
  repair.paidPence > 0 ? `${money(repair.paidPence)} paid` : null;

/** A cell a spreadsheet reads as text: one that starts like a formula would run in it. */
const cell = (value: string): string =>
  `"${(/^[=+\-@\t\r]/.test(value) ? `'${value}` : value).replaceAll('"', '""')}"`;

export const costsCsv = (costs: readonly MyCost[]): string =>
  [
    'Date,Home,Repair,Invoice,Amount in pounds',
    ...costs.map((cost) =>
      [
        cost.paidOn,
        cell(cost.address),
        cell(cost.repair),
        cost.invoiceNumber,
        (cost.amountPence / 100).toFixed(2),
      ].join(','),
    ),
  ].join('\r\n') + '\r\n';
