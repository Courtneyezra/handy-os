/**
 * Where an address stands on the desk's one screen (ruling 290). The pages the desk used to keep
 * at their own addresses are gone; each old address lands where its work now is, so a link in a
 * message, a push or the brief still arrives.
 */
import { quoteAt } from './deskQuote';

/** A page of the Settings sheet. */
export type DeskSettingsPage = 'offers' | 'knowledge' | 'erasure';

/** What an address puts on the stage, in the middle of the cards view. */
export type DeskSheet =
  | { kind: 'brief' }
  | { kind: 'item'; exceptionId: string }
  | { kind: 'job'; jobId: string }
  | { kind: 'payments' }
  | { kind: 'visit'; visitId: string }
  | { kind: 'home'; propertyId: string }
  /** `page` is null where the address names none: the first the person may open. */
  | { kind: 'settings'; page: DeskSettingsPage | null };

export type DeskPlace =
  | {
      view: 'cards';
      sheet?: DeskSheet;
      /** The Activity tab the address asks for. */
      activity?: 'email' | 'latest';
      /** The address asks for the first receipt to check. */
      receipts?: true;
    }
  | { view: 'pipeline' }
  | {
      view: 'team';
      /** The handyman in the address; null on the list's own. */
      partyId: string | null;
      /** His record, his details, his working days, or the form that adds a handyman. */
      part: 'record' | 'details' | 'days' | 'new';
    }
  | { view: 'landlords'; landlordId: string | null };

const cards = (sheet?: DeskSheet): DeskPlace => (sheet ? { view: 'cards', sheet } : { view: 'cards' });
const id = (found: RegExpExecArray) => decodeURIComponent(found[1]!);

/** The place an address stands at, or null where it is not the desk's one screen. */
export function deskPlace(location: string): DeskPlace | null {
  if (location === '/desk' || quoteAt(location)) return cards();
  if (location === '/desk/pipeline' || location === '/desk/jobs') return { view: 'pipeline' };
  if (location === '/desk/brief') return cards({ kind: 'brief' });
  if (location === '/desk/activity') return { view: 'cards', activity: 'latest' };
  if (location === '/desk/email') return { view: 'cards', activity: 'email' };
  if (location === '/desk/quality') return { view: 'cards', receipts: true };
  if (location === '/desk/payouts') return cards({ kind: 'payments' });
  if (location === '/desk/settings') return cards({ kind: 'settings', page: null });
  if (location === '/desk/offers') return cards({ kind: 'settings', page: 'offers' });
  if (location === '/desk/knowledge') return cards({ kind: 'settings', page: 'knowledge' });
  if (location === '/desk/erasure') return cards({ kind: 'settings', page: 'erasure' });
  if (location === '/desk/team' || location === '/desk/handymen')
    return { view: 'team', partyId: null, part: 'record' };
  if (location === '/desk/team/new' || location === '/desk/handymen/new')
    return { view: 'team', partyId: null, part: 'new' };
  if (location === '/desk/landlords') return { view: 'landlords', landlordId: null };

  let found = /^\/desk\/item\/([^/]+)$/.exec(location);
  if (found) return cards({ kind: 'item', exceptionId: id(found) });
  found = /^\/desk\/jobs\/([^/]+)$/.exec(location);
  if (found) return cards({ kind: 'job', jobId: id(found) });
  found = /^\/desk\/visits\/([^/]+)$/.exec(location);
  if (found) return cards({ kind: 'visit', visitId: id(found) });
  found = /^\/desk\/homes\/([^/]+)$/.exec(location);
  if (found) return cards({ kind: 'home', propertyId: id(found) });
  found = /^\/desk\/landlords\/([^/]+)$/.exec(location);
  if (found) return { view: 'landlords', landlordId: id(found) };
  found = /^\/desk\/team\/([^/]+)$/.exec(location);
  if (found) return { view: 'team', partyId: id(found), part: 'record' };
  // The old handyman page was his details, so its address opens them.
  found = /^\/desk\/(?:team\/([^/]+)\/details|handymen\/([^/]+))$/.exec(location);
  if (found) return { view: 'team', partyId: decodeURIComponent(found[1] ?? found[2]!), part: 'details' };
  found = /^\/desk\/(?:team\/([^/]+)\/days|handymen\/([^/]+)\/availability)$/.exec(location);
  if (found) return { view: 'team', partyId: decodeURIComponent(found[1] ?? found[2]!), part: 'days' };
  return null;
}

/** A handyman's own address in the Team view. */
export const teamPath = (partyId: string, part: 'record' | 'details' | 'days' = 'record') =>
  `/desk/team/${encodeURIComponent(partyId)}${part === 'record' ? '' : `/${part}`}`;

/** A home's own address: its record in the middle of Today. */
export const homePath = (propertyId: string) => `/desk/homes/${encodeURIComponent(propertyId)}`;
