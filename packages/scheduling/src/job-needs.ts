/**
 * What a job asks of whoever does it: the skills and accreditations, the minutes and the place.
 * Matching, day planning, customer picks and the price writer all read it here, so a job is judged
 * by one reading whichever of them asks.
 */
import {
  holdsTrade,
  isUuid,
  subcategoriesFor,
  subcategoriesOf,
  TREE_WORK_ACCREDITATION,
  TREE_WORK_SCOPE_KEY,
  type CustomerTimeframe,
  type JobCategory,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { longestPickMinutes, onSiteMinutes, ownPriceOf } from '@handy-os/quoting';
import { and, desc, eq, inArray, ne } from 'drizzle-orm';
import { collectionTripMinutes, withCollectionTrip } from './availability-settings';
import { loadJobBooking } from './bookings';
import type { LatLng } from './distance';

const { jobs, properties, quoteLines, quoteVersions, quotes, tasks } = schema;

/** A skill or accreditation as it is compared: trimmed and in lower case. */
export const normaliseSkill = (skill: string): string => skill.trim().toLowerCase();

/**
 * Whether a handyman's ticked trades cover one skill a job needs. A skill a task names is held only
 * by its own tick; one read from the quote's categories is also held by the old Other tick when it is
 * a trade added since, until he answers for it.
 */
export const holdsNeededSkill = (
  needs: Pick<JobNeeds, 'quoteSkills'>,
  held: readonly string[],
  skill: string,
): boolean => (needs.quoteSkills.includes(skill) ? holdsTrade(held, skill) : held.includes(skill));

export class JobNotFoundError extends Error {
  constructor(readonly jobId: string) {
    super(`job ${jobId} is not held by this business`);
    this.name = 'JobNotFoundError';
  }
}

/** One quote line of the work sold and what doing it needs. */
export interface NeededLine {
  id: string;
  /** The line's trade, as `skills` reads it. */
  skill: string;
  /** The sub-categories a handyman needs a yes for: the line's own, or every one of its trade when it names none. */
  subcategories: string[];
  status: string;
  minutes: number;
  allowanceMinutes: number;
  requiresMaterialCollection: boolean;
}

export interface JobNeeds {
  customerTimeframe: CustomerTimeframe | null;
  skills: string[];
  /** The part of `skills` read from the quote's categories: only these may be covered by an old Other tick. */
  quoteSkills: string[];
  accreditations: string[];
  /**
   * The sub-categories the quote's lines need, each of which a handyman must have answered yes to:
   * a line's own, or every one of its category when it names none.
   */
  subcategories: string[];
  /** The skills in `skills` that `subcategories` stand for; a handyman's answers replace his tick for them. */
  subcategorySkills: string[];
  /**
   * The standing quote version's work as quoted, before anything is sold: every counted line not declined,
   * service options left out. Null with no such version. A team day's quote-time days read it; what is
   * booked reads the work actually sold (`soldLines`).
   */
  quoted: SoldWork | null;
  /** The diary minutes the job takes, as estimated so far: the work, and any materials trip. */
  minutes: number;
  /**
   * The most the work may come to: until the job is booked she may keep either option of an
   * either-or pair, so a day held for it before then is sized for the longer.
   */
  longestMinutes: number;
  /** Where the work is. Null while the enquiry has not said, or the address has not been placed. */
  location: LatLng | null;
  /** True when `location` is the centre of the postcode district, not the postcode's own point. */
  locationFromDistrict: boolean;
}

/**
 * Non-cancelled tasks own skills, accreditations and duration. With none, the latest quote version
 * supplies skills from categories and duration via onSiteMinutes; it supplies no accreditations.
 * Until the job is booked the categories are those of both options of an either-or pair.
 * Tasks that name no skill at all (the ones a booking makes from the quote's lines) keep their own
 * duration and leave the skills to the quote, so a booked job the desk moves can still be matched.
 * A materials trip is in no task's or line's minutes: the quote version's lines say whether it is
 * added to either duration.
 * Matching and day planning share this fallback so a new lead's work still consumes capacity.
 * See matcher.test.ts in @handy-os/orchestration for draft-duration and task-precedence regressions.
 */
export async function jobNeeds(scope: BusinessScope, jobId: string): Promise<JobNeeds> {
  if (!isUuid(jobId)) throw new JobNotFoundError(jobId);
  const [job] = await scope.tx
    .select({
      latitude: properties.latitude,
      longitude: properties.longitude,
      locationSource: properties.locationSource,
      customerTimeframe: jobs.customerTimeframe,
      scope: jobs.scope,
    })
    .from(jobs)
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) throw new JobNotFoundError(jobId);
  const work = await scope.tx
    .select({
      requiredSkills: tasks.requiredSkills,
      requiredAccreditations: tasks.requiredAccreditations,
      estimatedMinutes: tasks.estimatedMinutes,
    })
    .from(tasks)
    .where(
      and(eq(tasks.businessId, scope.businessId), eq(tasks.jobId, jobId), ne(tasks.status, 'cancelled')),
    );
  let categories: string[] = [];
  const needed = new Set<string>();
  const neededSkills = new Set<string>();
  let quoteMinutes = 0;
  let longestQuoteMinutes = 0;
  let tripMinutes = 0;
  let longestTripMinutes = 0;
  let quoted: SoldWork | null = null;
  // The tasks a booking makes from the quote's lines name no skill: the quote still says what the work is.
  const unskilled = work.every((task) => task.requiredSkills.length === 0);
  const [quote] = await scope.tx
    .select({ id: quotes.id })
    .from(quotes)
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.jobId, jobId)));
  if (quote) {
    const versions = await scope.tx
      .select({ id: quoteVersions.id, status: quoteVersions.status, pricing: quoteVersions.pricing })
      .from(quoteVersions)
      .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.quoteId, quote.id)))
      .orderBy(desc(quoteVersions.versionNo));
    // The newest version, passing over a handyman's own price that does not stand: one still
    // proposed, or one withdrawn or beaten. His lines may carry his own times (the Feed's send),
    // and those are the job's time only once the customer has picked him.
    const version = versions.find(
      (v) =>
        v.status !== 'proposed' &&
        !((v.status === 'declined' || v.status === 'superseded') && ownPriceOf(v.pricing)),
    );
    if (version) {
      const booked = (await loadJobBooking(scope, jobId))?.status === 'confirmed';
      const lines = await scope.tx
        .select({
          id: quoteLines.id,
          lineKey: quoteLines.lineKey,
          priceBasis: quoteLines.priceBasis,
          category: quoteLines.category,
          subcategories: quoteLines.subcategories,
          status: quoteLines.status,
          minutes: quoteLines.minutes,
          allowanceMinutes: quoteLines.allowanceMinutes,
          eitherOr: quoteLines.eitherOr,
          spare: quoteLines.spare,
          requiresMaterialCollection: quoteLines.requiresMaterialCollection,
        })
        .from(quoteLines)
        .where(and(eq(quoteLines.businessId, scope.businessId), eq(quoteLines.quoteVersionId, version.id)));
      const counted = lines.filter((line) => !line.spare);
      quoted = {
        versionId: version.id,
        lineKeys: counted
          .filter((line) => line.status !== 'declined' && line.priceBasis !== 'service_option')
          .map((line) => line.lineKey),
      };
      const kept = booked ? counted.filter((line) => line.status !== 'declined') : counted;
      const open = booked ? [] : lines.filter((line) => line.spare && line.status !== 'declined');
      tripMinutes = await collectionTripMinutes(scope, kept);
      longestTripMinutes = await collectionTripMinutes(scope, [...kept, ...open]);
      if (unskilled) {
        categories = [...kept, ...open].map((line) => line.category.replace(/_minor$/, ''));
        for (const line of [...kept, ...open]) {
          const keys = subcategoriesNeeded(line);
          for (const key of keys) needed.add(key);
          if (keys.length) neededSkills.add(skillOf(line));
        }
        quoteMinutes = onSiteMinutes(kept);
        longestQuoteMinutes = longestPickMinutes(kept, open);
      }
    }
  }
  const distinct = (values: string[]) => [...new Set(values.map(normaliseSkill).filter(Boolean))].sort();
  const taskMinutes = work.reduce((sum, t) => sum + (t.estimatedMinutes ?? 0), 0);
  return {
    customerTimeframe: job.customerTimeframe,
    skills: distinct(unskilled ? categories : work.flatMap((t) => t.requiredSkills)),
    quoteSkills: unskilled ? distinct(categories) : [],
    accreditations: distinct([
      ...work.flatMap((t) => t.requiredAccreditations),
      ...((job.scope as Record<string, unknown> | null)?.[TREE_WORK_SCOPE_KEY] === true
        ? [TREE_WORK_ACCREDITATION]
        : []),
    ]),
    subcategories: [...needed].sort(),
    subcategorySkills: [...neededSkills].sort(),
    quoted,
    minutes: withCollectionTrip(work.length ? taskMinutes : quoteMinutes, tripMinutes),
    longestMinutes: withCollectionTrip(work.length ? taskMinutes : longestQuoteMinutes, longestTripMinutes),
    location:
      job.latitude !== null && job.longitude !== null
        ? { latitude: job.latitude, longitude: job.longitude }
        : null,
    locationFromDistrict:
      job.latitude !== null && job.longitude !== null && job.locationSource === 'district',
  };
}

