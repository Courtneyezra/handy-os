/**
 * The small changes a landlord can make in the chat. `draftLandlordChange` checks one and writes the
 * line said back to them; `makeLandlordYes` makes it when their next message is a plain yes. Both go
 * through the writers their own page uses, so a chat can do nothing the page would refuse, and no
 * money moves here.
 */
import {
  AddItemRequest,
  AddPaperRequest,
  HOME_PAPER_TYPES,
  HOME_PLACE_WORDS,
  HOME_ISSUE_TITLE_MAX,
  partyActor,
  SetPlaceRequest,
  type HomePaperKind,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { provesLandlord, type CaseFile, type ChatPaperSource, type LandlordChange } from '@handy-os/desk';
import {
  addressLine,
  knownLandlordOf,
  LandlordNotFoundError,
  LandlordRefusedError,
} from '@handy-os/identity';
import type { ObjectStore } from '@handy-os/money';
import { HomeVisitNotFoundError, HomeVisitRefused, homeVisitDays } from '@handy-os/scheduling';
import { and, eq, gt, inArray, lt, ne, notInArray } from 'drizzle-orm';
import { addHomeItem, setHomePlace } from './home-file';
import { addNextVisitWish, checkNextVisitWish, HomeIssueRefused } from './home-issues';
import { addPaper, requireHome, requirePlanHome, storePaperBytes } from './home-papers';
import { bookOwnHomeVisit, ownBookableVisit } from './visit-booking';

const { homePlaces, homeVisits, properties, turns } = schema;

/** How long an unanswered question waits for its yes. */
const ASK_STANDS_MS = 2 * 86_400_000;

/** A change that cannot be made, in words the reply may give them. */
export class LandlordChangeRefused extends Error {}

export interface ChatFiles {
  store: ObjectStore;
  /** The bytes of a file they sent, or null when it cannot be read. */
  read(
    scope: BusinessScope,
    source: ChatPaperSource,
  ): Promise<{ bytes: Uint8Array; contentType: string } | null>;
}

const PAPER_NAMES: Record<HomePaperKind, string> = {
  gas_safety: 'gas safety record',
  electrical: 'electrical report',
  energy: 'energy certificate',
  licence: 'licence',
};

const longDay = (day: string, year = false) =>
  new Intl.DateTimeFormat('en-GB', {
    weekday: year ? undefined : 'long',
    day: 'numeric',
    month: 'long',
    year: year ? 'numeric' : undefined,
    timeZone: 'UTC',
  }).format(new Date(`${day}T12:00:00Z`));

const HALVES = { am: 'in the morning', pm: 'in the afternoon' } as const;

const REFUSALS: Record<string, string> = {
  not_open: 'that visit cannot be booked at the moment',
  day_taken: 'that half day is no longer free',
  no_visit: 'there is no visit planned for that home',
  hour_full: "the next visit's hour is already full",
  not_on_plan: 'that home is not on their plan',
  paper_not_uploaded: 'the file could not be read as a photo or PDF',
};

/** The writers' own refusals, as words. Anything else is a fault and is thrown on. */
function refusalOf(error: unknown): string | null {
  if (error instanceof LandlordChangeRefused) return error.message;
  if (error instanceof LandlordNotFoundError || error instanceof HomeVisitNotFoundError)
    return 'that is not one of their homes';
  if (
    error instanceof LandlordRefusedError ||
    error instanceof HomeVisitRefused ||
    error instanceof HomeIssueRefused
  )
    return REFUSALS[error.refusal] ?? 'it could not be saved';
  return null;
}

async function streetOf(scope: BusinessScope, propertyId: string): Promise<string> {
  const [home] = await scope.tx
    .select({ address: properties.address, postcode: properties.postcode })
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, propertyId)));
  return addressLine(home!.address, home!.postcode).split(',')[0]!.trim();
}

async function openVisitAt(scope: BusinessScope, landlordId: string, propertyId: string) {
  await requireHome(scope, landlordId, propertyId);
  const [visit] = await scope.tx
    .select({ id: homeVisits.id })
    .from(homeVisits)
    .where(
      and(
        eq(homeVisits.businessId, scope.businessId),
        eq(homeVisits.landlordId, landlordId),
        eq(homeVisits.propertyId, propertyId),
        ne(homeVisits.status, 'done'),
      ),
    );
  if (!visit) throw new LandlordChangeRefused(REFUSALS.no_visit);
  return ownBookableVisit(scope, landlordId, visit.id);
}

/** The free half days for the home's open visit, from the diary their page reads. */
export async function landlordVisitDays(
  scope: BusinessScope,
  input: { landlordId: string; propertyId: string },
  now: Date,
): Promise<{ days: { day: string; slot: 'am' | 'pm'; say: string }[] } | { refused: string }> {
  try {
    const visit = await openVisitAt(scope, input.landlordId, input.propertyId);
    const days = await homeVisitDays(scope, visit, now);
    return {
      days: days.flatMap(({ day, slot }) =>
        slot === 'am' || slot === 'pm' ? [{ day, slot, say: `${longDay(day)}, ${HALVES[slot]}` }] : [],
      ),
    };
  } catch (error) {
    const refused = refusalOf(error);
    if (refused === null) throw error;
    return { refused };
  }
}

