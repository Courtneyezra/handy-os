/** Confirmed enquiry facts become the job's service property and work, before pricing queues offers. */
import { ENDED_JOB_STAGES } from '@handy-os/comms';
import { PostalAddress, TREE_WORK_SCOPE_KEY, type Actor } from '@handy-os/contracts';
import { contactOfJob, appendEvent, schema, type BusinessScope } from '@handy-os/db';
import {
  canonicalHash,
  handRepairToLandlord,
  returnRepairToRequester,
  liveTenanciesOf,
  lockProperties,
  serviceDedupeKey,
} from '@handy-os/identity';
import { and, desc, eq } from 'drizzle-orm';
import { UNTITLED_ENQUIRY } from './database-store';
import { formContextProven, isReady, type CaseFile } from './case-file';
import { heldKindOf } from './hold-reasons';
import { fullPostcodeIn } from './lexicon';
import { intakePostcodePoint } from './postcode-locations';

export interface EnquiryLocation {
  latitude: number;
  longitude: number;
  /**
   * Where the point came from. `district` is the centre of the postcode district, an approximation
   * used when the full postcode is not in the directory. Absent, the full postcode's own point.
   */
  source?: 'postcode' | 'district';
}
export interface EnquiryWork {
  lineId: string;
  title: string;
  detail?: string | null;
  category?: string | null;
  /** The sub-categories the intake filed the line to, kept for the quote agent that drafts it. */
  subcategories?: readonly string[];
  quantity?: number;
  assumptions?: readonly string[];
  notIncluded?: readonly string[];
}
const STREET_WORDS: Readonly<Record<string, string>> = {
  rd: 'road',
  st: 'street',
  ave: 'avenue',
  av: 'avenue',
  ln: 'lane',
  dr: 'drive',
  ct: 'court',
  cl: 'close',
  pl: 'place',
  gdns: 'gardens',
  cres: 'crescent',
  sq: 'square',
  ter: 'terrace',
  pk: 'park',
  gr: 'grove',
};

/**
 * Whether two writings of an address in one postcode name one door: the same number, unit and street,
 * where only a common abbreviation ("Rd" for "Road") may differ. A tenant who types "Rd" for the "Road"
 * their landlord typed still means their own home; "Flat 2, Cedar Court" is not "Flat 2, Rowan Court".
 */
function sameDoor(a: Record<string, string>, b: Record<string, string>): boolean {
  const lines = (address: Record<string, string>) =>
    `${address.line1 ?? ''} ${address.line2 ?? ''}`
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => STREET_WORDS[word] ?? word)
      .join(' ');
  return lines(a) !== '' && lines(a) === lines(b);
}

/**
 * The latest event on a row. Every change to the row has one, so it names the state a projection
 * changes from: a projection keyed by it never collides with an earlier one that reached the same
 * state, as when a retried desk turn projects again what a failed attempt projected before the
 * quote moved the row on.
 */
export async function lastEventOn(
  scope: BusinessScope,
  subjectTable: 'jobs' | 'objectives' | 'properties',
  subjectId: string,
): Promise<string> {
  const [last] = await scope.tx
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectTable, subjectTable),
        eq(schema.events.subjectId, subjectId),
      ),
    )
    .orderBy(desc(schema.events.seq))
    .limit(1);
  return last?.id ?? 'none';
}

/** The key of the address a tree enquiry was last placed from, kept on the job's scope. */
const TREE_TYPED_ADDRESS_KEY = 'treeTypedAddress';

/**
 * The job's service property for a postcode and the address given with it (empty when only the
 * postcode is known): the one place a service property is created or completed, with its events.
 * `retry` names what asked, so the same request retried records nothing new.
 */
