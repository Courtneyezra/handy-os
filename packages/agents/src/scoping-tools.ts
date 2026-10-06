/**
 * Contract 6 - The Scoping lane's tools. Served to the Scoping specialist through its MCP server
 * (server/comms-v2/mcp/scoping-server.ts), which reads only: what a tool finds is returned, and the
 * specialist writes it to the case file.
 *
 *   describe_media    the model layer's description of the photo or video (models/layer.ts; the
 *                     tool names no provider, answer 194); the desk persists it on the turn so it
 *                     is described once. Called on the turn at any stage, including after the quote
 *                     (the page's `§mcp` Scoping row, X17), so the reply can mention one light
 *                     detail of what has just arrived (answer 92).
 *   confirm_location  postcode, outward code or a named area, with confidence.
 *   readiness         job type and a full postcode; photos never required. A place word such as
 *                     "office" and a half postcode are never the location, so neither starts a
 *                     quote (answer 167, and the page's `§case study` J).
 *   next_question     the one subject to ask next, in the fixed order job, location, access,
 *                     photos; refuses a subject asked and unanswered, and photos asked once. The
 *                     postcode keeps being asked until a full one is on the file (answer 167).
 *   regulated         gas or asbestos only, artex included in neither (answer 169); the work we do
 *                     a regulated message also asks for.
 *
 * offerCall is not a Scoping tool: calls are not offered at intake (answer 143). It is a helper still
 * used by the web form acknowledgement template and kept for the quote-delivery path; it says no when
 * the party prefers text, has already rung, or has been offered one.
 */
import {
  askedUnanswered,
  everAsked,
  factFor,
  holdItem,
  isReady,
  jobConfirmedOnConversation,
  ledgerEntry,
  recordFact,
  releaseItem,
  turnIndex,
  type ApproverSlot,
  type CaseFile,
  type CaseFileDeps,
  type Fact,
  type ModelCallRecord,
  type Outcome,
  type Party,
  type Turn,
  carriedLocation,
  provenCarriedLocation,
  fullPostcodeIn,
  parseLocation,
  regulatedMatch,
  type LocationParse,
  CALL_JOB_CARD,
  missingFor,
  SAME_ADDRESS_LINE,
} from '@handy-os/desk';
import { modelLayer, recordFromUsage, type DescribeCall, type DescribeResult } from './models/clients';

// ---------------------------------------------------------------- describe_media

export interface DescribeDeps {
  describe?: (input: DescribeCall) => Promise<DescribeResult>;
  now?: () => Date;
}

/** Whoever describes media today, asked for in our own shape: the tool never names a provider (answer 194). */
const describeThroughTheLayer = (input: DescribeCall): Promise<DescribeResult> =>
  modelLayer().describe(input);

export interface DescribeOutcome {
  described: Array<{
    mediaId: string;
    kind: 'image' | 'video';
    description: string;
    confidence: string;
    model: string;
  }>;
  failures: Array<{ mediaId: string; reason: string }>;
  calls: ModelCallRecord[];
}

/** A description the tool server read, for the desk to persist on the turn: the tool itself writes nothing. */
export interface ReadDescription {
  mediaId: string;
  kind: 'image' | 'video';
  description: string;
  confidence: 'low' | 'medium' | 'high';
  model: string;
  at: string;
}

export interface DescribeRead extends DescribeOutcome {
  /** The descriptions read on this call, not yet on the turn. */
  fresh: ReadDescription[];
}

/**
 * describe_media as the Scoping tool server serves it: every photo or video on the turn described
 * once, returned and never written. Media already described is returned as it stands; media not
 * fetched is refused.
 */
