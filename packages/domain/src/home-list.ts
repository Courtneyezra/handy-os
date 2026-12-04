/**
 * A landlord's homes as somebody types them: one address in one box, or a pasted list with one home
 * on each line. Only what can be read with certainty is read; anything else is named as that line's
 * problem for the person to correct, never guessed.
 */
import { normalisePhoneCandidate } from './phone';

export interface TypedAddress {
  line1: string;
  line2?: string;
  town: string;
  postcode: string;
}

const FULL_POSTCODE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i;

const tidy = (text: string) => text.trim().replace(/\s+/g, ' ');

/**
 * An address typed in one box, "14 Test Road, Nottingham, NG1 1AA": the street first, the town last
 * before the full postcode. Null without a full postcode, a street and a town, or with anything
 * after the postcode.
 */
export function parseTypedAddress(text: string): TypedAddress | null {
  const match = FULL_POSTCODE.exec(text);
  if (!match || text.slice(match.index + match[0].length).replace(/[\s,.]/g, '')) return null;
  const parts = text
    .slice(0, match.index)
    .split(/[,\n\t]/)
    .map(tidy)
    .filter(Boolean);
  if (parts.length < 2) return null;
  const middle = parts.slice(1, -1);
  return {
    line1: parts[0]!,
    ...(middle.length ? { line2: middle.join(', ') } : {}),
    town: parts[parts.length - 1]!,
    postcode: `${match[1]!.toUpperCase()} ${match[2]!.toUpperCase()}`,
  };
}

export interface TypedTenant {
  name: string;
  phone: string;
}

export const HOME_LINE_PROBLEMS = ['address', 'tenant_name', 'tenant_phone'] as const;
export type HomeLineProblem = (typeof HOME_LINE_PROBLEMS)[number];

export type HomeLine =
  | {
      line: number;
      text: string;
      address: TypedAddress;
      ownerName: string | null;
      tenants: TypedTenant[];
    }
  | { line: number; text: string; problem: HomeLineProblem };

const OWNER = /^owner\s*:\s*/i;
/** A name and then its number in one field, "Sam Test 07700 900123". */
const NAME_THEN_PHONE = /^(.*?\p{L}.*?)[\s:-]+(\+?[\d\s()-]{9,})$/u;

/**
 * One home on each line, separated by commas or, pasted from a spreadsheet, by tabs: the address up
 * to its postcode, then each tenant's name and phone. A field starting "owner:" names the owner of a
 * home a manager looks after. A line with no tenant is an empty home.
 */
export function parseHomeList(text: string): HomeLine[] {
  return text.split(/\r?\n/).flatMap((raw, index): HomeLine[] => {
    if (!raw.trim()) return [];
    const at = { line: index + 1, text: raw.trim() };
    const fields = raw
      .split(raw.includes('\t') ? '\t' : ',')
      .map(tidy)
      .filter(Boolean);
    const ownerField = fields.find((field) => OWNER.test(field));
    const rest = fields.filter((field) => field !== ownerField);
    const postcodeAt = rest.findIndex((field) => FULL_POSTCODE.test(field));
    const address = postcodeAt < 0 ? null : parseTypedAddress(rest.slice(0, postcodeAt + 1).join(', '));
    if (!address) return [{ ...at, problem: 'address' }];
    const tenants: TypedTenant[] = [];
    const people = rest.slice(postcodeAt + 1);
    for (let i = 0; i < people.length; i++) {
      const joined = NAME_THEN_PHONE.exec(people[i]!);
      const name = joined ? tidy(joined[1]!) : people[i]!;
      if (normalisePhoneCandidate(name)) return [{ ...at, problem: 'tenant_name' }];
      const typed = joined ? joined[2]! : people[++i];
      if (!typed || !normalisePhoneCandidate(typed)) return [{ ...at, problem: 'tenant_phone' }];
      tenants.push({ name, phone: tidy(typed) });
    }
    return [{ ...at, address, ownerName: ownerField?.replace(OWNER, '') || null, tenants }];
  });
}