export async function placeServiceProperty(
  scope: BusinessScope,
  input: {
    job: { id: string; propertyId: string | null; customerPartyId: string; tenantPartyId: string | null };
    postcode: string;
    address: Record<string, string>;
    location: EnquiryLocation | null;
    by: Actor;
    retry: readonly unknown[];
    /** Tree intake only: an address that two of the customer's rentals could be leaves the home unnamed so the payer is asked for. A checkout saving a full address keeps what was given. */
    holdAmbiguousHome?: boolean;
    /** Tree intake only: the address typed is the one the home was last placed from. */
    unchangedAddress?: boolean;
  },
): Promise<string> {
  const { postcode } = input;
  let { address } = input;
  // Two enquiries can be completing provisional records at once.
  await lockProperties(scope);
  const [previous] = input.job.propertyId
    ? await scope.tx
        .select()
        .from(schema.properties)
        .where(
          and(
            eq(schema.properties.businessId, scope.businessId),
            eq(schema.properties.id, input.job.propertyId),
          ),
        )
    : [];
  // Full addresses share a property. A postcode alone is provisional for this enquiry, never
  // permission to attach somebody else's door. A different door cannot rewrite an earlier visit.
  if (previous?.postcode === postcode && !Object.keys(address).length) {
    address = previous.address as Record<string, string>;
  } else if (
    input.unchangedAddress &&
    previous?.postcode === postcode &&
    Object.keys(previous.address as object).length
  ) {
    // The same address text as when the home was last placed: the customer proved nothing new, so a
    // tenancy that has since ended, or another landlord's matching record, does not move the repair.
    address = previous.address as Record<string, string>;
  } else if (Object.keys(address).length) {
    // The customer's own rental, whatever its spelling: "9 Other Rd" is the "9 Other Road" they rent,
    // among however many rentals they have, not a second home to quote at.
    const rented = (await liveTenanciesOf(scope, contactOfJob(input.job))).filter(
      (tenancy) => tenancy.postcode === postcode,
    );
    // The service key is the one case-insensitive identity of an address; an abbreviation is accepted
    // only when it names one rental. Two rentals it could mean leave the home unnamed, so the payer is
    // asked for, never guessed.
    const key = serviceDedupeKey(postcode, address);
    const exact = rented.filter(
      (tenancy) => serviceDedupeKey(postcode, tenancy.address as Record<string, string>) === key,
    );
    const alike = exact.length
      ? exact
      : rented.filter((tenancy) => sameDoor(tenancy.address as Record<string, string>, address));
    const homes = new Set(alike.map((tenancy) => tenancy.propertyId));
    // The door this enquiry already sits at, restated another way after the customer's tenancy there
    // ended: with no exact rental named, a rival that merely abbreviates to it does not displace the
    // proven home, and no rental matching keeps it from becoming a new property.
    if (
      !exact.length &&
      previous?.postcode === postcode &&
      !rented.some((tenancy) => tenancy.propertyId === previous.id) &&
      Object.keys(previous.address as object).length &&
      sameDoor(previous.address as Record<string, string>, address)
    )
      address = previous.address as Record<string, string>;
    else if (homes.size === 1) address = alike[0]!.address as Record<string, string>;
    else if (homes.size > 1 && input.holdAmbiguousHome) address = {};
  }
  const dedupeKey = Object.keys(address).length
    ? serviceDedupeKey(postcode, address)
    : `enquiry:${input.job.id}:${canonicalHash(postcode)}`;
  const [existing] = await scope.tx
    .select()
    .from(schema.properties)
    .where(
      and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.dedupeKey, dedupeKey)),
    )
    .for('update');
  const sameAddress =
    previous?.postcode === postcode &&
    (!Object.keys(previous.address as object).length ||
      canonicalHash(previous.address) === canonicalHash(address));
  const property = existing ?? (sameAddress ? previous : undefined);
  let propertyId = property?.id;
  const placed =
    input.location &&
    Number.isFinite(input.location.latitude) &&
    Math.abs(input.location.latitude) <= 90 &&
    Number.isFinite(input.location.longitude) &&
    Math.abs(input.location.longitude) <= 180
      ? input.location
      : null;
  const previousPlacement = previous?.postcode === postcode ? previous : undefined;
  // The point already held for this postcode, if any. A district's centre never replaces a point
  // that came from the full postcode; anything else given now is the newer placement.
  const held = [property, previousPlacement].find((row) => row?.latitude != null && row.longitude != null);
  const point =
    placed && !(placed.source === 'district' && held && held.locationSource !== 'district')
      ? { ...placed, locationSource: placed.source ?? ('postcode' as const) }
      : held;
  const latitude = point?.latitude ?? null;
  const longitude = point?.longitude ?? null;
  const locationSource = point?.locationSource ?? null;
  if (!property) {
    const [created] = await scope.tx
      .insert(schema.properties)
      .values({
        businessId: scope.businessId,
        dedupeKey,
        postcode,
        address,
        latitude,
        longitude,
        locationSource,
      })
      .onConflictDoNothing({ target: [schema.properties.businessId, schema.properties.dedupeKey] })
      .returning({ id: schema.properties.id });
    if (!created) {
      // Another enquiry can confirm the same property while this one waits on its insert.
      const [concurrent] = await scope.tx
        .select({ id: schema.properties.id })
        .from(schema.properties)
        .where(
          and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.dedupeKey, dedupeKey)),
        );
      propertyId = concurrent!.id;
    } else {
      propertyId = created.id;
      await appendEvent(scope, {
        type: 'property.created',
        actor: input.by,
        subjectId: propertyId,
        payload: {},
        idempotencyKey: `property.created:${propertyId}`,
        jobId: input.job.id,
      });
    }
  } else if (
    canonicalHash([
      property.address,
      property.latitude,
      property.longitude,
      property.locationSource,
      property.dedupeKey,
    ]) !== canonicalHash([address, latitude, longitude, locationSource, dedupeKey])
  ) {
    await scope.tx
      .update(schema.properties)
      .set({ address, latitude, longitude, locationSource, dedupeKey })
      .where(and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.id, property.id)));
    await appendEvent(scope, {
      type: 'property.address_recorded',
      actor: input.by,
      subjectId: property.id,
      payload: {},
      idempotencyKey: `property.address_recorded:${property.id}:${canonicalHash([...input.retry, address, latitude, longitude, locationSource, dedupeKey, await lastEventOn(scope, 'properties', property.id)])}`,
      jobId: input.job.id,
    });
  }
  return propertyId!;
}