export async function readTurnMedia(turn: Turn, deps: DescribeDeps = {}): Promise<DescribeRead> {
  const now = deps.now ?? (() => new Date());
  const describe = deps.describe ?? describeThroughTheLayer;
  const out: DescribeRead = { described: [], failures: [], calls: [], fresh: [] };
  // Described together, not one after another (three photos took 27 seconds in a row on 16 Sep 2026); recorded in the turn's order.
  const results = await Promise.all(
    turn.media.map(async (m) => {
      if (m.description || !m.path) return null;
      const t0 = Date.now();
      const r = await describe({
        path: m.path,
        kind: m.kind,
        mimeType: m.mime,
        mediaId: m.id,
        customerContext: turn.body || null,
      });
      return { r, ms: Date.now() - t0 };
    }),
  );
  turn.media.forEach((m, i) => {
    if (m.description) {
      out.described.push({
        mediaId: m.id,
        kind: m.kind,
        description: m.description.description,
        confidence: m.description.confidence,
        model: m.description.model,
      });
      return;
    }
    if (!m.path) {
      out.failures.push({ mediaId: m.id, reason: 'the media has not been fetched' });
      return;
    }
    const { r, ms } = results[i]!;
    if (!r.ok) {
      out.failures.push({ mediaId: m.id, reason: r.reason });
      return;
    }
    out.fresh.push({
      mediaId: m.id,
      kind: m.kind,
      description: r.description,
      confidence: r.confidence,
      model: r.model,
      at: now().toISOString(),
    });
    out.described.push({
      mediaId: m.id,
      kind: m.kind,
      description: r.description,
      confidence: r.confidence,
      model: r.model,
    });
    out.calls.push({
      ...recordFromUsage('vision', r.model, null, r.usage, r.durationMs || ms),
      ...(r.route ? { route: r.route } : {}),
      ...(r.reportedModel ? { reportedModel: r.reportedModel } : {}),
      ...(r.cached ? { cached: true as const } : {}),
    });
  });
  return out;
}

/** The desk's half: persists what describe_media read on the turn, so it is described once. */
export function persistDescriptions(turn: Turn, fresh: readonly ReadDescription[]): void {
  for (const d of fresh) {
    const m = turn.media.find((x) => x.id === d.mediaId);
    if (m && !m.description)
      m.description = {
        kind: d.kind,
        description: d.description,
        confidence: d.confidence,
        model: d.model,
        at: d.at,
      };
  }
}

/** Describes every photo or video on a turn once, persisting the description on the turn. Refuses media that has not been fetched. */
export async function describeMedia(turn: Turn, deps: DescribeDeps = {}): Promise<DescribeOutcome> {
  const { fresh, ...out } = await readTurnMedia(turn, deps);
  persistDescriptions(turn, fresh);
  return out;
}

// ---------------------------------------------------------------- confirm_location

/** Free text or a postcode from the turn: postcode, address where resolvable, confidence. Ambiguous returns nothing. */
export function confirmLocation(text: string): LocationParse {
  return parseLocation(text);
}

// ---------------------------------------------------------------- readiness

/**
 * Ready is the job type and a full postcode (answer 167). The case-study thread listed three jobs
 * "at the office" and a quote began drafting seven seconds later with the postcode "OFFICE"; a
 * location that is not a full postcode leaves the file not ready, so nothing drafts from it.
 */
export function readiness(file: CaseFile): { ready: boolean; missing: string[] } {
  const missing: string[] = [];
  if (!file.job.type) missing.push('job type');
  if (!fullPostcodeIn(file.job.location)) missing.push('a full postcode');
  if (file.job.type && !jobConfirmedOnConversation(file))
    missing.push('the job confirmed on the conversation');
  return { ready: isReady(file) && missing.length === 0, missing };
}

/**
 * A job from a call alone that the customer was asked about once and has not confirmed goes on
 * Ben's list as its own item (answer 201's note), so the file is never silently stuck without a
 * quote; the desk never asks them a second time (`nextQuestion`). Raised once, and released by the
 * desk once the file is ready or a quote exists; once released for a call job, never raised again
 * for that job.
 */