/** Check a change could be made now, and write the one line that says it back. */
export async function draftLandlordChange(
  scope: BusinessScope,
  input: { landlordId: string; change: LandlordChange },
  now: Date,
): Promise<{ line: string } | { refused: string }> {
  const { landlordId, change } = input;
  const { propertyId } = change;
  try {
    switch (change.kind) {
      case 'visit_day': {
        const visit = await openVisitAt(scope, landlordId, propertyId);
        if (visit.day === change.day && visit.slot === change.slot)
          throw new LandlordChangeRefused('the visit is already booked for then');
        const free = await homeVisitDays(scope, visit, now);
        if (!free.some((d) => d.day === change.day && d.slot === change.slot))
          throw new LandlordChangeRefused(REFUSALS.day_taken);
        const verb = visit.status === 'booked' ? 'move' : 'book';
        const to = visit.status === 'booked' ? 'to' : 'for';
        return {
          line: `Shall we ${verb} the visit at ${await streetOf(scope, propertyId)} ${to} ${longDay(change.day)}, ${HALVES[change.slot]}?`,
        };
      }
      case 'next_visit': {
        const title = change.title.trim();
        if (!title || title.length > HOME_ISSUE_TITLE_MAX)
          throw new LandlordChangeRefused('say the thing to check in a few words');
        await checkNextVisitWish(scope, { landlordId, propertyId, title });
        return {
          line: `Shall we add "${title}" to the next visit at ${await streetOf(scope, propertyId)}?`,
        };
      }
      case 'home_place': {
        await requireHome(scope, landlordId, propertyId);
        const said = SetPlaceRequest.safeParse({ kind: change.place, where: change.where });
        if (!said.success) throw new LandlordChangeRefused('say where it is in fewer words');
        const what = HOME_PLACE_WORDS[change.place].replace(/\s*\(.*\)$/, '').toLowerCase();
        return {
          line: `Shall we note for ${await streetOf(scope, propertyId)} where to find the ${what}: "${said.data.where}"?`,
        };
      }
      case 'home_item': {
        await requireHome(scope, landlordId, propertyId);
        const said = AddItemRequest.safeParse({
          item: change.item,
          make: change.make,
          model: change.model,
          year: change.year,
        });
        if (!said.success) throw new LandlordChangeRefused('those details are not ones the file can hold');
        const { item, make, model, year } = said.data;
        const detail = [[make, model].filter(Boolean).join(' '), year ? String(year) : '']
          .filter(Boolean)
          .join(', ');
        return {
          line: `Shall we add this to the list for ${await streetOf(scope, propertyId)}: ${item}${detail ? `, ${detail}` : ''}?`,
        };
      }
      case 'paper': {
        await requirePlanHome(scope, landlordId, propertyId);
        const said = AddPaperRequest.safeParse({ ...change.paper, documentId: propertyId });
        if (!said.success)
          throw new LandlordChangeRefused(said.error.issues[0]?.message ?? 'the paper is not complete');
        const reference = change.paper.reference ? `, number ${change.paper.reference}` : '';
        return {
          line: `Shall we file the ${PAPER_NAMES[change.paper.kind]} for ${await streetOf(scope, propertyId)}, running out on ${longDay(change.paper.dueOn, true)}${reference}?`,
        };
      }
    }
  } catch (error) {
    const refused = refusalOf(error);
    if (refused === null) throw error;
    return { refused };
  }
}

async function apply(
  scope: BusinessScope,
  input: { landlordId: string; partyId: string; change: LandlordChange; now: Date },
  files: ChatFiles | undefined,
): Promise<string> {
  const { landlordId, change, now } = input;
  const { propertyId } = change;
  const by = partyActor(input.partyId);
  const street = await streetOf(scope, propertyId);
  switch (change.kind) {
    case 'visit_day': {
      const visit = await openVisitAt(scope, landlordId, propertyId);
      await bookOwnHomeVisit(
        scope,
        { landlordId, visitId: visit.id, day: change.day, slot: change.slot, by },
        now,
      );
      return `The visit at ${street} is booked for ${longDay(change.day)}, ${HALVES[change.slot]}.`;
    }
    case 'next_visit':
      await addNextVisitWish(scope, { landlordId, propertyId, title: change.title, by });
      return `"${change.title.trim()}" is on the next visit at ${street}.`;
    case 'home_place': {
      const [held] = await scope.tx
        .select({ note: homePlaces.note, redactedAt: homePlaces.redactedAt })
        .from(homePlaces)
        .where(
          and(
            eq(homePlaces.businessId, scope.businessId),
            eq(homePlaces.propertyId, propertyId),
            eq(homePlaces.kind, change.place),
          ),
        );
      // Their words say where, so a note already kept beside it stays.
      const request = SetPlaceRequest.parse({
        kind: change.place,
        where: change.where,
        note: held && !held.redactedAt ? held.note : '',
      });
      await setHomePlace(scope, { ...request, landlordId, propertyId, by }, now);
      return `That is noted for ${street}.`;
    }
    case 'home_item': {
      const request = AddItemRequest.parse({
        item: change.item,
        make: change.make,
        model: change.model,
        year: change.year,
      });
      await addHomeItem(scope, { ...request, landlordId, propertyId, by }, now);
      return `That is added to the list for ${street}.`;
    }
    case 'paper': {
      const file = await files?.read(scope, change.source);
      if (!files || !file || !(HOME_PAPER_TYPES as readonly string[]).includes(file.contentType))
        throw new LandlordChangeRefused(REFUSALS.paper_not_uploaded);
      const documentId = await storePaperBytes(
        scope,
        { landlordId, propertyId, by, bytes: file.bytes, contentType: file.contentType },
        files.store,
      );
      await addPaper(
        scope,
        { ...change.paper, documentId, landlordId, propertyId, by, planOnly: true },
        files.store,
        now,
      );
      return `The ${PAPER_NAMES[change.paper.kind]} for ${street} is filed, and its reminders are set.`;
    }
  }
}