/** The job's title, summary and scope lines as a reading of its work writes them. */
export function projectedWork(work: readonly EnquiryWork[]) {
  return {
    title: work.map((line) => line.title).join('; '),
    summary: work.map((line) => [line.title, line.detail].filter(Boolean).join(': ')).join('\n'),
    lines: work.map((line) => ({
      lineId: line.lineId,
      category: line.category ?? null,
      ...(line.subcategories?.length ? { subcategories: [...line.subcategories] } : {}),
      title: line.title,
      detail: line.detail ?? null,
      assumptions: line.assumptions ?? [],
      notIncluded: line.notIncluded ?? [],
      ...(line.quantity ? { quantity: line.quantity } : {}),
    })),
  };
}

/** No guessed coordinates, no address inferred from a postcode, and no personal words in events. */
export async function projectEnquiry(
  scope: BusinessScope,
  input: {
    jobId: string;
    file: CaseFile;
    by: Actor;
    lines?: readonly EnquiryWork[];
    location?: EnquiryLocation | null;
    /**
     * The customer changed the work on a quote she already has and it is being re-priced now: the
     * job's work is written from these lines although it has a quote, with no review pending.
     */
    amend?: boolean;
  },
): Promise<void> {
  const mine = and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, input.jobId));
  // The desk reaches here holding the customer's contact. FOR UPDATE would also refuse the share lock
  // an event naming the job takes on it: a send settling on the job, waiting on the customer, would
  // close a deadlock.
  const [job] = await scope.tx.select().from(schema.jobs).where(mine).for('no key update');
  if (!job || !['enquiry', 'scoping', 'chat_scoping', 'quoted', 'accepted'].includes(job.stage)) return;
  const treeWork = input.file.held.some((item) => heldKindOf(item) === 'tree_work_priced_by_hand');
  // The restriction is written with the hold itself: a tree brief has no job-type fact, so the case may
  // never read as ready, and the marker must not wait for the property to be placed.
  if (treeWork && (job.scope as Record<string, unknown> | null)?.[TREE_WORK_SCOPE_KEY] !== true) {
    const marked = { ...(job.scope as Record<string, unknown> | null), [TREE_WORK_SCOPE_KEY]: true };
    await scope.tx.update(schema.jobs).set({ scope: marked }).where(mine);
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: input.by,
      subjectId: job.id,
      payload: { scopeVersion: job.scopeVersion },
      idempotencyKey: `job.enquiry_projected:${job.id}:tree-work:${await lastEventOn(scope, 'jobs', job.id)}`,
      jobId: job.id,
    });
    job.scope = marked;
  }
  const locationFact = input.file.facts.findLast((fact) => fact.key === 'location');
  const postcode =
    locationFact && formContextProven(input.file, locationFact) ? fullPostcodeIn(locationFact.value) : null;
  // A tree brief has no job-type fact and is never priced here, so it never reads as ready: the
  // postcode she confirmed still has to reach the property before Ben places the team.
  if (!postcode || (!treeWork && !isReady(input.file) && !input.file.job.quoteRef)) return;

  const addressFact = input.file.facts.findLast((fact) => fact.key === 'service_address');
  let address: Record<string, string> = {};
  if (addressFact && formContextProven(input.file, addressFact)) {
    try {
      const parsed = PostalAddress.safeParse(JSON.parse(addressFact.value));
      if (parsed.success && fullPostcodeIn(parsed.data.postcode) === postcode) {
        address = {
          line1: parsed.data.line1.trim(),
          town: parsed.data.town.trim(),
          ...(parsed.data.line2 ? { line2: parsed.data.line2.trim() } : {}),
        };
      }
    } catch {
      /* A malformed address remains on the case file for Ben; it is never guessed. */
    }
  }
  // What was typed, before any rental resolves it: the job remembers it, so a replay of the same words
  // is told from a correction naming another home.
  const typedKey = treeWork && Object.keys(address).length ? serviceDedupeKey(postcode, address) : null;
  const unchangedAddress =
    typedKey !== null && (job.scope as Record<string, unknown> | null)?.[TREE_TYPED_ADDRESS_KEY] === typedKey;
  const propertyId = await placeServiceProperty(scope, {
    job,
    postcode,
    address,
    location: input.location ?? (treeWork ? intakePostcodePoint(postcode) : null),
    by: input.by,
    retry: [input.file.id, input.file.facts.length, input.file.turns.length],
    holdAmbiguousHome: treeWork,
    unchangedAddress,
  });
  const [objective] = await scope.tx
    .select()
    .from(schema.objectives)
    .where(
      and(eq(schema.objectives.businessId, scope.businessId), eq(schema.objectives.id, job.objectiveId)),
    );
  const reviewedSources = (job.scope as { scopeReviewTurnIds?: unknown }).scopeReviewTurnIds;
  const reviewed =
    input.file.scopeReviewTurnId &&
    Array.isArray(reviewedSources) &&
    reviewedSources.includes(input.file.scopeReviewTurnId);
  const work = input.file.job.quoteRef && !reviewed && !input.amend ? undefined : input.lines;
  const projected = work?.length ? projectedWork(work) : null;
  const title = projected
    ? projected.title
    : objective!.title === UNTITLED_ENQUIRY
      ? (input.file.job.type ?? 'Tree work')
      : objective!.title;
  if (objective!.title !== title || objective!.propertyId !== propertyId) {
    await scope.tx
      .update(schema.objectives)
      .set({ title, propertyId })
      .where(
        and(eq(schema.objectives.businessId, scope.businessId), eq(schema.objectives.id, job.objectiveId)),
      );
    await appendEvent(scope, {
      type: 'objective.enquiry_projected',
      actor: input.by,
      subjectId: job.objectiveId,
      payload: {},
      idempotencyKey: `objective.enquiry_projected:${job.objectiveId}:${canonicalHash([input.file.facts.length, input.file.turns.length, title, propertyId, await lastEventOn(scope, 'objectives', job.objectiveId)])}`,
      jobId: job.id,
    });
  }
  const marked = projected
    ? { ...(job.scope as Record<string, unknown>), summary: projected.summary, lines: projected.lines }
    : (job.scope as Record<string, unknown>);
  // Ben's hand price on tree work books only to a handyman holding the tree accreditation (`jobNeeds`).
  const projectedScope = treeWork
    ? { ...marked, [TREE_WORK_SCOPE_KEY]: true, ...(typedKey ? { [TREE_TYPED_ADDRESS_KEY]: typedKey } : {}) }
    : marked;
  if (job.propertyId !== propertyId || canonicalHash(job.scope) !== canonicalHash(projectedScope)) {
    await scope.tx.update(schema.jobs).set({ propertyId, scope: projectedScope }).where(mine);
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: input.by,
      subjectId: job.id,
      payload: { scopeVersion: job.scopeVersion },
      idempotencyKey: `job.enquiry_projected:${job.id}:${canonicalHash([input.file.facts.length, input.file.turns.length, propertyId, projectedScope, await lastEventOn(scope, 'jobs', job.id)])}`,
      jobId: job.id,
    });
  }
  // The draft lane hands a tenant's repair to their landlord before pricing; a tree job has no draft, so
  // the same proven-tenancy handover runs here, once the home is placed.
  if (treeWork) {
    await returnRepairToRequester(scope, { jobId: job.id, by: input.by });
    await handRepairToLandlord(scope, { jobId: job.id, by: input.by });
  }
}