export function callJobCard(file: CaseFile, approver: ApproverSlot, deps: CaseFileDeps = {}): void {
  const own = file.held.find((i) => i.reason.startsWith(CALL_JOB_CARD));
  if (own) {
    if (isReady(file) || file.job.quoteRef)
      releaseItem(
        file,
        own.id,
        own.approver,
        'the customer confirmed the job on the conversation, so the file is ready for the quote',
        deps,
      );
    return;
  }
  if (!file.job.type || file.job.quoteRef || !jobConfirmationUnanswered(file)) return;
  const asked = `a quote for ${file.job.type}`;
  if (file.releases.some((r) => r.reason.startsWith(CALL_JOB_CARD) && r.asked === asked)) return;
  const postcode = fullPostcodeIn(file.job.location);
  holdItem(
    file,
    {
      approver,
      asked,
      turnId: null,
      missing: missingFor('call_job_unconfirmed'),
      reason: `${CALL_JOB_CARD} ${file.job.type}${postcode ? ` at ${postcode}` : ''} came from a call alone; the customer was asked once whether that is the job and has not confirmed it, so no quote drafts and the desk will not ask them again`,
    },
    deps,
  );
}

// ---------------------------------------------------------------- next_question

export type QuestionSubject = 'job' | 'postcode' | 'same_address' | 'media';
/**
 * Only what is needed to price the job is asked before the quote is accepted (the captain's answer
 * 257, 3 Oct 2026: "this isnt the type of question needed to be asked during the scoping stage as its
 * as if the quote has been accepted and we are not at that stage yet"). Parking and whether someone
 * will be in were the two halves of an access question here until then; they are day-of-job
 * questions and wait for the booking. The `access` and `someone_in` facts and ask-ledger subjects
 * stay: a customer may volunteer either, and Ben may ask on a call or in his own words.
 */
export const QUESTION_ORDER: readonly QuestionSubject[] = ['job', 'postcode', 'media'];

export function mediaReceived(file: CaseFile): boolean {
  return file.turns.some((t) => t.direction === 'inbound' && t.media.length > 0);
}

export function mediaDeclined(file: CaseFile): boolean {
  return /^(true|yes)$/i.test(factFor(file, 'media_declined')?.value ?? '');
}

/** A scoper asks about the job one detail at a time until it is clear enough to price, but not for ever. */
export const JOB_ASKS_MAX = 3;
/** How many times a detail of the job is asked once the conversation is ready to quote: the one ask, never a repeat. */
export const JOB_ASKS_WHEN_READY = 1;

/**
 * The job confirmation has been asked since the job type standing on the file was recorded: the
 * job question went on the ledger at a turn after the one that gave it (answer 186).
 */
export function jobConfirmationAsked(file: CaseFile): boolean {
  const job = file.facts.findLast((f) => f.key === 'job_type');
  const from = job?.source.kind === 'thread' ? turnIndex(file, job.source.turnId) : -1;
  return turnIndex(file, ledgerEntry(file, 'job')?.askedTurnId) > from;
}

const JOB_WORD_STOP = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'some',
  'one',
  'two',
  'new',
  'old',
  'our',
  'your',
  'job',
  'work',
  'need',
  'needs',
  'repair',
  'replace',
  'fix',
  'install',
  'fit',
  'mend',
  'sort',
  'do',
  'want',
  'come',
  'look',
]);

/**
 * The one confirmation question is open: asked since the job on the file came off a call, not yet
 * answered, and no other question asked since, so a plain yes can only be answering it (answer 186).
 */
export function jobConfirmationOpen(file: CaseFile): boolean {
  if (
    !file.job.type ||
    jobConfirmedOnConversation(file) ||
    !jobConfirmationAsked(file) ||
    !askedUnanswered(file, 'job')
  )
    return false;
  const at = turnIndex(file, ledgerEntry(file, 'job')?.askedTurnId);
  return file.ledger.every((l) => l.subject === 'job' || turnIndex(file, l.askedTurnId) <= at);
}

/** The fact recording that the customer said the job from their call was not the job; its value is that job. */
export const JOB_REJECTED_FACT = 'job_rejected';

/** The job on the file is one the customer said was wrong, so what the job is gets asked afresh. */
export function callJobRejected(file: CaseFile): boolean {
  const job = file.job.type?.toLowerCase();
  return !!job && file.facts.some((f) => f.key === JOB_REJECTED_FACT && f.value.toLowerCase() === job);
}

