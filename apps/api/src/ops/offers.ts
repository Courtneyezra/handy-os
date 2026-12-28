/**
 * The desk's Offers page: the calendar's read and the three changes the founder or Ben may make to
 * `marketing.offers`: add an offer, change one, end one now. Every write goes through
 * @handy-os/quoting's `setOffers` and `endOfferNow`, the setting's one writer, so each change is a
 * settings version with its event. Days are UK calendar days: an offer opens at the start of its
 * first day and closes at the last millisecond of its closing day.
 *
 * An offer that has started is a promise to customers, so only its words and its snow change; its
 * dates and gift are fixed, and a way out is End now. A finished offer is history and does not change.
 */
import {
  liveOffer,
  FOUNDER_SAVED_REASON,
  OFFER_WORD_FIELDS,
  offerLastMoment,
  type OfferWordField,
  OfferDraftFields,
  offerPounds,
  OffersSetting,
  partyActor,
  type DeskOffersView,
  type Offer,
  type OfferRefusal,
  type OfferRowView,
  type OfferSaveRequest,
} from '@handy-os/contracts';
import type { BusinessScope } from '@handy-os/db';
import { can } from '@handy-os/identity';
import { readWaitingGrowthDrafts } from '@handy-os/orchestration';
import {
  endOfferNow,
  lockOffers,
  OffersSettingError,
  readOfferFilledWords,
  readOffers,
  setOfferFilledWords,
  setOffers,
} from '@handy-os/quoting';
import { addDays, isDay, ukDay, ukInstant } from '@handy-os/scheduling';
import { opsRead, opsWrite, OpsRefusal, type OpsContext } from './serve';

const STATUS: Record<OfferRefusal, 404 | 409 | 422> = {
  not_found: 404,
  overlap: 409,
  ends_before_start: 422,
  past_start: 422,
  terms_fixed: 409,
  finished: 409,
  too_many: 409,
  invalid: 422,
};

const refuse = (code: OfferRefusal): never => {
  throw new OpsRefusal(STATUS[code], code);
};

const startOf = (startDay: string): Date => ukInstant(startDay, '00:00');
/** The last millisecond of the closing day, UK time. */
const endOf = (endDay: string): Date => new Date(ukInstant(addDays(endDay, 1), '00:00').getTime() - 1);

function rowOf(offer: Offer, now: Date): OfferRowView {
  const last = new Date(offerLastMoment(offer));
  const started = now.getTime() >= Date.parse(offer.start);
  const ended = now.getTime() >= last.getTime();
  const endedEarly = offer.endedAt !== undefined && Date.parse(offer.endedAt) < Date.parse(offer.end);
  return {
    key: offer.key,
    name: offer.name,
    pageWords: offer.pageWords,
    whatsappWords: offer.whatsappWords,
    snow: offer.snow,
    gift: offer.gift,
    startDay: ukDay(new Date(offer.start)),
    endDay: ukDay(new Date(offer.end)),
    lastDay: ukDay(last),
    status: ended ? (endedEarly ? 'ended_early' : 'finished') : started ? 'live' : 'upcoming',
    endedAt: offer.endedAt ?? null,
    termsFixed: started,
  };
}

async function viewOf(scope: BusinessScope, now: Date): Promise<DeskOffersView> {
  const { offers } = await readOffers(scope);
  const waiting = (await readWaitingGrowthDrafts(scope, now)).filter((draft) => draft.kind === 'offer');
  return {
    today: ukDay(now),
    offers: [...offers].sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).map((o) => rowOf(o, now)),
    drafts: waiting.map((draft) => ({
      id: draft.id,
      ...OfferDraftFields.parse({ ...draft.fields, snow: draft.snow }),
      gift: draft.gift!,
    })),
  };
}

