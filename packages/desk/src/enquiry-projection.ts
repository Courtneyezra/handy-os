/** Confirmed enquiry facts become the job's service property and work, before pricing queues offers. */
import { PostalAddress, type Actor } from '@handy-os/contracts';
import { contactOfJob, appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { canonicalHash, liveTenanciesOf, lockProperties, serviceDedupeKey } from '@handy-os/identity';
import { and, desc, eq } from 'drizzle-orm';
import { formContextProven, isReady, type CaseFile } from './case-file';
import { fullPostcodeIn } from './lexicon';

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
  quantity?: number;
  assumptions?: readonly string[];
  notIncluded?: readonly string[];
}
/**
 * Whether two writings of an address in one postcode name one door, by their numbers: a tenant who
 * types "Rd" for the "Road" their landlord typed still means their own home.
 */
function sameDoor(a: Record<string, string>, b: Record<string, string>): boolean {
  const numbers = (address: Record<string, string>) =>
    (`${address.line1 ?? ''} ${address.line2 ?? ''}`.toLowerCase().match(/\d+[a-z]?\b/g) ?? [])
      .sort()
      .join(' ');
  return numbers(a) !== '' && numbers(a) === numbers(b);
}

/**
 * The latest event on a row. Every change to the row has one, so it names the state a projection
 * changes from: a projection keyed by it never collides with an earlier one that reached the same
 * state, as when a retried desk turn projects again what a failed attempt projected before the
 * quote moved the row on.
 */
