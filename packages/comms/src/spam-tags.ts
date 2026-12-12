/**
 * The numbers and email addresses tagged as spam (`spam_tags`): one row each. A live tag (`tagged`,
 * waiting for Ben's look, or `checked`) means nothing of theirs is answered, texted back or rung
 * through. Who may be tagged is the desk's rule (`spam-sender.ts` in @handy-os/desk); this is the
 * record of it, here because the call bridge reads it too.
 */
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_ROUTER_LOW_CONFIDENCE,
  DEFAULT_SPAM_TAG_FLOOR,
  ROUTER_LOW_CONFIDENCE_SETTING,
  SPAM_TAG_FLOOR_SETTING,
  type Actor,
} from '@handy-os/contracts';
import { appendEvent, schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { addressesOfParty } from '@handy-os/identity';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import { supplierAddress } from './prefilter';

const { settings, spamTags } = schema;

export type SpamTag = typeof spamTags.$inferSelect;

const isFloor = (value: unknown): value is number => typeof value === 'number' && value >= 0 && value <= 1;

/** How sure the router must be before the desk tags a stranger, 0 to 1. */
export async function spamTagFloorOf(scope: BusinessScope): Promise<number> {
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, SPAM_TAG_FLOOR_SETTING)));
  return isFloor(row?.value) ? row.value : DEFAULT_SPAM_TAG_FLOOR;
}

/**
 * The lowest spam floor that does anything: under the router's low-confidence floor it hands the
 * message to Ben, so no tag follows.
 */
export async function lowestSpamTagFloorOf(scope: BusinessScope): Promise<number> {
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, ROUTER_LOW_CONFIDENCE_SETTING)));
  return isFloor(row?.value) ? row.value : DEFAULT_ROUTER_LOW_CONFIDENCE;
}

export async function setSpamTagFloor(
  scope: BusinessScope,
  floor: number,
  by: Actor,
  at?: Date,
): Promise<{ changed: boolean }> {
  if (!isFloor(floor)) throw new TypeError('the spam floor is a number from 0 to 1');
  if (floor < (await lowestSpamTagFloorOf(scope)))
    throw new TypeError('the spam floor cannot be under the router low-confidence floor');
  if (floor === (await spamTagFloorOf(scope))) return { changed: false };
  const { changed } = await writeSetting(scope, {
    key: SPAM_TAG_FLOOR_SETTING,
    value: floor,
    by,
    ...(at ? { at } : {}),
  });
  return { changed };
}

/** Every tag still in force, oldest first. */
export const liveSpamTags = (scope: BusinessScope): Promise<SpamTag[]> =>
  scope.tx
    .select()
    .from(spamTags)
    .where(and(eq(spamTags.businessId, scope.businessId), ne(spamTags.status, 'untagged')))
    .orderBy(asc(spamTags.taggedAt), asc(spamTags.id));

/** The tag rows on these addresses, unticked ones included. */
export async function spamTagsOn(scope: BusinessScope, addresses: readonly string[]): Promise<SpamTag[]> {
  const canonical = addresses.map(supplierAddress).filter((value): value is string => !!value);
  if (!canonical.length) return [];
  return scope.tx
    .select()
    .from(spamTags)
    .where(and(eq(spamTags.businessId, scope.businessId), inArray(spamTags.address, canonical)))
    .orderBy(asc(spamTags.taggedAt), asc(spamTags.id));
}

export async function isSpamAddress(scope: BusinessScope, address: string): Promise<boolean> {
  return (await spamTagsOn(scope, [address])).some((tag) => tag.status !== 'untagged');
}

/** Whether any address of this person's carries a live tag. */
export async function isSpamParty(scope: BusinessScope, partyId: string): Promise<boolean> {
  const addresses = await addressesOfParty(scope, partyId);
  const tags = await spamTagsOn(
    scope,
    addresses.map((entry) => entry.value),
  );
  return tags.some((tag) => tag.status !== 'untagged');
}

/** Tag an address, or tag it again after an untick. */
export async function tagSpam(
  scope: BusinessScope,
  input: {
    partyId: string;
    address: string;
    turnId: string | null;
    by: Actor;
    /** The router's confidence, 0 to 1; null where a person tags. */
    confidence: number | null;
    /** `checked` where a person tags it: there is nothing left for them to look at. */
    status: 'tagged' | 'checked';
    at: Date;
  },
): Promise<void> {
  const address = supplierAddress(input.address);
  if (!address) throw new TypeError('a number or an email address is needed');
  const [prior] = await scope.tx
    .select({ id: spamTags.id })
    .from(spamTags)
    .where(and(eq(spamTags.businessId, scope.businessId), eq(spamTags.address, address)))
    .for('update');
  const id = prior?.id ?? randomUUID();
  const values = {
    partyId: input.partyId,
    turnId: input.turnId,
    taggedBy: input.by,
    confidence: input.confidence === null ? null : Math.round(input.confidence * 100),
    status: input.status,
    taggedAt: input.at,
    checkedBy: input.status === 'checked' ? input.by : null,
    checkedAt: input.status === 'checked' ? input.at : null,
  };
  if (prior)
    await scope.tx
      .update(spamTags)
      .set(values)
      .where(and(eq(spamTags.businessId, scope.businessId), eq(spamTags.id, id)));
  else await scope.tx.insert(spamTags).values({ id, businessId: scope.businessId, address, ...values });
  await appendEvent(scope, {
    type: 'spam_tag.added',
    actor: input.by,
    subjectId: id,
    payload: { partyId: input.partyId, status: input.status },
    idempotencyKey: `spam_tag.added:${id}:${input.at.toISOString()}`,
    occurredAt: input.at,
    partyId: input.partyId,
  });
}

async function mark(
  scope: BusinessScope,
  tags: readonly SpamTag[],
  status: 'checked' | 'untagged',
  by: Actor,
  at: Date,
): Promise<void> {
  const type = status === 'checked' ? ('spam_tag.checked' as const) : ('spam_tag.removed' as const);
  for (const tag of tags) {
    await scope.tx
      .update(spamTags)
      .set({ status, checkedBy: by, checkedAt: at })
      .where(and(eq(spamTags.businessId, scope.businessId), eq(spamTags.id, tag.id)));
    await appendEvent(scope, {
      type,
      actor: by,
      subjectId: tag.id,
      payload: {},
      idempotencyKey: `${type}:${tag.id}:${at.toISOString()}`,
      occurredAt: at,
      partyId: tag.partyId,
    });
  }
}

/** A person looked and agrees: the named tags, or every one still waiting. */
export async function checkSpamTags(
  scope: BusinessScope,
  input: { ids?: readonly string[]; by: Actor; at: Date },
): Promise<number> {
  const waiting = (await liveSpamTags(scope)).filter(
    (tag) => tag.status === 'tagged' && (!input.ids || input.ids.includes(tag.id)),
  );
  await mark(scope, waiting, 'checked', input.by, input.at);
  return waiting.length;
}

/** The untick: these addresses are no longer spam. Returns the tags it lifted. */
export async function untagSpam(
  scope: BusinessScope,
  input: { addresses: readonly string[]; by: Actor; at: Date },
): Promise<SpamTag[]> {
  const live = (await spamTagsOn(scope, input.addresses)).filter((tag) => tag.status !== 'untagged');
  await mark(scope, live, 'untagged', input.by, input.at);
  return live;
}