/** A key from the name and the first day: `christmas-offer-2026-12-01`, kept inside the key pattern. */
function keyFor(name: string, startDay: string, taken: ReadonlySet<string>): string {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 30)
      .replace(/-+$/, '') || 'offer';
  const base = `${/^[a-z]/.test(slug) ? slug : `offer-${slug}`}-${startDay}`;
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}-${n}`;
  return key;
}

/** What the record's own rules refused, in the page's words. */
function refusalOf(offers: Offer[]): OfferRefusal | null {
  const parsed = OffersSetting.safeParse({ offers });
  if (parsed.success) return null;
  const issue = parsed.error.issues[0]!;
  if (issue.path.at(-1) === 'end') return 'ends_before_start';
  // The size error is on the same path as an overlap, so it is told apart by its code first.
  if (issue.code === 'too_big' && issue.path.length === 1) return 'too_many';
  if (issue.path.length === 1 && issue.path[0] === 'offers') return 'overlap';
  return 'invalid';
}

export interface SaveOfferOptions {
  /** The saver held `growth.approve` now: the version's reason says so, as roles change later. */
  founder: boolean;
  /** For a new offer from a draft: the words the code filled {minimum} into. */
  minimumIn?: readonly OfferWordField[];
}

/**
 * The Offers page's one save: add an offer (`request.key` null) or change one. A draft the founder
 * approves goes through here too, so every refusal on this page holds for it. Returns the offer's key.
 */
export async function saveOffer(
  scope: BusinessScope,
  by: ReturnType<typeof partyActor>,
  now: Date,
  request: OfferSaveRequest,
  opts: SaveOfferOptions,
): Promise<string> {
  if (!isDay(request.startDay) || !isDay(request.endDay)) return refuse('invalid');
  await lockOffers(scope);
  const { offers } = await readOffers(scope);
  const existing = request.key === null ? null : (offers.find((o) => o.key === request.key) ?? null);
  if (request.key !== null && !existing) return refuse('not_found');
  if (existing && now.getTime() >= offerLastMoment(existing)) return refuse('finished');

  const fixed = existing !== null && now.getTime() >= Date.parse(existing.start);
  const start = fixed ? new Date(existing.start) : startOf(request.startDay);
  const end = fixed ? new Date(existing.end) : endOf(request.endDay);
  if (fixed) {
    const same =
      ukDay(start) === request.startDay &&
      ukDay(end) === request.endDay &&
      JSON.stringify(Object.entries(existing.gift).sort()) ===
        JSON.stringify(Object.entries(request.gift).sort());
    if (!same) return refuse('terms_fixed');
  } else if (request.startDay < ukDay(now)) return refuse('past_start');

  // Only the words an approved draft wrote with {minimum} follow the gift's minimum, and only while they
  // are still exactly what the code filled: a person's rewrite, or an edit by a release that keeps no
  // such record, takes them off. Other pound amounts in manual words are never touched.
  const words = { name: request.name, pageWords: request.pageWords, whatsappWords: request.whatsappWords };
  const filled = await readOfferFilledWords(scope);
  const recorded = existing ? filled[existing.key] : undefined;
  const bound = existing
    ? OFFER_WORD_FIELDS.filter(
        (field) =>
          recorded?.[field] !== undefined &&
          recorded[field] === existing[field] &&
          words[field] === existing[field],
      )
    : (opts.minimumIn ?? []);
  // The amount in the words is the one the code wrote, which a release that changes the gift without
  // the words may have left behind: rebind from the recorded minimum, not from the offer's.
  const written = recorded?.minQuotePence ?? request.gift.minQuotePence;
  if (existing && request.gift.minQuotePence !== written)
    for (const field of bound)
      words[field] = words[field].replaceAll(
        new RegExp(`${offerPounds(written).replace('.', '\\.')}(?!\\d|\\.\\d)`, 'g'),
        offerPounds(request.gift.minQuotePence),
      );
  const offer: Offer = {
    key: existing?.key ?? keyFor(request.name, request.startDay, new Set(offers.map((o) => o.key))),
    ...words,
    start: start.toISOString(),
    end: end.toISOString(),
    ...(existing?.endedAt ? { endedAt: existing.endedAt } : {}),
    snow: request.snow,
    gift: request.gift,
  };
  const next = existing ? offers.map((o) => (o.key === offer.key ? offer : o)) : [...offers, offer];
  const refused = refusalOf(next);
  if (refused) return refuse(refused);
  try {
    await setOffers(
      scope,
      { offers: next },
      by,
      `${offer.name} ${existing ? 'changed' : 'added'}${opts.founder ? FOUNDER_SAVED_REASON : ''}`,
      now,
    );
  } catch (error) {
    if (error instanceof OffersSettingError) return refuse('invalid');
    throw error;
  }
  const record = {
    minQuotePence: request.gift.minQuotePence,
    ...Object.fromEntries(bound.map((field) => [field, words[field]])),
  };
  const stable = (value: object) => JSON.stringify(Object.entries(value).sort());
  if (stable(bound.length ? record : {}) !== stable(filled[offer.key] ?? {})) {
    const others = Object.fromEntries(Object.entries(filled).filter(([key]) => key !== offer.key));
    await setOfferFilledWords(scope, bound.length ? { ...others, [offer.key]: record } : others, by, now);
  }
  return offer.key;
}

export function mountOffers(ctx: OpsContext): void {
  opsRead(ctx, 'deskOffers', ({ scope, now }) => viewOf(scope, now));

  opsWrite(ctx, 'deskOfferSave', async ({ scope, principal, now, body }) => {
    await saveOffer(scope, partyActor(principal.partyId), now, body as OfferSaveRequest, {
      founder: can(principal, 'growth.approve'),
    });
    return viewOf(scope, now);
  });

  opsWrite(ctx, 'deskOfferEnd', async ({ scope, principal, now, params }) => {
    const key = params.key ?? '';
    await lockOffers(scope);
    const { offers } = await readOffers(scope);
    const offer = offers.find((o) => o.key === key);
    if (!offer) return refuse('not_found');
    // Only a live offer is ended: one still to come is changed or kept, a finished one is already over.
    if (!liveOffer({ offers: [offer] }, now)) return refuse('finished');
    await endOfferNow(scope, key, partyActor(principal.partyId), now);
    return viewOf(scope, now);
  });
}