/**
 * The one confirmation question was asked and has gone unconfirmed: another question has been asked
 * since, or the customer's newest message after it is neither a yes, a no, a "which job?" nor their
 * own words naming the job (answer 201). A no is not this: the job is then asked afresh.
 */
export function jobConfirmationUnanswered(file: CaseFile): boolean {
  if (
    !file.job.type ||
    jobConfirmedOnConversation(file) ||
    !jobConfirmationAsked(file) ||
    callJobRejected(file)
  )
    return false;
  if (!jobConfirmationOpen(file)) return true;
  const at = turnIndex(file, ledgerEntry(file, 'job')?.askedTurnId);
  const reply = file.turns
    .slice(at + 1)
    .filter((t) => t.direction === 'inbound' && t.kind !== 'call_transcript')
    .at(-1);
  return !!reply && jobReplyKind(reply.body) === null;
}

const RE_JOB_PLEASANTRY = /^\W*no (?:worries|problem|probs|rush|bother)\b[\s,.!-]*/i;
const RE_JOB_CLARIFY = /\b(?:which|what)\s+(?:job|one)\b|\bwhat do you mean\b/i;
const RE_JOB_REJECT =
  /^\W*(?:no|nope|nah|not (?:quite|really|exactly|right|that))\b|\b(?:that'?s|that is|it'?s|it is) (?:wrong|incorrect)\b|\bwrong (?:job|one)\b/i;
const RE_JOB_AFFIRM =
  /^\W*(?:yes|yeah|yea|yep|yup|aye|correct|exactly|spot on|that one|indeed|(?:that'?s|that is|it'?s|it is) (?:right|correct|it|the one))\b/i;

/**
 * How a reply to the one confirmation question reads, fail closed: a plain yes, a question about
 * which job we mean, a no, or nothing (answer 186). Only an affirmation confirms, and a reply that
 * opens with one is a yes whatever follows it ("Yes that's the one, what is it likely to cost?").
 * A leading "no worries" or "no problem" is a pleasantry, not a no, so what follows it is read; a
 * no is one the reply opens with, so "the fence panel, it's not really urgent" refuses nothing.
 */
export function jobReplyKind(body: string): 'clarify' | 'reject' | 'affirm' | null {
  const said = body.replace(RE_JOB_PLEASANTRY, '');
  if (RE_JOB_AFFIRM.test(said)) return 'affirm';
  if (RE_JOB_CLARIFY.test(said)) return 'clarify';
  if (RE_JOB_REJECT.test(said)) return 'reject';
  return null;
}

/**
 * The customer's own words name the job on the file: a word of the job, three letters or more,
 * stands in their message. "Yes, it is the fence panel we spoke about" names "fence panel blown
 * down"; "Thanks, here is what we talked about" does not, however the model restates the job.
 */
export function namesJob(body: string, job: string): boolean {
  const said = new Set(body.toLowerCase().match(/[a-z]+/g) ?? []);
  return (job.toLowerCase().match(/[a-z]+/g) ?? []).some(
    (w) => w.length >= 3 && !JOB_WORD_STOP.has(w) && said.has(w),
  );
}

/**
 * The one subject to ask next, in the fixed order (`QUESTION_ORDER`: the job, the postcode, photos;
 * never a day-of-job question, answer 257). A subject is skipped when it is established as
 * a fact, or already asked and unanswered; the job is asked again, one detail at a time, while
 * the specialist still names unknowns and the last job question was answered, up to JOB_ASKS_MAX;
 * photos are skipped once asked, received or declined. A job that came from a call alone is put to
 * the customer once, naming it, so the conversation can confirm it (`§nets` R11; answer 186); if
 * they say it is not the job, what the job is is asked as an ordinary job question.
 */
