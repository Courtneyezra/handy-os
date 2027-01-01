/**
 * The playground's Write as switch (HAO-1855, part playground-property-chats): every number that can
 * write, and how many messages Handy has sent each that staff have not read. Each party keeps its own
 * thread; the server holds only what each number was sent.
 */
import { escapeHtml } from './inspector';

export interface Party {
  phone: string;
  role: 'customer' | 'landlord' | 'tenant';
  label: string;
  home: string | null;
  /** Messages Handy has sent this number. */
  sent: number;
}

/** The switch's own choice for a fresh customer, which is no number yet. */
export const NEW_CUSTOMER = '__new-customer';

/** What Handy has sent a number since staff last read its thread; the open thread is always read. */
export function unreadOf(party: Party, open: string, seen: Record<string, number>): number {
  return party.phone === open ? 0 : Math.max(0, party.sent - (seen[party.phone] ?? 0));
}

export const partyName = (p: Party) =>
  `${p.label}${p.role === 'tenant' && p.home ? `, ${p.home.split(',')[0]}` : ''}`;

/** The options of the switch, each naming its party and its new messages; the first is a new customer. */
export function switchOptions(parties: Party[], open: string, seen: Record<string, number>): string {
  const rows = parties.map((p) => {
    const n = unreadOf(p, open, seen);
    return `<option value="${escapeHtml(p.phone)}"${p.phone === open ? ' selected' : ''}>${escapeHtml(partyName(p))}${n ? ` (${n} new)` : ''}</option>`;
  });
  return `<option value="${NEW_CUSTOMER}">New customer</option>${rows.join('')}`;
}

/** The count on the switch: new messages across every thread but the open one. */
export const totalUnread = (parties: Party[], open: string, seen: Record<string, number>) =>
  parties.reduce((sum, p) => sum + unreadOf(p, open, seen), 0);

/** Whose number writes, said above the chat. */
export const whoWrites = (p: Party | undefined, phone: string) =>
  p ? `Writing as ${partyName(p)} from ${phone}` : `Writing from ${phone}`;
