/**
 * The ratchet behind the 24 Sep 2026 leak (an internal fact id reached a customer inside a price
 * sentence and every guard passed it): every machine token the desk hands the composer is either
 * one the disclosure guard knows is ours or one this file names as reviewed, so a new kind of id
 * added to the composer's brief fails here rather than reaching a customer.
 *
 * Lifted from handyservices-app `server/comms-v2/desk/internal-strings.test.ts`, the three tests
 * that read the composer's brief. The census and the guard's own tests are in @handy-os/desk; these
 * live here because the brief is written by the composer, which that package may not import.
 */
import { describe, expect, it } from 'vitest';
import {
  BEN,
  checkedHandles,
  holdItem,
  missingFor,
  open,
  recordFact,
  recordRoute,
  recordRun,
  type CaseFile,
  type Turn,
} from '@handy-os/desk';
import { COMPOSER_SYSTEM, ID_NEVER_WORDS, buildComposerUser } from './composer';

const AT = '2026-09-11T10:00:00.000Z';

/** A conversation carrying one of every kind of handle the desk mints, so the set can be read kind by kind. */
function loaded(): { file: CaseFile; turn: Turn } {
  const r = open({
    identity: {
      ok: true,
      personId: 'person_11111111-1111-4111-8111-111111111111',
      customerId: null,
      role: 'new_person',
      isNew: true,
      canonical: 'phone:+447700900942',
      propertyId: null,
      landlordId: null,
      name: 'Sam',
    },
    channel: 'whatsapp',
    address: '+447700900942',
    firstTurn: {
      at: AT,
      channel: 'whatsapp',
      kind: 'text',
      body: 'Leaking kitchen tap, how much?',
      media: [],
    },
  });
  if (!r.ok) throw new Error(r.reason);
  const file = r.value;
  const turn = file.turns[0]!;
  const put = (input: Parameters<typeof recordFact>[1]) => {
    const out = recordFact(file, input, {});
    if (!out.ok) throw new Error(out.reason);
    return out.value;
  };
  put({
    key: 'quote_line:tap',
    value: '£159.00',
    source: { kind: 'quote_line', quoteRef: 'a7f3k2m9', line: 'Repair leaking kitchen tap' },
    by: 'quoting',
    liveQuoteRefs: new Set(['a7f3k2m9']),
  });
  put({
    key: 'kb:kb-insured',
    value: 'We are fully insured.',
    source: { kind: 'knowledge_base', entryId: 'kb-insured' },
    by: 'service',
  });
  put({
    key: 'booked_date',
    value: 'Tuesday 15 September',
    source: { kind: 'diary', rowId: 'diaryrow_4402' },
    by: 'scheduling',
  });
  put({
    key: 'record:invoice_total',
    value: '£410.00',
    source: { kind: 'customer_record', customerId: 'cust_88812345', field: 'invoice_total' },
    by: 'service',
  });
  put({ key: 'media_declined', value: 'true', source: { kind: 'thread', turnId: turn.id }, by: 'scoping' });
  const held = holdItem(
    file,
    {
      approver: BEN,
      asked: 'can you do it cheaper for cash?',
      reason: 'money',
      missing: missingFor('money'),
      exception: 'money',
      turnId: turn.id,
    },
    {},
  );
  if (!held.ok) throw new Error(held.reason);
  const route = recordRoute(
    file,
    {
      turnId: turn.id,
      intent: 'quote_request',
      lanes: ['scoping'],
      exceptions: ['money'],
      nets: ['R2: price words after a quote'],
      reason: null,
    },
    {},
  );
  if (!route.ok) throw new Error(route.reason);
  const run = recordRun(
    file,
    {
      runId: '01M39CP2AW9BX2PTYT6S55G24G',
      turnId: turn.id,
      kind: 'turn',
      decision: 'send',
      calls: [],
      tools: ['quoting.draft_quote'],
    },
    {},
  );
  if (!run.ok) throw new Error(run.reason);
  file.job.quoteRef = 'a7f3k2m9';
  return { file, turn };
}

/**
 * The ratchet. The composer's brief is where an internal identifier gets into a reply's reach: it
 * is written by the desk, out of the conversation, on every turn. So every machine token in a
 * brief must be one the guard already knows is ours. A new kind of id added to the brief fails
 * here, which is the check that did not exist on 24 Sep 2026.
 *
 * A machine token is a word carrying an underscore, a colon, a dot, a slash or a hyphen between
 * two runs of letters or digits. That pattern IS a grammar heuristic, and it is only ever used
 * here, over the desk's own brief, where its failure is a failing test rather than a refused
 * reply. It is never used over a reply, and the guard has no pattern of this kind in it.
 */
