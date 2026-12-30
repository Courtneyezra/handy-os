/**
 * The one placer (HAO-1822, part 3): who may take a job, where each could put it, and in what order,
 * for every caller that chooses a handyman or a day. Four layers, each read once here:
 *
 *   1. who may      vetted, insured, with his skills and the job in his radius (`eligibleHandymen`)
 *   2. what is open the resolver, through the booking check (`accept`: open days, the same-day
 *                   cut-offs, business-only evenings of three hours, a long job's visits within its
 *                   length plus four days) and the day timeline (`insertOrdered`: the drive from the
 *                   stop before, a merchant stop, told arrival windows, no paid or told visit moved)
 *   3. rank         the day packer's order (`packerOrder`), then the strategy's own keys
 *   4. commit       never here: callers write through today's writers (diary, price card, gate)
 *
 * Off by default: while `allocation.strategy` reads `as_built`, `placesFor` answers null and each
 * caller keeps the order it had. The price never changes with a place: nothing here reads or writes one.
 */
import { type BusinessScope } from '@handy-os/db';
import { eligibleForJob } from '@handy-os/scheduling';
import { greetingFirstName } from '@handy-os/contracts';
import type { PackerPlace } from '@handy-os/domain';
import { packedOrder, packerSettings, type PackedContext } from './allocation';
import { packerFits, type BestFit, type PlaceWindow } from './day';

export interface PicksHandyman {
  partyId: string;
  firstName: string;
  rating: number | null;
  /** How far the job is from his base; null for a job with no place yet. */
  miles: number | null;
}

/**
 * The handymen who may claim this job: vetted on `now`'s day, covering every skill and
 * accreditation it needs, and with it inside their radius (`eligibleForJob` in @handy-os/scheduling,
 * which the price writer asks too).
 */
export async function eligibleHandymen(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<PicksHandyman[]> {
  return (await eligibleForJob(scope, jobId, now)).map((handyman) => ({
    partyId: handyman.partyId,
    firstName: greetingFirstName(handyman.name) ?? 'Handyman',
    rating: handyman.rating,
    miles: handyman.miles,
  }));
}

/** The most handymen one quote routes, nearest first, each once (HAO-876: `suggestSlots` once per handyman). */
export const MAX_ROUTED_HANDYMEN = 10;

export interface PlacesForInput {
  now: Date;
  /** The handymen to weigh; every eligible one when absent, already cut by the caller's own rules. */
  handymen?: readonly PicksHandyman[];
  /** Weigh only him: a claim by one handyman. */
  only?: string;
  /** Route at most this many, the nearest first. */
  limit?: number;
  /** The handyman who holds the place, or the one it was priced for, who comes first. */
  holder?: string | null;
  /** The days and the part of the day to weigh; the booking check applies unless `accept` says otherwise. */
  window?: PlaceWindow;
  /** The caller's own read of the settings, so one decision sees one snapshot; null is a read that found it off. */
  packer?: Awaited<ReturnType<typeof packerSettings>>;
  /** Home history, fairness and bars, read once for many calls over the same handymen. */
  context?: PackedContext;
  /** Skip each date's best handyman when the caller orders the dates itself. */
  skipDates?: boolean;
}

export interface PlacedDate {
  day: string;
  /** The best of the handymen who can take that day, by the packer's whole order. */
  partyId: string;
  place: PackerPlace;
}

export interface PlacesFor {
  strategy: NonNullable<Awaited<ReturnType<typeof packerSettings>>>['strategy'];
  /** The handymen in the order the packer gives out the job, best first. */
  handymen: PicksHandyman[];
  fits: Map<string, BestFit>;
  /** Each day any of them can take, with the handyman the packer would book it to. */
  dates: PlacedDate[];
}

/** Null while the packer is off: every caller then keeps the order it had. */
export async function placesFor(
  scope: BusinessScope,
  jobId: string,
  input: PlacesForInput,
): Promise<PlacesFor | null> {
  const packer = input.packer === undefined ? await packerSettings(scope) : input.packer;
  if (!packer) return null;
  const eligible = input.handymen ?? (await eligibleHandymen(scope, jobId, input.now));
  const nearest = [...eligible]
    .filter((h) => input.only === undefined || h.partyId === input.only)
    .sort(
      (a, b) =>
        (a.miles ?? Number.POSITIVE_INFINITY) - (b.miles ?? Number.POSITIVE_INFINITY) ||
        a.partyId.localeCompare(b.partyId),
    )
    .slice(0, input.limit ?? Number.POSITIVE_INFINITY);
  const fits = await packerFits(
    scope,
    jobId,
    nearest.map((h) => h.partyId),
    input.now,
    { persist: false, ...input.window, strategy: packer.strategy },
  );
  const context: PackedContext = input.context ?? {};
  const ordered =
    (await packedOrder(scope, jobId, nearest, fits, input.holder ?? null, input.now, packer, context)) ??
    nearest;
  const days = input.skipDates
    ? []
    : [...new Set([...fits.values()].flatMap((fit) => fit.places.map((p) => p.day)))].sort();
  const dates: PlacedDate[] = [];
  for (const day of days) {
    const here = new Map<string, BestFit>();
    for (const handyman of nearest) {
      const fit = fits.get(handyman.partyId);
      const place = fit?.places.find((p) => p.day === day);
      if (fit && place)
        here.set(handyman.partyId, {
          ...fit,
          aimGapPence: place.aimGapPence,
          addedDriveMinutes: place.addedDriveMinutes,
          bandRank: place.bandRank,
          firstDay: place.day,
          places: [place],
        });
    }
    const able = nearest.filter((h) => here.has(h.partyId));
    if (!able.length) continue;
    const [first] =
      (await packedOrder(scope, jobId, able, here, input.holder ?? null, input.now, packer, context)) ?? able;
    if (first) dates.push({ day, partyId: first.partyId, place: here.get(first.partyId)!.places[0]! });
  }
  return { strategy: packer.strategy, handymen: ordered, fits, dates };
}

/**
 * Whether the placer's exact fit accepts this handyman for this place, read at the moment a writer is
 * about to hold, hand on or price it. True while the packer is off, so nothing changes as built. A
 * place this answers false for is never written by the capacity check alone.
 */
export async function placeAccepts(
  scope: BusinessScope,
  jobId: string,
  partyId: string,
  window: PlaceWindow,
  now: Date,
  packer?: PlacesForInput['packer'],
): Promise<boolean> {
  const placed = await placesFor(scope, jobId, {
    now,
    packer,
    handymen: [{ partyId, firstName: '', rating: null, miles: null }],
    skipDates: true,
    window,
  });
  return !placed || placed.fits.get(partyId)?.bandRank != null;
}