/** A full service address must be on record before setting off for the visit or the final invoice. */
export async function serviceAddressOf(scope: BusinessScope, jobId: string) {
  const [property] = await scope.tx
    .select({ address: schema.properties.address, postcode: schema.properties.postcode })
    .from(schema.jobs)
    .innerJoin(
      schema.properties,
      and(
        eq(schema.properties.businessId, schema.jobs.businessId),
        eq(schema.properties.id, schema.jobs.propertyId),
      ),
    )
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  if (!property) return null;
  const parts = property.address as Record<string, unknown>;
  const read = (key: string) => (typeof parts[key] === 'string' ? (parts[key] as string).trim() : undefined);
  const parsed = PostalAddress.safeParse({
    line1: read('line1'),
    ...(read('line2') ? { line2: read('line2') } : {}),
    town: read('town'),
    postcode: fullPostcodeIn(property.postcode),
  });
  return parsed.success ? parsed.data : null;
}

/**
 * The full postcode held for the job's property, or null. It is all that paying and the deposit
 * invoice need: the street address is asked for once the customer has paid.
 */
export async function jobPostcodeOf(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [row] = await scope.tx
    .select({ postcode: schema.properties.postcode })
    .from(schema.jobs)
    .leftJoin(
      schema.properties,
      and(
        eq(schema.properties.businessId, schema.jobs.businessId),
        eq(schema.properties.id, schema.jobs.propertyId),
      ),
    )
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  return fullPostcodeIn(row?.postcode ?? null);
}