async function lastEventOn(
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

/**
 * The job's service property for a postcode and the address given with it (empty when only the
 * postcode is known): the one place a service property is created or completed, with its events.
 * `retry` names what asked, so the same request retried records nothing new.
 */
async function placeServiceProperty(
  scope: BusinessScope,
  input: {
    job: { id: string; propertyId: string | null; customerPartyId: string; tenantPartyId: string | null };
    postcode: string;
    address: Record<string, string>;
    location: EnquiryLocation | null;
    by: Actor;
    retry: readonly unknown[];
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
  if (
    previous?.postcode === postcode &&
    (!Object.keys(address).length ||
      (sameDoor(previous.address as Record<string, string>, address) &&
        (await liveTenanciesOf(scope, contactOfJob(input.job))).some((t) => t.propertyId === previous.id)))
  )
    address = previous.address as Record<string, string>;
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
  const [job] = await scope.tx.select().from(schema.jobs).where(mine).for('update');
  if (!job || !['enquiry', 'scoping', 'chat_scoping', 'quoted', 'accepted'].includes(job.stage)) return;
  const locationFact = input.file.facts.findLast((fact) => fact.key === 'location');
  const postcode =
    locationFact && formContextProven(input.file, locationFact) ? fullPostcodeIn(locationFact.value) : null;
  if (!postcode || (!isReady(input.file) && !input.file.job.quoteRef)) return;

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
  const propertyId = await placeServiceProperty(scope, {
    job,
    postcode,
    address,
    location: input.location ?? null,
    by: input.by,
    retry: [input.file.id, input.file.facts.length, input.file.turns.length],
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
  const title = work?.length
    ? work.map((line) => line.title).join('; ')
    : objective!.title === 'New enquiry'
      ? input.file.job.type!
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
  const projectedScope = work?.length
    ? {
        ...(job.scope as Record<string, unknown>),
        summary: work.map((line) => [line.title, line.detail].filter(Boolean).join(': ')).join('\n'),
        lines: work.map((line) => ({
          lineId: line.lineId,
          category: line.category ?? null,
          title: line.title,
          detail: line.detail ?? null,
          assumptions: line.assumptions ?? [],
          notIncluded: line.notIncluded ?? [],
          ...(line.quantity ? { quantity: line.quantity } : {}),
        })),
      }
    : job.scope;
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
}

/** A full service address must be on record before billing or setting off for a visit. */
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
 * Whether the job still needs its full service address before it is booked, and the full postcode
 * already held for it (to fill in for the customer). Never the street address itself.
 */
export async function serviceAddressNeed(
  scope: BusinessScope,
  jobId: string,
): Promise<{ needed: boolean; postcode: string | null }> {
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
  const postcode = fullPostcodeIn(row?.postcode ?? null);
  return { needed: !(await serviceAddressOf(scope, jobId)), postcode };
}

/** Why a service address given for a job was not recorded. */
export type ServiceAddressRefusal =
  /** The job is not one an address can be given for now: not found, or past being booked. */
  | 'not_open'
  /** The postcode is not a full UK postcode. */
  | 'postcode_invalid'
  /** The postcode is in a different area from the one the job was priced and matched on. */
  | 'address_outside_quote'
  /** A different full address is already on record for the job. */
  | 'address_on_record';

const outwardOf = (postcode: string) => postcode.split(' ')[0]!;

/**
 * The customer gives the job's full service address themselves (the quote page's payment step). It
 * is recorded on the job's property through the same path as the enquiry projection, never
 * anywhere else: no event carries it. A postcode outside the area the job was priced and matched
 * on is refused, never re-priced here. The same address given again records nothing new.
 */
export async function recordServiceAddress(
  scope: BusinessScope,
  input: {
    jobId: string;
    address: PostalAddress;
    by: Actor;
    /**
     * The customer changes the address on her paid link (`recordVisitAddress`): a different full
     * address replaces the one on record, in the same area, until the handyman sets off.
     */
    replace?: boolean;
  },
): Promise<{ recorded: true; changed: boolean } | { refused: ServiceAddressRefusal }> {
  const mine = and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, input.jobId));
  const [job] = await scope.tx.select().from(schema.jobs).where(mine).for('update');
  const stages = input.replace
    ? ['quoted', 'accepted', 'scheduled']
    : ['enquiry', 'scoping', 'chat_scoping', 'quoted', 'accepted', 'scheduled'];
  if (!job || !stages.includes(job.stage) || job.progressStep !== null) return { refused: 'not_open' };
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
        .select({ postcode: schema.properties.postcode })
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
    if (same(onRecord) === same({ ...address, postcode } as PostalAddress))
      return { recorded: true, changed: false };
    if (!input.replace) return { refused: 'address_on_record' };
  }
  const propertyId = await placeServiceProperty(scope, {
    job,
    postcode,
    address,
    location: null,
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
  return { recorded: true, changed: job.propertyId !== propertyId };
}

/** Why the customer's address on her paid link was not recorded. */
export type VisitAddressRefusal = Exclude<ServiceAddressRefusal, 'address_on_record'> | 'on_the_way';

/**
 * The customer gives or changes the job's full service address, and her access notes (parking,
 * access, pets), on her paid link (the founder's decision of 23 Nov 2026: she pays first). Until the
 * handyman sets off: from then she messages us. The address goes to the job's property through the
 * one path above; the notes are her words, kept on that property row (the handyman's job sheet reads
 * them) and on no event. `accessNotes` undefined keeps the notes she gave before, carried to a new
 * property when the address moved; an empty string clears them.
 */
export async function recordVisitAddress(
  scope: BusinessScope,
  input: { jobId: string; address: PostalAddress; accessNotes?: string; by: Actor },
): Promise<{ recorded: true; changed: boolean } | { refused: VisitAddressRefusal }> {
  const mine = and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, input.jobId));
  const [job] = await scope.tx
    .select({ progressStep: schema.jobs.progressStep, propertyId: schema.jobs.propertyId })
    .from(schema.jobs)
    .where(mine)
    .for('update');
  if (!job) return { refused: 'not_open' };
  if (job.progressStep !== null) return { refused: 'on_the_way' };
  const hadAddress = Boolean(await serviceAddressOf(scope, input.jobId));
  const before = job.propertyId ? await notesOfProperty(scope, job.propertyId) : null;
  const recorded = await recordServiceAddress(scope, { ...input, replace: true });
  if ('refused' in recorded) return recorded as { refused: VisitAddressRefusal };
  const [now] = await scope.tx.select({ propertyId: schema.jobs.propertyId }).from(schema.jobs).where(mine);
  const propertyId = now!.propertyId!;
  const held = await notesOfProperty(scope, propertyId);
  const notes = input.accessNotes !== undefined ? input.accessNotes.trim() || null : (held ?? before ?? null);
  if (notes !== held) {
    await scope.tx
      .update(schema.properties)
      .set({ accessNotes: notes })
      .where(and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.id, propertyId)));
    await appendEvent(scope, {
      type: 'property.access_notes_recorded',
      actor: input.by,
      subjectId: propertyId,
      payload: {},
      idempotencyKey: `property.access_notes_recorded:${propertyId}:${canonicalHash([notes, await lastEventOn(scope, 'properties', propertyId)])}`,
      jobId: input.jobId,
    });
  }
  return { recorded: true, changed: recorded.changed || notes !== held || !hadAddress };
}

async function notesOfProperty(scope: BusinessScope, propertyId: string): Promise<string | null> {
  const [row] = await scope.tx
    .select({ accessNotes: schema.properties.accessNotes })
    .from(schema.properties)
    .where(and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.id, propertyId)));
  return row?.accessNotes ?? null;
}

/** The access notes on the job's property, in her words: for her own link. */
export async function accessNotesOf(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [job] = await scope.tx
    .select({ propertyId: schema.jobs.propertyId })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  return job?.propertyId ? notesOfProperty(scope, job.propertyId) : null;
}
