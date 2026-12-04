/**
 * Who a party on a conversation is, as the conversation record carries it.
 *
 * The person is a party (`parties.id`, @handy-os/identity); turning an address into one is the
 * channel layer's job, done before a turn reaches the desk, so nothing here looks anyone up. What is
 * kept from handyservices-app `server/comms-v2/desk/identity.ts` is the vocabulary the record is
 * written in: the channels a turn arrives on, the roles, and the key an address is carried under.
 *
 * A key is `phone:<E.164>` or `email:<lowercase address>`: the one stored form of each address in
 * this system (`party_identifiers`), so a key and the address a send uses are the same spelling. The
 * old desk keyed a UK phone by its national digits to join its CRM; nothing here does.
 */
import type { Channel } from '@handy-os/contracts';

/** The channels a turn arrives on: the closed vocabulary of @handy-os/contracts. */
export type ChannelKind = Channel;

/**
 * The roles a party on a conversation can have. `supplier` and `business_customer` exist and nothing
 * sets them yet; `tenant` is a person with a live tenancy (./tenant-home.ts), and nothing sets
 * `landlord`, who is an ordinary customer on a conversation (rulings
 * 26, 147, 150).
 */
export type Role =
  | 'internal'
  | 'contractor'
  | 'supplier'
  | 'known_customer'
  | 'business_customer'
  | 'new_person'
  | 'tenant'
  | 'landlord';

/** Every role, for a schema that names them. */
export const ROLES: readonly Role[] = [
  'internal',
  'contractor',
  'supplier',
  'known_customer',
  'business_customer',
  'new_person',
  'tenant',
  'landlord',
];

/** A role as a stored record may spell it: one outside the list is a known customer when a customer record was bound, else a new person. */
export function upgradeRole(role: string, customerId: string | null = null): Role {
  if ((ROLES as readonly string[]).includes(role)) return role as Role;
  return customerId ? 'known_customer' : 'new_person';
}

/** `phone:<E.164>` or `email:<lowercase address>`. */
export type CanonicalKey = `phone:${string}` | `email:${string}`;

const RE_E164 = /^\+[1-9][0-9]{7,14}$/;
const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The key of an address in its stored form, or null when it is neither an E.164 number nor an email address. */
export function canonical(raw: string | null | undefined): CanonicalKey | null {
  const s = (raw ?? '').trim().replace(/^whatsapp:/i, '');
  if (RE_E164.test(s)) return `phone:${s}`;
  const email = s.toLowerCase();
  return RE_EMAIL.test(email) ? `email:${email}` : null;
}

/** The E.164 number of a phone key, for a channel address. Null for an email key and for a phone key that is not E.164. */
export function e164Of(key: CanonicalKey): string | null {
  if (!key.startsWith('phone:')) return null;
  const number = key.slice('phone:'.length);
  return RE_E164.test(number) ? number : null;
}

/** Who a turn's address resolved to, as the channel layer hands it over. */
export type ResolveResult =
  | {
      ok: true;
      /** The party's id. */
      personId: string;
      /** The customer record this person is, when a proven channel bound one. */
      customerId: string | null;
      role: Role;
      isNew: boolean;
      canonical: CanonicalKey;
      propertyId: string | null;
      landlordId: string | null;
      name: string | null;
    }
  /** The address matches two different people: no reply may be sent until a person picks one. */
  | { ok: false; reason: 'candidates'; candidates: Array<{ id: string; name: string | null }> }
  | { ok: false; reason: 'not_an_address'; detail: string };

/** The channels a turn proves its own address on (ruling 126): a web form's phone is typed by whoever fills it in, and a call is not a thread on file. */
export const PROVEN_CHANNELS: ReadonlySet<ChannelKind> = new Set<ChannelKind>(['whatsapp', 'sms', 'email']);

/** Roles that are not a customer: no conversation is opened for them and nothing is sent. */
export const NOT_A_CUSTOMER_ROLES: ReadonlySet<Role> = new Set<Role>(['internal', 'contractor', 'supplier']);