export function nextQuestion(
  file: CaseFile,
  jobUnknowns: string[] = [],
): { subject: QuestionSubject; unknowns: string[] } | null {
  // While the same-address confirmation stands open nothing else is asked: a bare yes after any other
  // question could be answering that one, so the desk never competes with its own open line.
  if (sameAddressPending(file)) return null;
  // Once the line is answered with a no or has lapsed, the ordinary postcode question comes next, ahead
  // of any job detail still outstanding, so a customer who never confirms is asked it on the lapse turn.
  if (
    everAsked(file, SAME_ADDRESS_ASKED) &&
    ledgerEntry(file, 'postcode')?.askCount === 1 &&
    !askedUnanswered(file, 'postcode') &&
    !fullPostcodeIn(file.job.location)
  )
    return { subject: 'postcode', unknowns: [] };
  for (const subject of QUESTION_ORDER) {
    if (askedUnanswered(file, subject)) continue;
    if (subject === 'job') {
      if (!file.job.type) return { subject, unknowns: jobUnknowns };
      if (!jobConfirmedOnConversation(file)) {
        if (!jobConfirmationAsked(file))
          return {
            subject,
            unknowns: [
              `whether the job is ${file.job.type}, from their call: name the job, and do not mention the phone or a call`,
            ],
          };
        if (callJobRejected(file) && (ledgerEntry(file, 'job')?.askCount ?? 0) < JOB_ASKS_MAX)
          return { subject, unknowns: jobUnknowns.length ? jobUnknowns : ['what the job is'] };
        continue;
      }
      // Once the job and a full postcode are both on the conversation it is ready to quote (ruling 3: "the job and
      // the location, photos optional"; anything still missing is asked from the price screen), so a detail of the
      // job is asked once at most and never again: three turns running on "what's the wall type" kept a ready job
      // from being drafted (the journey catalogue of 4 Oct 2026, ranked fix 6).
      const asksAllowed = isReady(file) ? JOB_ASKS_WHEN_READY : JOB_ASKS_MAX;
      if (jobUnknowns.length && (ledgerEntry(file, 'job')?.askCount ?? 0) < asksAllowed)
        return { subject, unknowns: jobUnknowns };
      continue;
    }
    // Asked until a full postcode is on the file: "office" or a half postcode answers nothing (answer 167).
    // A returning customer whose earlier job's postcode was carried in is first asked to confirm the job
    // is at the same address, never told it (answer 224); after that ask the ordinary postcode question stands.
    if (subject === 'postcode') {
      if (!fullPostcodeIn(file.job.location))
        return {
          subject: sameAddressAskable(file) && !everAsked(file, 'postcode') ? 'same_address' : subject,
          unknowns: [],
        };
      continue;
    }
    if (subject === 'media') {
      if (!everAsked(file, 'media') && !mediaReceived(file) && !mediaDeclined(file))
        return { subject, unknowns: [] };
      continue;
    }
  }
  return null;
}

/**
 * Whether the same-address confirmation may be asked at all: a carried postcode is held, and nothing
 * the customer has already said about where THIS job is contradicts it (the decision of 25 Sep 2026).
 * Asking someone to confirm the same address when they have already given a different outward code
 * answers a question that ignores what they said, and their yes would then write the carried postcode
 * over their own words - the moved-house and second-property case the confirming ask exists to protect.
 *
 * Outward code against outward code, and nothing wider: comparing addresses as text is a fault of its
 * own and is not solved here. It fails TOWARDS the ordinary question - a fragment that cannot be
 * compared ("the office", a format we did not expect) counts as a disagreement, because the ordinary
 * postcode ask is only ever slightly redundant while the confirmation is wrong whenever its premise is.
 */
export function sameAddressAskable(file: CaseFile): boolean {
  // Answer 176 and X13: the line never names the address, but it tells whoever typed this number into
  // a web form that the number has had a job with us. That is the number's context spoken back, so it
  // waits for the person to write on a proven channel like any other; until then, the ordinary postcode ask.
  const carried = provenCarriedLocation(file);
  if (!carried) return false;
  const own = (file.job.location ?? '').trim();
  // Nothing of this job's own yet: the confirmation is the whole point.
  return !own || agreesWithCarried(own, carried.postcode);
}