/** A message that says yes and nothing else: "yes but make it Wednesday" is not one. */
const YES =
  "yes|yeah|yea|yep|yup|yh|aye|ok(?:ay)?|sure|please do|please|do it|do that|go ahead|go on|go for it|book it|file it|add it|save it|move it|that['’]?s (?:right|fine|great|perfect|lovely)|that works|sounds good|correct|perfect|lovely|great|brilliant|👍";
const AFTER_YES = `${YES}|thanks|thank you|cheers|mate`;
const PLAIN_YES = new RegExp(`^(?:${YES})(?:[\\s,.!]+(?:${AFTER_YES}))*[\\s.!]*$`, 'iu');

export const isPlainYes = (body: string): boolean => PLAIN_YES.test(body.trim());

/**
 * Whether these messages are the yes to the question waiting on this conversation: a plain yes, sent
 * after the question and before anything else they said.
 */
export async function answersLandlordAsk(
  scope: BusinessScope,
  input: { ask: NonNullable<CaseFile['landlordAsk']>; turnIds: readonly string[]; now: Date },
): Promise<boolean> {
  const { ask, turnIds, now } = input;
  if (turnIds.includes(ask.turnId)) return false;
  if (now.getTime() - Date.parse(ask.at) > ASK_STANDS_MS) return false;
  const [last] = await scope.tx
    .select({ conversationId: turns.conversationId })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnIds.at(-1)!)));
  if (!last) return false;
  const theirs = await scope.tx
    .select({ body: turns.body, at: turns.occurredAt })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.conversationId, last.conversationId),
        eq(turns.direction, 'inbound'),
        inArray(turns.id, [...turnIds]),
        gt(turns.occurredAt, new Date(ask.at)),
      ),
    )
    .orderBy(turns.occurredAt);
  if (theirs.length !== turnIds.length) return false;
  const [between] = await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.conversationId, last.conversationId),
        eq(turns.direction, 'inbound'),
        gt(turns.occurredAt, new Date(ask.at)),
        lt(turns.occurredAt, theirs[0]!.at),
        notInArray(turns.id, [...turnIds]),
      ),
    )
    .limit(1);
  return !between && isPlainYes(theirs.map((turn) => turn.body).join('\n'));
}

/**
 * Make the change a landlord's yes asks for, in the caller's transaction, so saving the conversation
 * and making the change are one act and a retried pass cannot make it twice. The question is spent
 * by their next message whatever it says. Changes the file in place; true when it did.
 */
export async function makeLandlordYes(
  scope: BusinessScope,
  held: { file: CaseFile; partyId: string },
  input: { turnIds: readonly string[]; now: Date; files?: ChatFiles },
): Promise<boolean> {
  const { file, partyId } = held;
  const { turnIds, now } = input;
  const ask = file.landlordAsk;
  if (!ask || turnIds.includes(ask.turnId)) {
    const stale = file.landlordDone && !turnIds.includes(file.landlordDone.turnId);
    if (stale) delete file.landlordDone;
    return !!stale;
  }
  delete file.landlordAsk;
  delete file.landlordDone;
  const landlord = await knownLandlordOf(scope, partyId);
  const turnId = turnIds.at(-1)!;
  if (!landlord || !file.landlordAccount || !(await provesLandlord(scope, turnId))) return true;
  if (!(await answersLandlordAsk(scope, { ask, turnIds, now }))) return true;
  let text: string;
  try {
    text = await apply(
      scope,
      { landlordId: landlord.landlordId, partyId, change: ask.change, now },
      input.files,
    );
  } catch (error) {
    const refused = refusalOf(error);
    if (refused === null) throw error;
    text = `It was not saved: ${refused}.`;
  }
  file.landlordDone = { turnId, text };
  return true;
}