/**
 * Whether a paid job still needs its full service address, and the full postcode already held for it
 * (to fill in for the customer). Never the street address itself.
 */
export async function serviceAddressNeed(
  scope: BusinessScope,
  jobId: string,
): Promise<{ needed: boolean; postcode: string | null }> {
  return { needed: !(await serviceAddressOf(scope, jobId)), postcode: await jobPostcodeOf(scope, jobId) };
}

/**
 * Where to look for the address of a job that has none on record: the point its property is held at,
 * rounded to about a kilometre so no door is sent anywhere. Null once the address is on record.
 */
export async function addressSearchAreaOf(
  scope: BusinessScope,
  jobId: string,
): Promise<{ near: { latitude: number; longitude: number } | null } | null> {
  if (await serviceAddressOf(scope, jobId)) return null;
  const [property] = await scope.tx
    .select({ latitude: schema.properties.latitude, longitude: schema.properties.longitude })
    .from(schema.jobs)
    .innerJoin(
      schema.properties,
      and(
        eq(schema.properties.businessId, schema.jobs.businessId),
        eq(schema.properties.id, schema.jobs.propertyId),
      ),
    )
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  const rounded = (value: number) => Math.round(value * 100) / 100;
  return {
    near:
      property?.latitude != null && property.longitude != null
        ? { latitude: rounded(property.latitude), longitude: rounded(property.longitude) }
        : null,
  };
}

/** Why a service address given for a job was not recorded. */
export type ServiceAddressRefusal =
  /** The job is not one an address can be given for now: not found, unpaid and past being booked, or ended. */
  | 'not_open'
  /** The postcode is not a full UK postcode. */
  | 'postcode_invalid'
  /** The postcode is in a different area from the one the job was priced and matched on. */
  | 'address_outside_quote'
  /** A different full address is already on record for the job. */
  | 'address_on_record';

const outwardOf = (postcode: string) => postcode.split(' ')[0]!;

