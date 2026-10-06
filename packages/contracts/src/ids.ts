const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Whether a value is a UUID as the database writes one: lower case, hyphenated. */
export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

/**
 * A phone number as the system stores one: E.164, a plus and eight to fifteen digits. The same rule
 * as the database's CHECK on a phone identifier; packages/db builds its constraint from this.
 */
export const E164_PATTERN = '^\\+[1-9][0-9]{7,14}$';
const E164 = new RegExp(E164_PATTERN);
export const isE164 = (value: unknown): value is string => typeof value === 'string' && E164.test(value);

/**
 * An email address as the system stores one: lower case, one `@`, a dot in the domain, no spaces.
 * The database's CHECK on an email identifier is this pattern and `value = lower(value)`.
 */
export const EMAIL_PATTERN = '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$';
const EMAIL = /^[^\s@]+@[^\s@]+[.][^\s@]+$/;
export const isCanonicalEmail = (value: unknown): value is string =>
  typeof value === 'string' && EMAIL.test(value) && value === value.toLowerCase();