const RE_MACHINE_TOKEN = /\b[A-Za-z][A-Za-z0-9]*(?:[_:./-][A-Za-z0-9]+)+\b/g;
const RE_LINK_IN_BRIEF = /\b(?:[a-z][a-z0-9+.-]*:\/\/\S+|[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*)/gi;

/** The quote link a delivery carries: an address under the reserved `.invalid` domain, never a real one. */
const QUOTE_LINK = 'https://handy.example.invalid/quote/a7f3k2m9';

function machineTokens(brief: string): string[] {
  const links = Array.from(
    brief.matchAll(RE_LINK_IN_BRIEF),
    (m) => [m.index, m.index + m[0].length] as const,
  );
  const out: string[] = [];
  for (const m of brief.matchAll(RE_MACHINE_TOKEN)) {
    const at = m.index;
    // A link is an address the desk sends, not a handle it leaks: the guard exempts one too.
    if (links.some(([from, to]) => at >= from && at + m[0].length <= to)) continue;
    out.push(m[0]);
  }
  return out;
}

describe("the ratchet: nothing in the composer's brief is plumbing the guard does not know", () => {
  /**
   * Ordinary English that happens to carry a hyphen. Reviewed by hand, and the list is meant to
   * stay this short: anything else the scan turns up is either a handle the guard knows or a new
   * kind of plumbing in the brief, which is what this test is for.
   */
  const ENGLISH = new Set(['sign-off', 'follow-up', 'text-only', 'e-mail']);

  /** One conversation, so the brief and the handles are the same file's; the customer's words are
   *  deliberately plain, so every machine token left over is one the DESK wrote. */
  function briefAndHandles(over: Partial<Parameters<typeof buildComposerUser>[0]> = {}) {
    const { file, turn } = loaded();
    const tap = file.facts.find((f) => f.key === 'quote_line:tap')!;
    const user = buildComposerUser({
      file,
      party: file.parties[0]!,
      turn,
      route: { turnKind: 'question', subjects: ['quoting'], exceptions: ['money'] },
      specialists: [
        {
          specialist: 'quoting',
          factIds: [tap.id],
          calls: [],
          error: null,
          proposal: {
            nextQuestion: null,
            offerCall: false,
            mentionPhotos: false,
            thankForMedia: false,
            ready: true,
            holds: [],
          },
          notes: [
            {
              kind: 'quote_figures',
              figures: [{ label: 'Repair leaking kitchen tap', factId: tap.id }],
              asked: ['Repair leaking kitchen tap'],
            },
            { kind: 'quote_link', factId: tap.id },
            { kind: 'shared_title', title: 'Repair leaking kitchen tap', factIds: [tap.id] },
            { kind: 'quote_stale', status: 'expired', factId: tap.id },
            { kind: 'money_beyond_figures' },
          ],
        },
      ],
      fixedLines: [],
      held: true,
      channel: 'whatsapp',
      ...over,
    });
    const handles = new Set(
      checkedHandles(file, {
        kbIds: ['kb-insured'],
        kbRowIds: ['kb-insured'],
        liveQuoteRefs: new Set(['a7f3k2m9']),
      }).map((h) => h.toLowerCase()),
    );
    return {
      user,
      unknown: (text = user) =>
        Array.from(
          new Set(
            machineTokens(text).filter((t) => !handles.has(t.toLowerCase()) && !ENGLISH.has(t.toLowerCase())),
          ),
        ).sort(),
    };
  }

  it('a quoting brief carries no machine token the guard would not refuse in a reply', () => {
    const { user, unknown } = briefAndHandles();
    // The set size is checked against the scan before anything is concluded from it: an empty
    // list of unknowns must mean the scan found tokens and knew them all, never that the scan
    // found nothing.
    expect(machineTokens(user).length).toBeGreaterThan(10);
    expect(unknown()).toEqual([]);
  });

  it("a quote's link in the brief is the customer's, and the link is not read as a leak", () => {
    const { user, unknown } = briefAndHandles({
      held: false,
      specialists: [
        {
          specialist: 'quoting',
          factIds: [],
          calls: [],
          error: null,
          proposal: {
            nextQuestion: null,
            offerCall: false,
            mentionPhotos: false,
            thankForMedia: false,
            ready: true,
            holds: [],
          },
          notes: [{ kind: 'quote_chase', state: 'sent', link: { url: QUOTE_LINK } }],
        },
      ],
    });
    expect(user).toContain(QUOTE_LINK);
    expect(unknown()).toEqual([]);
  });

  it('the composer is told the rule the guard enforces, so a correct turn is possible and not merely a wrong one refused', () => {
    expect(COMPOSER_SYSTEM).toContain(ID_NEVER_WORDS);
    // Not a wording check: "cite the fact id" is the exact instruction that produced the
    // 24 Sep 2026 leak, "cite" read as "say it in the sentence". Keeping those words out of the
    // prompt guards that one historical defect, and a benign rewording never brings them back.
    expect(COMPOSER_SYSTEM).not.toContain('cite the fact id');
    const { user } = briefAndHandles();
    expect(user).toContain('factIds');
    expect(user).not.toMatch(/fact id cited/i);
  });
});
