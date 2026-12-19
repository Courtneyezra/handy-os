/**
 * Work a landlord asks for at a home they let is that home's repair: the job is theirs to pay for, at
 * that home, and they are asked for no postcode and not whose place it is. Work anywhere else, at a
 * home they live in above all, stays an ordinary customer's enquiry. A home is taken only on words
 * that pick it out, or where it is the one home on their record and nothing they wrote points away
 * from it: a job at the wrong door puts a stranger's work on a tenant's home.
 */
import type { Actor } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { addressLine, homesOf, knownLandlordOf, letHomesOf, liveTenanciesOf } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';
import { customerVisibleFacts, recordFact, type CaseFile } from './case-file';
import { provesLandlord, NOT_LANDLORDS } from './landlord-home';
import { fullPostcodeIn } from './lexicon';
import { recordRepairAtIntake } from './repair-record';
import { leaveHome, placeAtHome } from './tenant-home';

/** The `field` of the location fact a landlord's let home gives a conversation. */
export const LET_HOME_FIELD = 'landlord.home';

const UNQUOTED_STAGES: ReadonlySet<string> = new Set(['enquiry', 'scoping', 'chat_scoping']);

const SHORT_FORMS: Readonly<Record<string, string>> = {
  rd: 'road',
  st: 'street',
  ave: 'avenue',
  av: 'avenue',
  cl: 'close',
  dr: 'drive',
  ln: 'lane',
  ct: 'court',
  cres: 'crescent',
  gdns: 'gardens',
};
const STREET_TYPES: ReadonlySet<string> = new Set([
  'road',
  'street',
  'avenue',
  'close',
  'drive',
  'lane',
  'court',
  'crescent',
  'gardens',
  'way',
  'place',
  'terrace',
  'grove',
  'walk',
  'rise',
]);
const NUMBER = /^\d+[a-z]?$/;
/** A street word after one of these is a thing at the home ("weeds on the drive"), not a street's name. */
const DETERMINERS: ReadonlySet<string> = new Set(['a', 'an', 'the', 'my', 'our', 'their', 'this', 'that']);
/** Their own roof, or somebody else's: never the home they let. */
const ELSEWHERE =
  /\b(?:(?:my|our) (?:own\b|house\b|home\b)|where (?:i|we) live|(?:i|we) live\b|at mine\b|(?:my|our) (?:mum|mom|dad|parents|sister|brother|son|daughter|friend|neighbour)s?\b)/;

/** The words said, with the places a comma, full stop or similar ends a clause ('breaks' holds the index of each word it follows). */
type Words = string[] & { breaks?: Set<number> };

/** Every kind of line or paragraph break a pasted text can hold, not only a newline. */
const LINE_BREAK = /[\r\n\v\f\u0085\u2028\u2029]/;

