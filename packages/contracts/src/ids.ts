const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Whether a value is a UUID as the database writes one: lower case, hyphenated. */
export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