/**
 * Whether the carried postcode fits what the customer has already said about this job: the same outward
 * code, and where they gave a full postcode, the same full postcode. One reading for the gate that asks
 * and the guard that writes, so the desk never asks a question whose yes it would then refuse.
 */
function agreesWithCarried(given: string, carried: string): boolean {
  const ours = parseLocation(carried);
  const theirs = parseLocation(given);
  if (!ours.outward || !theirs.outward || ours.outward !== theirs.outward) return false;
  return !theirs.postcode || theirs.postcode === ours.postcode;
}

/**
 * The location this file holds because the CUSTOMER gave it: the newest `location` fact written from a
 * turn of theirs, which is how both their own message and their form submission land. A carried read
 * (`person_context`) and a door seed (`seed`) are ours, not theirs, so neither counts here.
 */
function customerGivenLocation(file: CaseFile): Fact | null {
  for (let i = file.facts.length - 1; i >= 0; i--) {
    const f = file.facts[i]!;
    if (f.key !== 'location') continue;
    return f.source.kind === 'thread' ? f : null;
  }
  return null;
}

/** The ledger's marker that the same-address line went, beside the `postcode` ask it counts as; not a question of its own. */
export const SAME_ADDRESS_ASKED = 'same_address_asked';

/**
 * The same-address confirmation (answer 224) still stands open: the first postcode ask on a file
 * carrying an earlier job's postcode, still unanswered, with no postcode of this job's own yet, and
 * nothing else a yes could be answering. It is not bound to the customer's very next message, because
 * people split an answer across messages ("it's the back one", then "yes same address").
 *
 * The window closes on a COMPETING QUESTION: any other ask the desk made in the same reply as the line
 * (a photo mentioned beside it) or in any reply since. After that a bare "yes" may be answering that
 * question instead, so it binds nothing and the ordinary postcode question follows (`sameAddressLapsed`).
 * Where the reading is ambiguous it fails toward NOT binding, and the asymmetry is the reason: a missed
 * confirmation is a stall, visible and recoverable, one more question or Ben picking it up; a wrongly
 * bound address is a quote for the wrong property that reaches the customer, looks right, and may never
 * be noticed.
 */
export function sameAddressPending(file: CaseFile): boolean {
  return (
    sameAddressAwaited(file) &&
    !competingAskSinceLine(file) &&
    customerTurnsSinceLine(file) <= SAME_ADDRESS_WINDOW_TURNS
  );
}

/**
 * The confirmation was asked and is unanswered, but it has closed: a competing question, or more customer
 * turns since the line than the window holds. Nothing binds; the ordinary postcode question is next.
 */
export function sameAddressLapsed(file: CaseFile): boolean {
  return sameAddressAwaited(file) && !sameAddressPending(file);
}

/**
 * How many customer turns the confirmation is read on: one in between and the next after it. Counted in
 * turns, never by a clock, so the outcome does not depend on when messages arrive. Because nothing else is
 * asked while it stands open (`nextQuestion`), this is its only exit that waits neither on the customer
 * answering nor on the desk asking something that competes: on the last turn of the window a reading with
 * no yes or no in it lapses the confirmation (`sameAddressLastTurn`), binding nothing, and the ordinary
 * postcode question is asked on that same turn.
 */
export const SAME_ADDRESS_WINDOW_TURNS = 2;

/** This turn is the last the confirmation is read on; once it is read and still unanswered, it lapses. */
export function sameAddressLastTurn(file: CaseFile): boolean {
  return sameAddressPending(file) && customerTurnsSinceLine(file) >= SAME_ADDRESS_WINDOW_TURNS;
}

function customerTurnsSinceLine(file: CaseFile): number {
  const line = turnIndex(file, ledgerEntry(file, SAME_ADDRESS_ASKED)?.askedTurnId);
  return file.turns.filter((t, i) => i > line && t.direction === 'inbound').length;
}

