import { randomUUID } from 'node:crypto';
import {
  MONEY_SETTINGS,
  type Actor,
  type MoneySettingKey,
  type MoneySettingValue,
} from '@handy-os/contracts';
import { appendEvent, schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import type { VatAccounting } from './vat';

const { businesses, settings } = schema;

/** A setting money cannot work without is not there, or is not what it should be. */
export class MoneySettingError extends Error {
  constructor(
    readonly key: MoneySettingKey,
    problem: string,
  ) {
    super(`setting ${key}: ${problem}`);
    this.name = 'MoneySettingError';
  }
}

const row = (scope: BusinessScope, key: MoneySettingKey) =>
  scope.tx
    .select({ id: settings.id, value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, key)));

/** One of money's settings, held to its shape. Undefined when the business has not set it. */
export async function readMoneySetting<K extends MoneySettingKey>(
  scope: BusinessScope,
  key: K,
): Promise<MoneySettingValue<K> | undefined> {
  const [found] = await row(scope, key);
  if (!found) return undefined;
  const parsed = MONEY_SETTINGS[key].safeParse(found.value);
  if (!parsed.success)
    throw new MoneySettingError(key, `${JSON.stringify(found.value)} is not a valid value`);
  return parsed.data as MoneySettingValue<K>;
}

/** Set one of money's settings. Setting it to what it already is changes nothing and records nothing. */
export async function setMoneySetting<K extends MoneySettingKey>(
  scope: BusinessScope,
  key: K,
  value: MoneySettingValue<K>,
  by: Actor,
): Promise<{ changed: boolean }> {
  const parsed = MONEY_SETTINGS[key].safeParse(value);
  if (!parsed.success) throw new MoneySettingError(key, `${JSON.stringify(value)} is not a valid value`);
  const { changed } = await writeSetting(scope, { key, value: parsed.data, by });
  return { changed };
}

/**
 * Record that the business is registered for VAT, with its number, or (with no number) that it is
 * not. This is the switch that starts VAT being charged: every line has carried its rate all along.
 */
export async function setVatRegistration(
  scope: BusinessScope,
  input: { vatNumber: string | null; by: Actor },
): Promise<{ changed: boolean }> {
  const vatNumber = input.vatNumber?.trim() || null;
  const [business] = await scope.tx
    .select({ vatNumber: businesses.vatNumber })
    .from(businesses)
    .where(eq(businesses.id, scope.businessId));
  if (!business || business.vatNumber === vatNumber) return { changed: false };
  await scope.tx
    .update(businesses)
    .set({ vatRegistered: vatNumber !== null, vatNumber })
    .where(eq(businesses.id, scope.businessId));
  await appendEvent(scope, {
    type: 'business.vat_registration_changed',
    actor: input.by,
    subjectId: scope.businessId,
    payload: { vatRegistered: vatNumber !== null },
    idempotencyKey: `business.vat_registration_changed:${scope.businessId}:${randomUUID()}`,
  });
  return { changed: true };
}

/** The longest registered name the business record takes. */
export const LEGAL_ENTITY_MAX_LENGTH = 200;

/**
 * Record the business's legal entity: the registered name behind the trading name (a company's
 * name as registered, or the sole trader's own). Its documents then read "<legal entity> trading as
 * <trading name>", and the privacy notice names it. Null removes it, and the documents read the
 * trading name alone.
 */
export async function setLegalEntity(
  scope: BusinessScope,
  input: { legalEntity: string | null; by: Actor },
): Promise<{ changed: boolean }> {
  const legalEntity = input.legalEntity?.replace(/\s+/g, ' ').trim() || null;
  if (legalEntity && legalEntity.length > LEGAL_ENTITY_MAX_LENGTH)
    throw new RangeError(`a legal entity is at most ${LEGAL_ENTITY_MAX_LENGTH} characters`);
  const [business] = await scope.tx
    .select({ legalEntity: businesses.legalEntity })
    .from(businesses)
    .where(eq(businesses.id, scope.businessId));
  if (!business || (business.legalEntity ?? null) === legalEntity) return { changed: false };
  await scope.tx.update(businesses).set({ legalEntity }).where(eq(businesses.id, scope.businessId));
  await appendEvent(scope, {
    type: 'business.legal_entity_changed',
    actor: input.by,
    subjectId: scope.businessId,
    payload: { recorded: legalEntity !== null },
    idempotencyKey: `business.legal_entity_changed:${scope.businessId}:${randomUUID()}`,
  });
  return { changed: true };
}

/**
 * How the business accounts for VAT. Whether it is registered is on the business record; until it is,
 * no VAT is charged. Once it is, the scheme comes from settings, standard accounting unless the Flat
 * Rate Scheme is set, and the Flat Rate percentage must be in settings too: there is no default rate
 * in code to fall back on.
 */
export async function loadVatAccounting(scope: BusinessScope): Promise<VatAccounting> {
  const [business] = await scope.tx
    .select({ vatRegistered: businesses.vatRegistered })
    .from(businesses)
    .where(eq(businesses.id, scope.businessId));
  if (!business?.vatRegistered) return { scheme: 'not_registered' };
  const scheme = (await readMoneySetting(scope, 'vat.scheme')) ?? 'standard';
  if (scheme !== 'flat_rate') return { scheme };
  const flatRateBps = await readMoneySetting(scope, 'vat.flat_rate_bps');
  if (flatRateBps === undefined)
    throw new MoneySettingError(
      'vat.flat_rate_bps',
      'the Flat Rate Scheme is on but its percentage is not set',
    );
  return { scheme, flatRateBps };
}