/** A quote line's trade, as `skills` reads it. */
const skillOf = (line: { category: string }): string => normaliseSkill(line.category.replace(/_minor$/, ''));

/** The sub-categories a line needs a yes for: its own, or every one of its category when it names none. */
function subcategoriesNeeded(line: { category: string; subcategories: readonly string[] }): string[] {
  const category = line.category as JobCategory;
  const own = subcategoriesFor(category, line.subcategories);
  return own.length ? own : subcategoriesOf(category).map((entry) => entry.key);
}

/** The work a customer buys: the quote version and the keys of the lines she keeps on it. */
export interface SoldWork {
  versionId: string;
  lineKeys: readonly string[];
}

/**
 * The work sold as lines, each with what it alone needs, as `jobNeeds` reads a line: exactly the lines she
 * keeps on the version she buys, whichever option of an either-or pair that is, in the order she was shown
 * them. A service option is no trade's work, so it is no line here; its minutes are the job's. Empty when the
 * version is not this job's.
 */
export async function soldLines(scope: BusinessScope, jobId: string, sold: SoldWork): Promise<NeededLine[]> {
  if (!isUuid(sold.versionId) || !sold.lineKeys.length) return [];
  const rows = await scope.tx
    .select({
      id: quoteLines.id,
      lineKey: quoteLines.lineKey,
      category: quoteLines.category,
      subcategories: quoteLines.subcategories,
      status: quoteLines.status,
      minutes: quoteLines.minutes,
      allowanceMinutes: quoteLines.allowanceMinutes,
      requiresMaterialCollection: quoteLines.requiresMaterialCollection,
    })
    .from(quoteLines)
    .innerJoin(
      quoteVersions,
      and(
        eq(quoteVersions.businessId, quoteLines.businessId),
        eq(quoteVersions.id, quoteLines.quoteVersionId),
      ),
    )
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteLines.businessId, scope.businessId),
        eq(quoteLines.quoteVersionId, sold.versionId),
        eq(quotes.jobId, jobId),
        inArray(quoteLines.lineKey, [...sold.lineKeys]),
        ne(quoteLines.priceBasis, 'service_option'),
      ),
    );
  const order = (key: string) => sold.lineKeys.indexOf(key);
  return rows
    .sort((a, b) => order(a.lineKey) - order(b.lineKey))
    .map((line) => ({
      id: line.id,
      skill: skillOf(line),
      subcategories: subcategoriesNeeded(line),
      status: line.status,
      minutes: line.minutes,
      allowanceMinutes: line.allowanceMinutes,
      requiresMaterialCollection: line.requiresMaterialCollection,
    }));
}