/** Whether a job at this stage can take an address from its quote page. A `paid` job takes one until it ends. */
export function takesServiceAddress(stage: string, paid: boolean): boolean {
  return paid
    ? !(ENDED_JOB_STAGES as readonly string[]).includes(stage)
    : ['enquiry', 'scoping', 'chat_scoping', 'quoted', 'accepted'].includes(stage);
}

/**
 * The customer gives the job's full service address themselves on their quote page: after paying, or
 * before it for a job with no full postcode. It is recorded on the job's property through the same
 * path as the enquiry projection, never anywhere else: no event carries it. A postcode outside the
 * area the job was priced and matched on is refused, never re-priced here. The same address given
 * again records nothing new.
 */
export async function recordServiceAddress(
  scope: BusinessScope,
  input: { jobId: string; address: PostalAddress; by: Actor; paid?: boolean },
): Promise<{ recorded: true } | { refused: ServiceAddressRefusal }> {
  const mine = and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, input.jobId));
  const [job] = await scope.tx.select().from(schema.jobs).where(mine).for('update');
  if (!job || !takesServiceAddress(job.stage, input.paid ?? false)) return { refused: 'not_open' };
  const given = input.address.postcode.trim().toUpperCase();
  const postcode = fullPostcodeIn(given);
  if (!postcode || postcode.replace(' ', '') !== given.replace(/\s+/g, ''))
    return { refused: 'postcode_invalid' };
  const address: Record<string, string> = {
    line1: input.address.line1.trim(),
    town: input.address.town.trim(),
    ...(input.address.line2?.trim() ? { line2: input.address.line2.trim() } : {}),
  };
  if (!address.line1 || !address.town) return { refused: 'not_open' };
  const [held] = job.propertyId
    ? await scope.tx
        .select({
          postcode: schema.properties.postcode,
          latitude: schema.properties.latitude,
          longitude: schema.properties.longitude,
        })
        .from(schema.properties)
        .where(
          and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.id, job.propertyId)),
        )
    : [];
  const heldPostcode = fullPostcodeIn(held?.postcode ?? null);
  if (heldPostcode && outwardOf(heldPostcode) !== outwardOf(postcode))
    return { refused: 'address_outside_quote' };
  const onRecord = await serviceAddressOf(scope, job.id);
  if (onRecord) {
    const same = (a: PostalAddress) =>
      canonicalHash([
        a.postcode,
        ...[a.line1, a.line2 ?? '', a.town].map((part) => part.trim().toLowerCase().replace(/\s+/g, ' ')),
      ]);
    return same(onRecord) === same({ ...address, postcode } as PostalAddress)
      ? { recorded: true }
      : { refused: 'address_on_record' };
  }
  const propertyId = await placeServiceProperty(scope, {
    job,
    postcode,
    address,
    // A paid job is already matched to handymen by distance: a different door in the same area must
    // not leave it unplaced. The point held is only an approximation for the new postcode.
    location:
      input.paid && held?.latitude != null && held.longitude != null
        ? { latitude: held.latitude, longitude: held.longitude, source: 'district' }
        : null,
    by: input.by,
    retry: ['service-address', postcode],
  });
  if (job.propertyId !== propertyId) {
    await scope.tx.update(schema.jobs).set({ propertyId }).where(mine);
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: input.by,
      subjectId: job.id,
      payload: { scopeVersion: job.scopeVersion },
      idempotencyKey: `job.enquiry_projected:${job.id}:${canonicalHash(['service-address', propertyId, await lastEventOn(scope, 'jobs', job.id)])}`,
      jobId: job.id,
    });
    const objective = and(
      eq(schema.objectives.businessId, scope.businessId),
      eq(schema.objectives.id, job.objectiveId),
    );
    const [goal] = await scope.tx
      .select({ propertyId: schema.objectives.propertyId })
      .from(schema.objectives)
      .where(objective);
    if (goal && goal.propertyId !== propertyId) {
      await scope.tx.update(schema.objectives).set({ propertyId }).where(objective);
      await appendEvent(scope, {
        type: 'objective.enquiry_projected',
        actor: input.by,
        subjectId: job.objectiveId,
        payload: {},
        idempotencyKey: `objective.enquiry_projected:${job.objectiveId}:${canonicalHash(['service-address', propertyId, await lastEventOn(scope, 'objectives', job.objectiveId)])}`,
        jobId: job.id,
      });
    }
  }
  return { recorded: true };
}
