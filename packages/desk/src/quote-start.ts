/**
 * A QUOTE FOR SOMEONE WHO HAS NOT WRITTEN IN. Ben names them, or picks a past customer, and a job is
 * opened for him to quote. One number is one person, so a number already held opens its holder and
 * makes no second record; where they have a job to quote already, that is the one. The area is asked
 * before anything is written. No conversation is opened and nothing is sent: the job is marked
 * (`STARTED_AT_DESK`) so their first message joins it instead of opening another.
 */
import {
  partyActor,
  STAGES_BEFORE_ACCEPTANCE,
  type Actor,
  type DeskStartQuoteRequest,
  type DeskStartQuoteResult,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import {
  can,
  findPartyByAddress,
  loadPrincipal,
  parsePhone,
  PermissionDeniedError,
  partyForTypedPhone,
} from '@handy-os/identity';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { checkServiceArea, districtOf } from './business-policy';
import { openEnquiryJob, UNTITLED_ENQUIRY } from './database-store';
import { placeServiceProperty, type EnquiryLocation } from './enquiry-projection';
import { fullPostcodeIn } from './lexicon';
import { districtCentre } from './postcode-locations';

const { jobs, objectives, parties, properties } = schema;

/** The key of `jobs.scope` that marks a job Ben opened from the desk before the person had a conversation. */
export const STARTED_AT_DESK = 'startedAtDesk';

export interface StartDeskQuoteInput {
  request: DeskStartQuoteRequest;
  byPartyId: string;
  /** Places a full postcode; absent, at the centre of its district. */
  locate?: (postcode: string) => EnquiryLocation | null;
  /** Staging's test numbers: the only ones a new person may be recorded with. Absent, any. */
  allowedPhones?: readonly string[];
}

const refused = (
  reason: Extract<DeskStartQuoteResult, { outcome: 'refused' }>['reason'],
): DeskStartQuoteResult => ({ outcome: 'refused', reason });

export async function startDeskQuote(
  scope: BusinessScope,
  input: StartDeskQuoteInput,
): Promise<DeskStartQuoteResult> {
  const operator = await loadPrincipal(scope, input.byPartyId);
  if (!operator || !can(operator, 'approvals.decide'))
    throw new PermissionDeniedError(input.byPartyId, 'approvals.decide');
  const by = partyActor(input.byPartyId);
  const { request } = input;
  const postcode = request.postcode === undefined ? undefined : fullPostcodeIn(request.postcode);
  if (postcode === null) return refused('postcode_invalid');
  if (request.who === 'past') return quoteFor(scope, { ...input, partyId: request.partyId, postcode, by });
  const phone = parsePhone(request.phone);
  if (!phone) return refused('phone_invalid');
  const known = await findPartyByAddress(scope, { kind: 'phone_e164', value: phone });
  if (known) return quoteFor(scope, { ...input, partyId: known.partyId, postcode, by });
  if (input.allowedPhones && !input.allowedPhones.includes(phone)) return refused('not_allowed_in_staging');
  const outside = await outsideArea(scope, postcode!);
  if (outside) return outside;
  const { partyId } = await partyForTypedPhone(scope, {
    phone,
    name: request.name,
    createdFrom: 'staff',
    by,
  });
  // Asked again of the holder: another press may have recorded the number since it was looked up.
  return quoteFor(scope, { ...input, partyId, postcode, by });
}

async function outsideArea(scope: BusinessScope, postcode: string): Promise<DeskStartQuoteResult | null> {
  return (await checkServiceArea(scope, postcode)).status === 'not_covered'
    ? { outcome: 'outside_area', district: districtOf(postcode) }
    : null;
}

/** The job to quote for a person on record: one they have, or a new one. */
async function quoteFor(
  scope: BusinessScope,
  input: StartDeskQuoteInput & { partyId: string; postcode: string | undefined; by: Actor },
): Promise<DeskStartQuoteResult> {
  // Held until the job is written, so a second press finds it and opens no other.
  const [party] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, input.partyId)))
    .for('update');
  if (!party) return refused('not_a_customer');
  const principal = await loadPrincipal(scope, input.partyId);
  if (principal && (can(principal, 'desk.view_all') || can(principal, 'offers.respond')))
    return refused('not_a_customer');

  const theirs = await scope.tx
    .select({
      jobId: jobs.id,
      stage: jobs.stage,
      closedAt: jobs.closedAt,
      tenantPartyId: jobs.tenantPartyId,
      title: objectives.title,
      propertyId: properties.id,
      postcode: properties.postcode,
    })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.customerPartyId, input.partyId)))
    .orderBy(desc(jobs.createdAt), desc(jobs.id));
  const open = theirs.filter((job) => !job.closedAt && STAGES_BEFORE_ACCEPTANCE.includes(job.stage));
  if (open.length)
    return {
      outcome: 'open_jobs',
      name: party.name,
      jobs: open.map(({ jobId, title, stage }) => ({ jobId, title, stage })),
    };

  // Their own door: a home a tenant reported from is not assumed to be where the new work is.
  const last = theirs.find((job) => job.postcode && !job.tenantPartyId);
  const postcode = input.postcode ?? fullPostcodeIn(last?.postcode ?? '');
  if (!postcode) return refused('postcode_needed');
  const outside = await outsideArea(scope, postcode);
  if (outside) return outside;

  const { jobId, objectiveId } = await openEnquiryJob(scope, {
    customerPartyId: input.partyId,
    by: input.by,
  });
  const propertyId =
    last?.propertyId && fullPostcodeIn(last.postcode!) === postcode
      ? last.propertyId
      : await placeServiceProperty(scope, {
          job: { id: jobId, propertyId: null, customerPartyId: input.partyId, tenantPartyId: null },
          postcode,
          address: {},
          location: (input.locate ?? districtCentre)(postcode),
          by: input.by,
          retry: [jobId],
        });
  await scope.tx
    .update(objectives)
    .set({ propertyId })
    .where(and(eq(objectives.businessId, scope.businessId), eq(objectives.id, objectiveId)));
  await appendEvent(scope, {
    type: 'objective.enquiry_projected',
    actor: input.by,
    subjectId: objectiveId,
    payload: {},
    idempotencyKey: `objective.enquiry_projected:${objectiveId}:desk`,
    jobId,
  });
  const [job] = await scope.tx
    .update(jobs)
    .set({ propertyId, scope: { [STARTED_AT_DESK]: true } })
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .returning({ scopeVersion: jobs.scopeVersion });
  await appendEvent(scope, {
    type: 'job.enquiry_projected',
    actor: input.by,
    subjectId: jobId,
    payload: { scopeVersion: job!.scopeVersion },
    idempotencyKey: `job.enquiry_projected:${jobId}:desk`,
    jobId,
  });
  return { outcome: 'started', jobId };
}

/**
 * Name a job nobody has described after the work it is quoted for, so the desk's lists and the quote
 * message say what it is. A job that has a title keeps it.
 */
export async function titleUntitledJob(
  scope: BusinessScope,
  input: { jobId: string; title: string; by: Actor; key: string },
): Promise<void> {
  const [row] = await scope.tx
    .select({ id: objectives.id })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobs.id, input.jobId),
        eq(objectives.title, UNTITLED_ENQUIRY),
        isNull(jobs.closedAt),
      ),
    );
  if (!row || !input.title.trim()) return;
  await scope.tx
    .update(objectives)
    .set({ title: input.title.trim() })
    .where(and(eq(objectives.businessId, scope.businessId), eq(objectives.id, row.id)));
  await appendEvent(scope, {
    type: 'objective.enquiry_projected',
    actor: input.by,
    subjectId: row.id,
    payload: {},
    idempotencyKey: `objective.enquiry_projected:${row.id}:titled:${input.key}`,
    jobId: input.jobId,
  });
}