const wordsOf = (text: string): Words => {
  const words: Words = [];
  const breaks = new Set<number>();
  for (const [, word, gap] of text
    .toLowerCase()
    .replace(/['’]/g, '')
    .matchAll(/([a-z0-9]+)([^a-z0-9]*)/g)) {
    // The dot of "St." or "Rd." belongs to the address, not to a clause end; a line break after it still is one.
    const lineBreak = LINE_BREAK.test(gap!);
    const dotOfAbbreviation = !lineBreak && /^\.\s*$/.test(gap!) && word! in SHORT_FORMS;
    if (!dotOfAbbreviation && (lineBreak || /[,;.:!?()]/.test(gap!))) breaks.add(words.length);
    words.push(SHORT_FORMS[word!] ?? word!);
  }
  words.breaks = breaks;
  return words;
};

export interface LetHome {
  propertyId: string;
  address: unknown;
  postcode: string | null;
}

function partsOf(home: LetHome): { street: string[]; numbers: string[] } {
  const address = (home.address ?? {}) as Record<string, unknown>;
  const lines = [address.line1, address.line2]
    .filter((line): line is string => typeof line === 'string')
    .flatMap((line) => line.split(','));
  const numbers = lines.flatMap((line) => wordsOf(line).filter((word) => NUMBER.test(word)));
  const street =
    lines
      .map((line) => {
        const words = wordsOf(line);
        if (['flat', 'apartment', 'unit', 'room'].includes(words[0] ?? '')) words.splice(0, 2);
        while (NUMBER.test(words[0] ?? '')) words.shift();
        return words;
      })
      .find((words) => words.length > 0) ?? [];
  return { street, numbers };
}

/** A street's words without a leading "the", which a written address may leave out or add. */
const withoutDeterminer = (street: readonly string[]): string[] =>
  DETERMINERS.has(street[0]!) && street.length > 1 ? street.slice(1) : [...street];

/** Whether the words name this home's street, at its door or with no door said. */
function namesStreet(said: readonly string[], home: LetHome): boolean {
  const { street: saved, numbers } = partsOf(home);
  if (!saved.length) return false;
  const street = withoutDeterminer(saved);
  // "The Green" is also a green fence: a name with no street word in it counts only with its number.
  const plain = STREET_TYPES.has(street.at(-1)!);
  const written = addressStreetsIn(said);
  return said.some((_, at) => {
    if (street.some((word, i) => said[at + i] !== word)) return false;
    // A saved street is the whole address written or none of it: "Park Road" is not the end of "North Park
    // Road" and "Avenue" is not the start of "Avenue Road".
    const end = at + street.length;
    if (
      written.some((name) =>
        said.some(
          (_, from) =>
            from <= at &&
            from + name.length >= end &&
            (from !== at || from + name.length !== end) &&
            name.every((part, k) => said[from + k] === part),
        ),
      )
    )
      return false;
    // The door is the number before the name, whether or not "the" is written between them.
    const before = said[at - (DETERMINERS.has(said[at - 1] ?? '') ? 2 : 1)] ?? '';
    if (NUMBER.test(before)) return numbers.includes(before);
    return plain;
  });
}

const ADDRESS_CUES = new Set(['at', 'on', 'to', 'in', 'meant', 'correction', 'sorry', 'actually', 'address']);

const squashed = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * The let home the words are about, or null. `onlyHome` says the one let home is also the only home
 * on their record and they rent none, so words that name nowhere are about it.
 */
export function letHomeNamed(said: string, letHomes: readonly LetHome[], onlyHome: boolean): LetHome | null {
  const words = wordsOf(said);
  const named = letHomes.filter((home) => namesStreet(words, home) || namesByPostcode(said, words, home));
  if (named.length === 1) return named[0]!;
  if (named.length > 1) {
    const atDoor = named.filter((home) => {
      const { numbers } = partsOf(home);
      return numbers.length > 0 && numbers.every((number) => words.includes(number));
    });
    return atDoor.length === 1 ? atDoor[0]! : null;
  }
  if (!onlyHome || letHomes.length !== 1) return null;
  const otherStreet = words.some(
    (word, at) =>
      STREET_TYPES.has(word) &&
      !DETERMINERS.has(words[at - 1] ?? '') &&
      (NUMBER.test(words[at - 2] ?? '') || ['on', 'at'].includes(words[at - 2] ?? '')),
  );
  if (otherStreet || fullPostcodeIn(said) || ELSEWHERE.test(words.join(' '))) return null;
  return letHomes[0]!;
}

/**
 * What they have written from an identifier that proves who they are. A case can hold earlier words
 * from one that does not (a web form can type any address), and those never name a home.
 */
async function saidSoFar(scope: BusinessScope, file: CaseFile): Promise<string> {
  const proven: string[] = [];
  for (const turn of file.turns)
    if (turn.direction === 'inbound' && (await provesLandlord(scope, turn.id))) proven.push(turn.body);
  return proven.join('\n');
}

/**
 * The latest proven message that said where the work is: a postcode, a street, or a home of their
 * own. A newer such message stands over an older one, so a home named early is never confirmed after
 * a correction; a later message that names no place changes nothing.
 */
async function placeWordsSoFar(scope: BusinessScope, file: CaseFile): Promise<string> {
  let latest = '';
  for (const turn of file.turns) {
    if (turn.direction !== 'inbound' || !(await provesLandlord(scope, turn.id))) continue;
    const words = wordsOf(turn.body);
    if (
      fullPostcodeIn(turn.body) ||
      words.some((word) => STREET_TYPES.has(word)) ||
      ELSEWHERE.test(words.join(' '))
    )
      latest = turn.body;
  }
  return latest;
}

/** Words that may stand between a negation and the address it rejects ("not at the 12 Elm Road one"). */
const REJECTION_FILLER: ReadonlySet<string> = new Set([
  'at',
  'in',
  'on',
  'to',
  'of',
  'the',
  'a',
  'my',
  'our',
  'it',
  'its',
  'is',
  'thats',
  'that',
  'this',
  'one',
  'flat',
  'house',
  'place',
  'number',
  'than',
]);

/**
 * Whether the words rule this home out: a negation that goes straight on to the home's own address
 * ("not the Sample Close one", "rather than 12 Test Road"). A negation about something else ("the tap
 * is not working at Sample Close") says nothing against it.
 */
function rulesOut(said: string, home: LetHome): boolean {
  const words = wordsOf(said);
  const { street, numbers } = partsOf(home);
  const postcode = squashed(home.postcode ?? '');
  const startsAddress = (at: number): boolean => {
    const word = words[at] ?? '';
    if (street.length && street[0] === word) return true;
    if (NUMBER.test(word) && numbers.includes(word) && !!street.length && words[at + 1] === street[0])
      return true;
    return word.length >= 3 && !!postcode && postcode.startsWith(word);
  };
  return words.some((word, at) => {
    if (!['not', 'isnt', 'instead', 'than'].includes(word)) return false;
    let next = at + 1;
    while (REJECTION_FILLER.has(words[next] ?? '')) next++;
    return startsAddress(next);
  });
}

/**
 * Words that end one address and start another ("Test Road, not Sample Close"): a name never spans them.
 * "and" is not here, since it sits inside names ("Crown and Anchor Road"); a street type word before it
 * ends the name instead ("Test Road and Sample Close").
 */
const REJECTION_WORDS = new Set(['not', 'isnt', 'instead', 'than', 'but']);

/** Words that lead into an address without being part of its name ("sorry, it is Main Road"). */
const LEAD_IN = new Set([
  'it',
  'its',
  'is',
  'was',
  'be',
  'thats',
  'that',
  'here',
  'there',
  'i',
  'we',
  'they',
]);

/**
 * The streets the words give as an address, each as the whole name written, type word included: up to
 * four name words said right after a number or pointing word ("at 17 Old Main Road", "at 4 New Mill
 * Farm Road", "Correction: Main Road"). "The front drive" is a part of the job and is not one.
 */
function addressStreetsIn(words: readonly string[]): string[][] {
  const cued = (before: string | undefined) => !!before && (NUMBER.test(before) || ADDRESS_CUES.has(before));
  return words.flatMap((word, at) => {
    if (!STREET_TYPES.has(word) || at < 2) return [];
    for (const length of [1, 2, 3, 4]) {
      if (!cued(words[at - length - 1])) continue;
      const name = words.slice(at - length, at);
      // A clause boundary inside the span ends one place and starts another ("I am at work, and Sample Close ...").
      const breaks = (words as Words).breaks;
      if (breaks && [...breaks].some((i) => i >= at - length && i < at)) return [];
      while (name.length > 1 && LEAD_IN.has(name[0]!)) name.shift();
      // "17 The Old London Road" is a numbered street; "at the front drive" is a part of the job.
      if (name.length > 1 && DETERMINERS.has(name[0]!) && NUMBER.test(words[at - length - 1]!)) name.shift();
      // A street type before "and" ends one street and starts another ("Test Road and Sample Close").
      const joined = name.indexOf('and');
      if (joined > 0 && name.slice(0, joined).some((part) => STREET_TYPES.has(part))) return [];
      if (
        name.some(
          (part) =>
            DETERMINERS.has(part) || NUMBER.test(part) || ADDRESS_CUES.has(part) || REJECTION_WORDS.has(part),
        )
      )
        return [];
      return [[...name, word]];
    }
    return [];
  });
}

/**
 * Whether the words give a street that is none of their let homes' ("Sorry, it is at 17 Other Lane",
 * "Correction: Other Lane"): an address said and not theirs, not an absent one. A street one of their
 * homes shares is a mention, so it is ambiguous or ruled out, never elsewhere.
 */
function namesElsewhere(said: string, letHomes: readonly LetHome[]): boolean {
  const words = wordsOf(said);
  if (!addressStreetsIn(words).length) return false;
  return !letHomes.some((home) => namesStreet(words, home) || namesByPostcode(said, words, home));
}

/**
 * The postcode names a home unless the words give a different door number on its street or a
 * different street altogether.
 */
function namesByPostcode(said: string, words: readonly string[], home: LetHome): boolean {
  if (!home.postcode || !squashed(said).includes(squashed(home.postcode))) return false;
  const { street, numbers } = partsOf(home);
  if (!street.length) return true;
  // The whole written name is the street, so "South Park Road" is not "North Park Road".
  const homeName = withoutDeterminer(street);
  const otherStreet = addressStreetsIn(words).some(
    (written) => written.length !== homeName.length || written.some((part, i) => part !== homeName[i]),
  );
  if (otherStreet && !namesStreet(words, home)) return false;
  if (!numbers.length) return true;
  return !words.some(
    (word, at) =>
      NUMBER.test(word) &&
      [1, 2].some(
        (skip) =>
          (skip === 1 || DETERMINERS.has(words[at + 1] ?? '')) &&
          homeName.every((part, i) => words[at + skip + i] === part),
      ) &&
      !numbers.includes(word),
  );
}

/**
 * The let home the words name once the homes they rule out are set aside, or null. Set aside before
 * choosing, so "Test Road, not Sample Close" names Test Road even where both streets match, and a street
 * two homes share is still ambiguous (null) unless the rejection leaves one.
 */
function letHomeKept(said: string, letHomes: readonly LetHome[], onlyHome: boolean): LetHome | null {
  return letHomeNamed(
    said,
    letHomes.filter((home) => !rulesOut(said, home)),
    onlyHome,
  );
}

/** Take the job off the home it was placed at and place it, verified, at the one they now name. */
async function moveJobTo(
  scope: BusinessScope,
  input: { jobId: string; partyId: string; from: string; to: LetHome; by: Actor },
): Promise<void> {
  await leaveHome(scope, { jobId: input.jobId, propertyId: input.from, by: input.by });
  await placeAtHome(scope, {
    jobId: input.jobId,
    partyId: input.partyId,
    propertyId: input.to.propertyId,
    by: input.by,
    from: 'let_home',
    verified: true,
  });
}

/**
 * Forget the postcode this module put on the case for a home the job has left: `saveCaseFile` projects
 * the case's location back onto the enquiry, so a fact left behind would put the job at the old home again.
 */
function forgetHomeFact(file: CaseFile, left?: LetHome): void {
  const located = customerVisibleFacts(file).findLast((fact) => fact.key === 'location');
  // The postcode the customer typed for the home the job has left goes with it. Left behind it would
  // stop the new home's own postcode being noted and be written back to the job from the case.
  const leftPostcode = left ? fullPostcodeIn(left.postcode) : null;
  const typedForLeft = (fact: CaseFile['facts'][number]) =>
    !!leftPostcode && fact.key === 'location' && fullPostcodeIn(fact.value) === leftPostcode;
  file.facts = file.facts.filter(
    (fact) =>
      !(fact.source.kind === 'customer_record' && fact.source.field === LET_HOME_FIELD) &&
      !typedForLeft(fact),
  );
  if (
    located &&
    ((located.source.kind === 'customer_record' && located.source.field === LET_HOME_FIELD) ||
      typedForLeft(located))
  )
    file.job.location = null;
}

/** Put a home's postcode on the case as the job's location, unless the customer gave one themselves. */
function noteHomeFact(file: CaseFile, home: LetHome, input: { partyId: string; by: Actor; now: Date }): void {
  if (customerVisibleFacts(file).some((fact) => fact.key === 'location') || !home.postcode) return;
  recordFact(
    file,
    {
      key: 'location',
      value: home.postcode,
      source: { kind: 'customer_record', customerId: input.partyId, field: LET_HOME_FIELD },
      by: input.by,
    },
    { now: () => input.now },
  );
}

/**
 * Bring a landlord's new piece of work in step with the home it is at: the job's property, the
 * postcode on the case, and the home the desk is told of. Their tenant is not put on the job: the
 * landlord scopes and pays, and the tenant is brought in only once it is booked. A
 * message that does not prove who they are places nothing. Changes the file in place; true when it
 * did, and the caller saves it.
 */
export async function noteLetHomeWork(
  scope: BusinessScope,
  held: { file: CaseFile; partyId: string; jobId: string | null },
  input: { turnId: string; by: Actor; now: Date },
): Promise<boolean> {
  const { file, partyId, jobId } = held;
  const provenWords = await saidSoFar(scope, file);
  const placeWords = await placeWordsSoFar(scope, file);
  const party = file.parties.find((p) => p.personId === partyId);
  if (!party || NOT_LANDLORDS.has(party.role) || file.landlordAccount || !jobId) return false;
  const { jobs } = schema;
  const [job] = await scope.tx
    .select()
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  const located = customerVisibleFacts(file).findLast((fact) => fact.key === 'location');
  if (file.letHome) {
    // They have since said the work is somewhere else.
    const home = (await homesOf(scope, partyId)).find((h) => h.propertyId === file.letHome!.propertyId);
    const said = located ? fullPostcodeIn(located.value) : null;
    const moved = !home || (!!said && said !== fullPostcodeIn(home.postcode));
    // A home that was only guessed comes off at once, so that its postcode is not taken for the job's.
    const placeText = wordsOf(placeWords).join(' ');
    const letHomes = home ? await letHomesOf(scope, partyId) : [];
    const kept = home ? letHomeKept(placeWords, letHomes, false) : null;
    const stays = !!home && kept?.propertyId === home.propertyId;
    if (
      home &&
      !moved &&
      job?.propertyId === home.propertyId &&
      UNQUOTED_STAGES.has(job.stage) &&
      // Said to be their own place, or the guessed home turned down, with no let home named in the
      // same words: it comes off with no replacement invented. A let home they do name is moved to
      // below, so the old one is not cleared first.
      !kept &&
      (ELSEWHERE.test(placeText) || rulesOut(placeWords, home) || namesElsewhere(placeWords, letHomes))
    ) {
      await leaveHome(scope, { jobId, propertyId: home.propertyId, by: input.by });
      forgetHomeFact(file, home);
      delete file.letHome;
      file.letHomeElsewhere = true;
      return true;
    }
    if (!moved && job?.propertyId === file.letHome.propertyId) {
      // Another let home named in the latest place message moves the job there, verified on the same record.
      const other = kept;
      if (
        other &&
        other.propertyId !== home!.propertyId &&
        UNQUOTED_STAGES.has(job.stage) &&
        job.customerPartyId === partyId &&
        (await knownLandlordOf(scope, partyId)) &&
        (await provesLandlord(scope, input.turnId))
      ) {
        await moveJobTo(scope, { jobId, partyId, from: home!.propertyId, to: other, by: input.by });
        forgetHomeFact(file, home!);
        noteHomeFact(file, other, { partyId, by: input.by, now: input.now });
        file.letHome = { propertyId: other.propertyId, address: addressLine(other.address, other.postcode) };
        return true;
      }
      // A home first guessed and now named by the customer is verified: the repair is recorded then.
      // Only from the same sender proof and intake stage as the first placement: a suggestion, or a
      // message from an unverified identifier, never makes a durable repair.
      if (
        home &&
        stays &&
        UNQUOTED_STAGES.has(job.stage) &&
        job.customerPartyId === partyId &&
        (await knownLandlordOf(scope, partyId)) &&
        (await provesLandlord(scope, input.turnId))
      )
        await recordRepairAtIntake(scope, jobId, input.by);
      return false;
    }
    // A correction takes the job off the home before a quote can be issued from the guess.
    if (moved && job?.propertyId === file.letHome.propertyId && UNQUOTED_STAGES.has(job.stage))
      await leaveHome(scope, { jobId, propertyId: file.letHome.propertyId, by: input.by });
    forgetHomeFact(file);
    delete file.letHome;
    return true;
  }
  // A repeat enquiry arrives with its earlier home as a suggestion: a proven message that names that
  // let home confirms it, and only then is the repair recorded for this job.
  if (job?.propertyId && !job.tenantPartyId && job.customerPartyId === partyId) {
    if (!UNQUOTED_STAGES.has(job.stage)) return false;
    if (!(await knownLandlordOf(scope, partyId)) || !(await provesLandlord(scope, input.turnId)))
      return false;
    // Matched among all their let homes, so a street or postcode two homes share confirms neither.
    const letHomes = await letHomesOf(scope, partyId);
    const suggested = letHomes.find((h) => h.propertyId === job.propertyId);
    if (!suggested) return false;
    const placeText = wordsOf(placeWords).join(' ');
    // A home mentioned only to be ruled out ("my own house, not the Sample Close one") confirms
    // nothing, so it never moves the job there either.
    const said = letHomeKept(placeWords, letHomes, false);
    // They said it is their own place, or named another let home: the suggestion gives way.
    if (said && said.propertyId !== suggested.propertyId) {
      await moveJobTo(scope, { jobId, partyId, from: suggested.propertyId, to: said, by: input.by });
      forgetHomeFact(file, suggested);
      noteHomeFact(file, said, { partyId, by: input.by, now: input.now });
      delete file.letHomeElsewhere;
      file.letHome = { propertyId: said.propertyId, address: addressLine(said.address, said.postcode) };
      return true;
    }
    // The home named only to set it aside ("not the Elm Road flat, my own house") confirms nothing.
    if (
      (ELSEWHERE.test(placeText) ||
        rulesOut(placeWords, suggested) ||
        namesElsewhere(placeWords, letHomes)) &&
      !said
    ) {
      await leaveHome(scope, { jobId, propertyId: suggested.propertyId, by: input.by });
      forgetHomeFact(file, suggested);
      delete file.letHome;
      file.letHomeElsewhere = true;
      return true;
    }
    if (said?.propertyId !== suggested.propertyId) return false;
    await recordRepairAtIntake(scope, jobId, input.by);
    delete file.letHomeElsewhere;
    file.letHome = {
      propertyId: suggested.propertyId,
      address: addressLine(suggested.address, suggested.postcode),
    };
    return true;
  }
  if (!job || job.propertyId || job.tenantPartyId || job.customerPartyId !== partyId) return false;
  if (!UNQUOTED_STAGES.has(job.stage)) return false;
  if (!(await knownLandlordOf(scope, partyId)) || !(await provesLandlord(scope, input.turnId))) return false;
  const letHomes = await letHomesOf(scope, partyId);
  if (!letHomes.length) return false;
  const onlyHome =
    (await homesOf(scope, partyId)).length === 1 && !(await liveTenanciesOf(scope, partyId)).length;
  // The latest place they gave stands: their own house said after a let home was named is not
  // placed back at it by the older words.
  const latestPlace = wordsOf(placeWords).join(' ');
  if (
    (ELSEWHERE.test(latestPlace) || namesElsewhere(placeWords, letHomes)) &&
    !letHomeKept(placeWords, letHomes, false)
  )
    return false;
  // Homes the latest place message rules out are set aside before the words choose among them.
  const open = letHomes.filter((candidate) => !rulesOut(latestPlace, candidate));
  // A home the latest place message affirms stands over what earlier messages named. When that
  // message names an address that is none of theirs, the older words are not consulted: only a lone
  // let home is guessed, and only from the latest place's own words. With no place given yet, the
  // words so far choose.
  const affirmed = letHomeKept(placeWords, letHomes, false);
  const home =
    affirmed ?? letHomeNamed(placeWords || provenWords, open, onlyHome && open.length === letHomes.length);
  if (!home) return false;
  // A postcode they gave themselves for another place stands over the home.
  const saidPostcode = located ? fullPostcodeIn(located.value) : null;
  if (saidPostcode && saidPostcode !== fullPostcodeIn(home.postcode)) return false;
  // The repair is recorded only when they named the home; the only let home taken as a guess is
  // placed but not recorded, so a correction leaves nothing behind.
  const named = affirmed?.propertyId === home.propertyId;
  await placeAtHome(scope, {
    jobId,
    partyId,
    propertyId: home.propertyId,
    by: input.by,
    from: 'let_home',
    verified: named,
  });
  delete file.letHomeElsewhere;
  file.letHome = { propertyId: home.propertyId, address: addressLine(home.address, home.postcode) };
  if (!located) noteHomeFact(file, home, { partyId, by: input.by, now: input.now });
  return true;
}