function sameAddressAwaited(file: CaseFile): boolean {
  return (
    !!carriedLocation(file) &&
    !fullPostcodeIn(file.job.location) &&
    everAsked(file, SAME_ADDRESS_ASKED) &&
    ledgerEntry(file, 'postcode')?.askCount === 1 &&
    askedUnanswered(file, 'postcode')
  );
}

/**
 * Any other question asked in the reply that carried the line or since; a line whose turn cannot be placed
 * counts as closed. The ledger holds only the subjects it tracks, so the sent words are read too: any
 * question mark outside the line itself is a question a yes could be answering.
 */
function competingAskSinceLine(file: CaseFile): boolean {
  const line = turnIndex(file, ledgerEntry(file, SAME_ADDRESS_ASKED)?.askedTurnId);
  if (
    file.ledger.some(
      (l) =>
        l.subject !== 'postcode' &&
        l.subject !== SAME_ADDRESS_ASKED &&
        !!l.askedAt &&
        turnIndex(file, l.askedTurnId) >= line,
    )
  )
    return true;
  return file.turns.some(
    (t, i) =>
      i >= line &&
      t.direction === 'outbound' &&
      t.body.split('\n').some((b) => b.trim() !== SAME_ADDRESS_LINE && b.includes('?')),
  );
}

/**
 * The customer said yes, the job is at the same address: the carried postcode becomes this job's
 * location as a fact of their own confirming turn, copied here and never written by a model.
 * `recordFact` marks it `carried`, so it stays unspeakable (case-file.ts `contextSpeakable`): a yes
 * is not the customer giving the address again (answers 220, 224).
 */
export function confirmSameAddress(
  file: CaseFile,
  turn: Turn,
  by: string,
  deps: CaseFileDeps = {},
): Outcome<Fact> {
  const carried = carriedLocation(file);
  if (!carried)
    return {
      ok: false,
      reason: 'the customer confirmed the same address, but no carried postcode could be read',
    };
  // The write guard (the decision of 25 Sep 2026). A SILENT overwrite of what the customer said is what
  // must be impossible; a yes to the confirming line is not an overwrite but the customer giving the
  // address, the most direct statement of it there can be. So a location of theirs that fits the carried
  // one (`agreesWithCarried`) is completed by their yes, and one that contradicts it is never replaced,
  // whatever route reached this call: `sameAddressAskable` is the first line of defence and this is the
  // second, so a future caller that forgets the gate still cannot replace their words with ours.
  const theirs = customerGivenLocation(file);
  if (theirs && !agreesWithCarried(theirs.value, carried.postcode)) {
    return {
      ok: false,
      reason: `the customer gave ${theirs.value} as this job's location, so the carried postcode is not written over it`,
    };
  }
  return recordFact(
    file,
    { key: 'location', value: carried.postcode, source: { kind: 'thread', turnId: turn.id }, by },
    deps,
  );
}

// ---------------------------------------------------------------- offer_call

export function offerCall(party: Party): boolean {
  return !party.prefersText && !party.alreadyRung && !party.callOffered;
}

// ---------------------------------------------------------------- regulated

export function regulated(turn: Turn): { regulated: boolean; match: string | null } {
  const m = regulatedMatch(turn.body);
  return { regulated: !!m, match: m };
}

/**
 * The work we do that a message naming regulated work also asks for (the ruling of 18 Sep 2026), or
 * null: the job type Scoping read from that same message, which it is told never to name gas or
 * asbestos work in. A belt under that reading, failing closed to the freeze: a job type that itself
 * matches regulated work ("boiler removal and ceiling repair" read as one) or names the regulated
 * item's own words beside "gas" ("hob replacement" for a gas hob) is not taken as work we do.
 */
export function workBesideRegulated(
  regulatedText: string,
  jobType: string | null | undefined,
): string | null {
  const job = jobType?.trim();
  if (!job || regulatedMatch(job)) return null;
  const words = regulatedText
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length > 2 && w !== 'gas');
  if (words.some((w) => new RegExp(`\\b${w}`, 'i').test(job))) return null;
  return job;
}
