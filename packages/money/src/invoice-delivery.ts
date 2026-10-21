/**
 * Which channels carry a job-completion balance invoice, or its reminders, after a customer asked
 * us to stop. Opening-invoice suppression is owned by balance.ts and its outbound sender policy.
 *
 * The rulings, applied here and nowhere else for this send:
 *
 *   213   A stored marketing-only withdrawal does not bar the invoice or its three reminders.
 *   214(b) A do-not-contact does not bar the invoice. It does bar the reminders, and the unpaid
 *          invoice is for the operator to see instead.
 *   227   After a stop the invoice goes on one channel, never both: email where there is one,
 *          otherwise the phone.
 *
 * With no stop, both channels that are on file. The outbound gate remains the belt on whatever this
 * plan lets through: a reminder's sender does not pass a do-not-contact, and the invoice's does.
 */
import type { ConsentScope } from '@handy-os/contracts';

export type InvoiceSendKind = 'invoice' | 'reminder';
export type InvoiceSuppression = 'none' | 'marketing_stop' | 'do_not_contact';

export interface InvoiceChannels {
  /** The customer has an email on file. */
  email: boolean;
  /** The customer has a phone on file. */
  phone: boolean;
}

export interface InvoiceDeliveryPlan {
  send: InvoiceSendKind;
  email: boolean;
  whatsapp: boolean;
  suppression: InvoiceSuppression;
}

/** The strongest text/email restriction; call-only preferences do not affect this plan. */
export function strongestOptOut(scopes: readonly ConsentScope[]): ConsentScope | null {
  if (scopes.includes('all')) return 'all';
  if (scopes.includes('marketing')) return 'marketing';
  return null;
}

/** The channels this plan sends on. After a stop there is at most one. */
export function plannedChannels(plan: InvoiceDeliveryPlan): Array<'email' | 'whatsapp'> {
  const channels: Array<'email' | 'whatsapp'> = [];
  if (plan.email) channels.push('email');
  if (plan.whatsapp) channels.push('whatsapp');
  return channels;
}

/**
 * What a live opt-out does to this send. Pure: the caller has already read the opt-out ledger,
 * over every address the customer is known by.
 */
export function invoiceDeliveryPlan(
  send: InvoiceSendKind,
  party: InvoiceChannels,
  scope: ConsentScope | null,
): InvoiceDeliveryPlan {
  if (scope === 'all' && send === 'reminder') {
    return { send, email: false, whatsapp: false, suppression: 'do_not_contact' };
  }
  if (scope && scope !== 'call') {
    return {
      send,
      email: party.email,
      whatsapp: !party.email && party.phone,
      suppression: scope === 'all' ? 'do_not_contact' : 'marketing_stop',
    };
  }
  return { send, email: party.email, whatsapp: party.phone, suppression: 'none' };
}
