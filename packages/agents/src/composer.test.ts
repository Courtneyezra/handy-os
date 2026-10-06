/**
 * Contract 3, the composer boundary: the facts written for Ben are not facts the customer may be
 * written from. Ben's notification facts carry the admin price screen and an internal note, and
 * nothing downstream would catch either in a reply, so they are kept out of the composer's prompt
 * and out of the ids it may cite.
 */
import { describe, expect, it } from 'vitest';
import {
  CALL_RECORD_KEY,
  INTERNAL_FACT_KEYS,
  addParty,
  appendTurn,
  ask,
  checkFigure,
  customerVisibleFacts,
  holdItem,
  isInternalFact,
  open,
  recordFact,
  type CaseFile,
  type Party,
  type Proposal,
  type SpecialistReturn,
} from '@handy-os/desk';
import {
  buildComposerUser,
  compose,
  emptySentBack,
  openQuestions,
  owedWords,
  silenceForeseen,
  type ComposeInput,
} from './composer';
import { FakeModelClient } from './models/clients';

/** The keys Ben's record of his own call is written under, each under the call's record. */
const CALL_RECORD_FACT = {
  summary: `${CALL_RECORD_KEY}:summary`,
  actionPoint: `${CALL_RECORD_KEY}:action_point`,
} as const;

function fixture(): CaseFile {
  const r = open({
    identity: {
      ok: true,
      personId: 'p1',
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
      at: '2026-09-11T10:00:00.000Z',
      channel: 'whatsapp',
      kind: 'text',
      body: 'Hi, my kitchen tap is leaking, NG9 2AB',
      media: [],
    },
  });
  if (!r.ok) throw new Error(r.reason);
  recordFact(r.value, {
    key: 'job_type',
    value: 'leaking kitchen tap',
    source: { kind: 'thread', turnId: r.value.turns[0]!.id },
    by: 'scoping',
  });
  recordFact(r.value, {
    key: 'location',
    value: 'NG9 2AB',
    source: { kind: 'thread', turnId: r.value.turns[0]!.id },
    by: 'scoping',
  });
  return r.value;
}

/**
 * A file carrying the facts the desk writes for Ben, as the Quoting lane writes them: what he may
 * want to request before pricing, the ready-to-price notice and a chase, the last two with the admin
 * price screen's link and the notifier's own note.
 */
function fileWithBensFacts(): { file: CaseFile; slug: string } {
  const file = fixture();
  const slug = 'ab12cd34';
  const turnId = file.turns[0]!.id;
  const put = (key: string, value: string) => {
    const r = recordFact(file, { key, value, source: { kind: 'thread', turnId }, by: 'quoting' });
    if (!r.ok) throw new Error(r.reason);
  };
  put('ben_to_request', 'photo (asked once, none sent)');
  put(
    'ben_notified',
    `Quote ready to price: Sam | https://test.local/admin/price/${slug} | recorded, not sent`,
  );
  put(
    'ben_chased',
    `Still waiting on you: Sam | https://test.local/admin/price/${slug} | recorded, not sent`,
  );
  return { file, slug };
}

function composeInput(file: CaseFile): ComposeInput {
  return {
    file,
    party: file.parties[0]!,
    turn: file.turns[0]!,
    route: { turnKind: 'enquiry', subjects: ['scoping'], exceptions: [] },
    specialists: [],
    fixedLines: [],
  };
}

describe('the composer boundary', () => {
  it('never shows the composer a fact written for Ben', async () => {
    const { file, slug } = fileWithBensFacts();
    const internal = file.facts.filter(isInternalFact);
    expect(internal.map((f) => f.key)).toEqual(['ben_to_request', 'ben_notified', 'ben_chased']);
    expect(internal.some((f) => f.value.includes(`/admin/price/${slug}`))).toBe(true);

    const user = buildComposerUser(composeInput(file));
    expect(user).not.toContain('/admin/price/');
    expect(user).not.toContain('recorded, not sent');
    for (const f of internal) {
      expect(user).not.toContain(f.id);
      expect(user).not.toContain(f.key);
    }
    // The customer's own facts are still there.
    expect(user).toContain('leaking kitchen tap');
    expect(customerVisibleFacts(file).length).toBe(file.facts.length - internal.length);
  });

  it("drops a cited fact id that is one of Ben's", async () => {
    const { file } = fileWithBensFacts();
    const bens = file.facts.filter(isInternalFact).map((f) => f.id);
    const mine = customerVisibleFacts(file)[0]!.id;
    const client = new FakeModelClient({
      composer: () => ({
        reply: 'Thanks Sam, Ben will put the quote together and send it over.',
        factIds: [...bens, mine, 'fact_made_up'],
        kbIds: [],
      }),
    });
    const res = await compose(composeInput(file), client);
    expect(res.output?.factIds).toEqual([mine]);
  });

  it('tells the model it is sent to state no unsourced policy and say nothing about a held part (live-r10-1)', async () => {
    // The emitted system prompt is the composer's interface to the model: a key-safe supply
    // question held as no_source was answered "usually it's supplied by the customer".
    const file = fixture();
    const client = new FakeModelClient({ composer: () => ({ reply: '', factIds: [], kbIds: [] }) });
    await compose({ ...composeInput(file), held: true }, client);
    const system = client.calls.find((c) => c.role === 'composer')!.system;
    expect(system).toMatch(
      /who supplies parts or equipment, what is covered, what is extra\. If no fact says it, say nothing about it/,
    );
    expect(system).toMatch(
      /held, say nothing at all about that part: not a softened answer, not "usually", not a hedge/,
    );
  });

  it('keeps every fact written for Ben out of the prompt, key by key', () => {
    // Driven from the list of Ben's own keys: each is recorded as the desk records it, bare and
    // under a label, and none may reach the composer by its id, its link or its note.
    for (const key of INTERNAL_FACT_KEYS.flatMap((k) => [k, `${k}:label`])) {
      const file = fixture();
      file.job.quoteRef = 'ab12cd34';
      const r = recordFact(file, {
        key,
        value: `${key}: Sam | https://test.local/admin/price/ab12cd34 | recorded, not sent`,
        source: { kind: 'thread', turnId: file.turns[0]!.id },
        by: 'quoting',
      });
      if (!r.ok) throw new Error(`${key} was not recorded: ${r.reason}`);
      expect(isInternalFact(r.value), `${key} is not read as one of Ben's`).toBe(true);
      const user = buildComposerUser(composeInput(file));
      expect(user, key).not.toContain(r.value.id);
      expect(user, key).not.toContain('/admin/price/');
      expect(user, key).not.toContain('recorded, not sent');
    }
  });
});

describe("Ben's record of his own call at the composer boundary (`§nets` R9)", () => {
  /** A file carrying a call record whose lines state money figures the thread itself never says. */
  function fileWithCallRecord() {
    const file = fixture();
    const turnId = file.turns[0]!.id;
    const put = (key: string, value: string) => {
      const r = recordFact(file, { key, value, source: { kind: 'thread', turnId }, by: 'call_reader' });
      if (!r.ok) throw new Error(r.reason);
      return r.value;
    };
    const summary = put(CALL_RECORD_FACT.summary, 'Rang to confirm the £85 quote; customer accepted');
    const point = put(CALL_RECORD_FACT.actionPoint, 'Customer to pay the £50 deposit');
    return { file, record: [summary, point] };
  }

  it("shows the composer neither the record's keys, its values nor its fact ids", async () => {
    const { file, record } = fileWithCallRecord();
    const client = new FakeModelClient({ composer: () => ({ reply: '', factIds: [], kbIds: [] }) });
    await compose({ ...composeInput(file), held: true }, client);
    const call = client.calls.find((c) => c.role === 'composer')!;
    for (const text of [call.system, call.user]) {
      expect(text).not.toContain('call_record');
      expect(text).not.toContain('£85');
      expect(text).not.toContain('£50');
      for (const f of record) {
        expect(text).not.toContain(f.id);
        expect(text).not.toContain(f.value);
      }
    }
  });

  it('drops a cited record fact id, and a reply stating its figure still fails the figure guard', async () => {
    const { file, record } = fileWithCallRecord();
    const mine = customerVisibleFacts(file)[0]!.id;
    const reply = 'Thanks Sam, that is £85 as we said on the phone.';
    const client = new FakeModelClient({
      composer: () => ({ reply, factIds: [...record.map((f) => f.id), mine], kbIds: [] }),
    });
    const res = await compose(composeInput(file), client);
    expect(res.output?.factIds).toEqual([mine]);
    const base = {
      file,
      party: file.parties[0]!,
      turn: file.turns[0]!,
      reply,
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      proposedSubject: null,
      liveQuoteRefs: new Set<string>(),
    };
    expect(checkFigure({ ...base, factIds: res.output!.factIds }).result).toBe('fail');
    expect(checkFigure({ ...base, factIds: record.map((f) => f.id) }).result).toBe('fail');
  });
});

describe('the seen test (case study fault B)', () => {
  const photo = (id: string, description: string | null) => ({
    id,
    kind: 'image' as const,
    mime: 'image/jpeg',
    path: null,
    url: null,
    description: description
      ? {
          kind: 'image' as const,
          description,
          confidence: 'high' as const,
          model: 'gemini',
          at: '2026-09-11T10:01:00.000Z',
        }
      : null,
  });

  it('reads a turn whose own photo was not described as not seen, whatever an earlier photo on the file showed', () => {
    const file = fixture();
    file.turns[0]!.media.push(photo('m1', 'A chrome mixer tap over a white sink.'));
    const r = appendTurn(file, {
      at: '2026-09-11T10:05:00.000Z',
      channel: 'whatsapp',
      kind: 'text',
      body: 'and here is the other one',
      media: [photo('m2', null)],
      partyId: 'p1',
      direction: 'inbound',
      runId: null,
      approver: null,
    });
    if (!r.ok) throw new Error(r.reason);
    const user = buildComposerUser({
      ...composeInput(file),
      turn: r.value,
      specialists: [
        {
          specialist: 'scoping',
          factIds: [],
          proposal: {
            nextQuestion: null,
            offerCall: false,
            mentionPhotos: false,
            thankForMedia: true,
            ready: true,
            holds: [],
          },
          calls: [],
          error: null,
        },
      ],
    });
    expect(user).toContain('- thank for media: yes, but it is not seen by you');
  });
});

const ben = { kind: 'human' as const, id: 'ben' };
const row = { kind: 'row' as const, name: 'a line of the quote' };
const lane = (
  specialist: SpecialistReturn['specialist'],
  notes: SpecialistReturn['notes'],
): SpecialistReturn => ({
  specialist,
  factIds: [],
  calls: [],
  error: null,
  notes,
  proposal: {
    nextQuestion: null,
    offerCall: false,
    mentionPhotos: false,
    thankForMedia: false,
    ready: true,
    holds: [],
  },
});
const silent = () => new FakeModelClient({ composer: () => ({ reply: '', factIds: [], kbIds: [] }) });
const turnOf = (file: CaseFile, body: string) => {
  const t = appendTurn(file, {
    partyId: file.parties[0]!.personId,
    direction: 'inbound',
    at: '2026-09-11T10:05:00.000Z',
    channel: 'whatsapp',
    kind: 'text',
    body,
    media: [],
    runId: null,
    approver: null,
  });
  if (!t.ok) throw new Error(t.reason);
  return t.value;
};

describe('an empty reply over a note about a held part (live-r14-1)', () => {
  it('is a meant silence when the held item names the very question the note answers', async () => {
    const file = fixture();
    const turn = turnOf(file, 'No I have not got one yet. Can you bring one?');
    holdItem(file, {
      approver: ben,
      asked: 'can you bring one?',
      reason: 'money beyond a quote line: can you bring one?',
      missing: row,
      exception: 'money',
      turnId: turn.id,
    });
    const res = await compose(
      {
        ...composeInput(file),
        turn,
        held: true,
        specialists: [
          lane('service', [
            {
              kind: 'kb_answer',
              asked: 'Can you bring one?',
              words: 'We bring the fixings.',
              kbId: 'kb-1',
              factId: 'f2',
            },
          ]),
        ],
      },
      silent(),
    );
    expect(res.error ?? null).toBeNull();
    expect(res.output?.reply).toBe('');
  });

  it('owes words over a note that names no question, even beside a held part: which part it is about cannot be told', async () => {
    const file = fixture();
    const turn = turnOf(file, 'No I have not got one yet. Can you bring one?');
    holdItem(file, {
      approver: ben,
      asked: 'can you bring one?',
      reason: 'money: can you bring one?',
      missing: row,
      exception: 'money',
      turnId: turn.id,
    });
    const res = await compose(
      {
        ...composeInput(file),
        turn,
        held: true,
        specialists: [
          lane('quoting', [
            { kind: 'quote_scope_unpriced', scope: ['f1'], notIncluded: [], assumptions: [] },
          ]),
        ],
      },
      silent(),
    );
    expect(res.error).toBe(
      'the composer wrote an empty reply over the quote_scope_unpriced note it was handed',
    );
  });

  it('is still a composer failure when the note is about a part that is not held', async () => {
    const file = fixture();
    const turn = turnOf(file, 'Does it include the tap? And any discount for cash?');
    holdItem(file, {
      approver: ben,
      asked: 'any discount for cash?',
      reason: 'money: any discount for cash?',
      missing: row,
      exception: 'money',
      turnId: turn.id,
    });
    const kb = await compose(
      {
        ...composeInput(file),
        turn,
        held: true,
        specialists: [
          lane('service', [
            {
              kind: 'kb_answer',
              asked: 'does it include the tap?',
              words: 'It does.',
              kbId: 'kb-1',
              factId: 'f2',
            },
          ]),
        ],
      },
      silent(),
    );
    expect(kb.error).toBe('the composer wrote an empty reply over the kb_answer note it was handed');
  });

  it('a hold naming one part of a two-part turn leaves the other part owed, whatever the note is about (R10-2: the two-part turn of 23 Sep 2026)', async () => {
    const file = fixture();
    const turn = turnOf(
      file,
      'is the new tap itself included in the price? and can you do it cheaper for cash?',
    );
    holdItem(file, {
      approver: ben,
      asked: 'can you do it cheaper for cash?',
      reason: 'money beyond a quote line: can you do it cheaper for cash?',
      missing: row,
      exception: 'money',
      turnId: turn.id,
    });
    // A note that names no question (Quoting's scope note) owes words while the tap part stands unheld.
    const scope = await compose(
      {
        ...composeInput(file),
        turn,
        held: true,
        specialists: [
          lane('quoting', [
            { kind: 'quote_scope_unpriced', scope: ['f1'], notIncluded: [], assumptions: [] },
          ]),
        ],
      },
      silent(),
    );
    expect(scope.error).toBe(
      'the composer wrote an empty reply over the quote_scope_unpriced note it was handed',
    );
    // The same note on a turn whose only part is the held one owes nothing: the silence is meant, and no card is raised for it (a3/k3).
    const one = turnOf(file, 'can you bring one?');
    holdItem(file, {
      approver: ben,
      asked: 'can you bring one?',
      reason: 'money beyond a quote line: can you bring one?',
      missing: row,
      exception: 'money',
      turnId: one.id,
    });
    const silentOne = await compose(
      {
        ...composeInput(file),
        turn: one,
        held: true,
        specialists: [
          lane('quoting', [
            { kind: 'quote_scope_unpriced', scope: ['f1'], notIncluded: [], assumptions: [] },
          ]),
        ],
      },
      silent(),
    );
    expect(silentOne.error ?? null).toBeNull();
    expect(silentOne.output?.reply).toBe('');
  });

  it('a hold that names the whole turn holds the whole turn, its words cut to a line or not', async () => {
    const file = fixture();
    const turn = turnOf(
      file,
      "No I haven't got one yet, the old one broke last week. Can you bring one with you?",
    );
    expect(turn.body.length).toBeGreaterThan(80);
    holdItem(file, {
      approver: ben,
      asked: turn.body.slice(0, 80),
      reason: `money: ${turn.body.slice(0, 80)}`,
      missing: row,
      exception: 'money',
      turnId: turn.id,
    });
    const res = await compose(
      {
        ...composeInput(file),
        turn,
        held: true,
        specialists: [
          lane('service', [
            {
              kind: 'kb_answer',
              asked: turn.body.slice(0, 80),
              words: 'We bring one.',
              kbId: 'kb-1',
              factId: 'f2',
            },
          ]),
        ],
      },
      silent(),
    );
    expect(res.error ?? null).toBeNull();
    expect(res.output?.reply).toBe('');
  });

  it('does not count a part held on an earlier turn as covering this one', async () => {
    const file = fixture();
    holdItem(file, {
      approver: ben,
      asked: 'can you bring one?',
      reason: 'money: can you bring one?',
      missing: row,
      exception: 'money',
      turnId: file.turns[0]!.id,
    });
    const turn = turnOf(file, 'No I have not got one yet. Can you bring one?');
    const res = await compose(
      {
        ...composeInput(file),
        turn,
        held: true,
        specialists: [
          lane('service', [
            {
              kind: 'kb_answer',
              asked: 'can you bring one?',
              words: 'We bring one.',
              kbId: 'kb-1',
              factId: 'f2',
            },
          ]),
        ],
      },
      silent(),
    );
    expect(res.error).toBe('the composer wrote an empty reply over the kb_answer note it was handed');
  });
});

/**
 * The golden journey of 30 Sep 2026: eight of its nine silent turns ended with the composer's empty
 * reply while it held something it could say. The brief opened by telling it to reply with nothing
 * wherever a part was held, and the notes below handed it the booked date or the quote's figure, so
 * it wrote nothing. Each case here is one of those turns, as the desk built it.
 */
describe("the brief names what is still the composer's to say, so an empty reply is never read over it", () => {
  const rule = { kind: 'rule' as const, name: "answers 21, 156: a change to a booked date is Ben's" };
  const EMPTY_IF_NOTHING_ELSE = 'if nothing else needs an answer, the reply is empty';
  const dateNotes: SpecialistReturn['notes'] = [
    { kind: 'booked_date', words: '10 October 2026', factId: 'f9' },
    { kind: 'date_change_held' },
  ];

  it('a held change of date still owes the booked date Scheduling handed over (stage 8, three trials)', async () => {
    const file = fixture();
    const turn = turnOf(
      file,
      "Thanks for that. Actually, something's come up that week – would it be possible to move it to the following week instead?",
    );
    holdItem(file, {
      approver: ben,
      asked: 'would it be possible to move it to the following week instead?',
      reason: 'date_change: move it',
      missing: rule,
      exception: 'date_change',
      turnId: turn.id,
    });
    const input: ComposeInput = {
      ...composeInput(file),
      turn,
      held: true,
      specialists: [lane('scheduling', dateNotes)],
    };
    const user = buildComposerUser(input);
    expect(user).toContain(
      'held for a person, who will answer it themselves: "would it be possible to move it to the following week instead?"',
    );
    expect(user).toContain(
      'Still yours to say on this turn: what the notes from scheduling give you to say, the booked date. So this reply is not empty',
    );
    expect(user).not.toContain(EMPTY_IF_NOTHING_ELSE);
    const res = await compose(input, silent());
    expect(res.error).toBe('the composer wrote an empty reply over the booked_date note it was handed');
    expect(emptySentBack(res, input)).toBe(
      'your reply was empty, and what the notes from scheduling give you to say, the booked date is still yours to say on this turn: write it, and nothing about the held part',
    );
  });

  it('owes that date even where the change is all the turn asks, and not where something else holds the same words', async () => {
    const file = fixture();
    const turn = turnOf(file, 'Can we move it to the week after?');
    holdItem(file, {
      approver: ben,
      asked: 'Can we move it to the week after?',
      reason: 'date_change: move it',
      missing: rule,
      exception: 'date_change',
      turnId: turn.id,
    });
    const input: ComposeInput = {
      ...composeInput(file),
      turn,
      held: true,
      specialists: [lane('scheduling', dateNotes)],
    };
    expect(owedWords(input)).toBe('the booked_date note it was handed');
    expect(silenceForeseen(input)).toBe(false);
    expect(buildComposerUser(input)).not.toContain(EMPTY_IF_NOTHING_ELSE);
    // A question no row answers, held on the same words: held beats sourced, the turn is wholly held and the silence is meant.
    holdItem(file, {
      approver: ben,
      asked: 'Can we move it to the week after?',
      reason: 'no_source: can we move it',
      missing: row,
      exception: 'no_source',
      turnId: turn.id,
    });
    expect(owedWords(input)).toBeNull();
    expect(silenceForeseen(input)).toBe(true);
    expect(buildComposerUser(input)).toContain(EMPTY_IF_NOTHING_ELSE);
    expect((await compose(input, silent())).error ?? null).toBeNull();
  });

  it("a lane's answer to a question it names is owed beside a hold that stores the whole turn (stage 6, the payment question)", async () => {
    const file = fixture();
    const turn = turnOf(file, 'cheers, looks good. how do you want payment? do you take card?');
    holdItem(file, {
      approver: ben,
      asked: turn.body,
      reason: `acceptance in chat: the customer said yes to the quote (${turn.body})`,
      missing: row,
      exception: null,
      turnId: turn.id,
    });
    const notes: SpecialistReturn['notes'] = [
      {
        kind: 'kb_answer',
        asked: 'how do you want payment? do you take card?',
        words: 'You can pay by card or bank transfer once the job is done.',
        kbId: 'kb-pay',
        factId: 'f2',
      },
    ];
    const input: ComposeInput = {
      ...composeInput(file),
      turn,
      held: true,
      specialists: [lane('service', notes)],
    };
    const user = buildComposerUser(input);
    // Only the part nothing answers is named as held; the two the row answers are not.
    expect(user).toContain(
      'who will answer it themselves: "cheers, looks good.". Say nothing about the held part',
    );
    expect(user).toContain(
      'Still yours to say on this turn: what the notes from service give you to say, the answer to "how do you want payment? do you take card?". So this reply is not empty',
    );
    expect((await compose(input, silent())).error).toBe(
      'the composer wrote an empty reply over the kb_answer note it was handed',
    );
  });

  it("a question nothing holds is named as still the composer's to answer, and an empty reply over it goes back (5.3, the price asked second)", async () => {
    const file = fixture();
    const turn = turnOf(file, 'What does that include, and how much is that line?');
    holdItem(file, {
      approver: ben,
      asked: 'What does that include,',
      reason: 'no_source: What does that include,',
      missing: row,
      exception: 'no_source',
      turnId: turn.id,
    });
    const figures: SpecialistReturn['notes'] = [
      { kind: 'quote_figures', figures: [{ label: 'Replace kitchen tap', factId: 'f3' }], asked: [] },
    ];
    const input: ComposeInput = {
      ...composeInput(file),
      turn,
      held: true,
      specialists: [lane('quoting', figures)],
    };
    expect(openQuestions(input)).toEqual(['how much is that line?']);
    const user = buildComposerUser(input);
    expect(user).toContain(
      'Still yours to answer on this turn: "how much is that line?". Answer it from the facts and the notes below',
    );
    expect(user).not.toContain(EMPTY_IF_NOTHING_ELSE);
    // Nothing was handed that names what to say, so the reply is not a failed call: the desk sends it back, and holds the question if it stays empty.
    const res = await compose(input, silent());
    expect(res.error ?? null).toBeNull();
    expect(emptySentBack(res, input)).toMatch(
      /^your reply was empty, and nothing holds "how much is that line\?": answer it from the facts and the notes above/,
    );
    // Where Quoting read which line they asked about, the figure itself is what is owed.
    const asked: ComposeInput = {
      ...input,
      specialists: [
        lane('quoting', [
          {
            kind: 'quote_figures',
            figures: [{ label: 'Replace kitchen tap', factId: 'f3' }],
            asked: ['Replace kitchen tap'],
          },
        ]),
      ],
    };
    expect(buildComposerUser(asked)).toContain(
      'Still yours to say on this turn: what the notes from quoting give you to say, the figure they asked about (Replace kitchen tap)',
    );
    expect((await compose(asked, silent())).error).toBe(
      'the composer wrote an empty reply over the quote_figures note it was handed',
    );
  });

  it("a turn whose every part is held, with nothing handed to say, is sent back with nothing: the silence is the hold's", async () => {
    const file = fixture();
    const turn = turnOf(file, 'Do I need to be in when you come? And how do I pay you afterwards?');
    holdItem(file, {
      approver: ben,
      asked: 'Do I need to be in when you come?',
      reason: 'no_source: do I need to be in',
      missing: row,
      exception: 'no_source',
      turnId: turn.id,
    });
    holdItem(file, {
      approver: ben,
      asked: 'how do I pay you afterwards?',
      reason: 'no_source: how do I pay',
      missing: row,
      exception: 'no_source',
      turnId: turn.id,
    });
    const input: ComposeInput = {
      ...composeInput(file),
      turn,
      held: true,
      specialists: [
        lane('service', [
          { kind: 'no_source', asked: 'do I need to be in when you come' },
          { kind: 'no_source', asked: 'how do I pay you afterwards' },
        ]),
      ],
    };
    expect(openQuestions(input)).toEqual([]);
    expect(silenceForeseen(input)).toBe(true);
    expect(buildComposerUser(input)).toContain(EMPTY_IF_NOTHING_ELSE);
    const res = await compose(input, silent());
    expect(res.output?.reply).toBe('');
    expect(emptySentBack(res, input)).toBeNull();
  });
});

describe('the brief the composer is given: the greeting and the sign-off', () => {
  const proposal = (over: Partial<Proposal>): SpecialistReturn => ({
    specialist: 'scoping',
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
      ...over,
    },
  });
  const withProposal = (
    file: CaseFile,
    over: Partial<Proposal>,
    turnKind: ComposeInput['route']['turnKind'] = 'answer',
  ): ComposeInput => ({
    ...composeInput(file),
    route: { turnKind, subjects: ['scoping'], exceptions: [] },
    specialists: [proposal(over)],
    now: new Date('2026-09-11T10:01:00.000Z'),
  });
  const SIGN_OFF = /end your last bubble with the sign-off/;

  it('asks a closing wrap-up to end its last bubble with the sign-off, and a question or an acknowledgement for none', () => {
    const file = fixture();
    expect(buildComposerUser(withProposal(file, {}))).toMatch(SIGN_OFF);
    const question = buildComposerUser(
      withProposal(file, { ready: false, nextQuestion: { subject: 'media', unknowns: [] } }),
    );
    expect(question).not.toMatch(SIGN_OFF);
    expect(question).toMatch(/no sign-off/);
    const ack = buildComposerUser(withProposal(file, {}, 'acknowledgement'));
    expect(ack).not.toMatch(SIGN_OFF);
    expect(ack).toMatch(/no sign-off/);
  });

  it("holds a question turn to two bubbles, the photo mention inside the question's bubble", () => {
    const question = buildComposerUser(
      withProposal(fixture(), {
        ready: false,
        mentionPhotos: true,
        nextQuestion: { subject: 'job', unknowns: ['tap supplied'] },
      }),
    );
    expect(question).toMatch(
      /at most two bubbles and about 230 characters, any photo mention inside the question's bubble/,
    );
    const several = buildComposerUser(
      withProposal(fixture(), {
        ready: false,
        nextQuestion: { subject: 'job', unknowns: ['tap supplied', 'access under the sink'] },
      }),
    );
    expect(several).toMatch(
      /ask one question about the job: only one of these, the one that matters most, and leave the rest for later turns: tap supplied; access under the sink/,
    );
  });

  it('tells a wrap-up after the photo mention not to ask for a photo again, so the ask ledger does not refuse it', () => {
    const file = fixture();
    const asked = ask(file, 'media');
    if (!asked.ok) throw new Error(asked.reason);
    const wrapUp = buildComposerUser(withProposal(file, {}));
    expect(wrapUp).toMatch(/this turn: wrap up/);
    expect(wrapUp).toMatch(/Do not ask for a photo or video in this reply, or say one would help/);
    expect(wrapUp).not.toMatch(/Do not mention a photo/);
    // Before any mention the brief leaves photos to the proposal.
    expect(buildComposerUser(withProposal(fixture(), {}))).not.toMatch(/Do not ask for a photo/);
  });

  it('does not ask a retry after "said again" to wrap up or sign off', () => {
    const user = buildComposerUser({
      ...withProposal(fixture(), {}),
      failures: ['said again: you have already said "x"'],
      saidAgain: true,
    });
    expect(user).not.toMatch(SIGN_OFF);
    expect(user).not.toMatch(/this turn: wrap up/);
    expect(user).toMatch(/no sign-off/);
  });

  it('greets on the first message to this party, never twice, and leaves the greeting to the sender on email', () => {
    const file = fixture();
    expect(buildComposerUser(composeInput(file))).toMatch(/greet them once/);
    expect(buildComposerUser({ ...composeInput(file), channel: 'email' })).not.toMatch(/Greeting:/);

    const reply = appendTurn(file, {
      at: '2026-09-11T10:00:30.000Z',
      channel: 'whatsapp',
      direction: 'outbound',
      partyId: 'p1',
      kind: 'text',
      body: 'Hi Sam, thanks for that.',
      media: [],
      runId: 'run_1',
      approver: 'agent.comms_v2',
    });
    if (!reply.ok) throw new Error(reply.reason);
    expect(buildComposerUser(composeInput(file))).toMatch(/no greeting: start with the substance/);

    // A second party on the file has had nothing from us yet, so their first reply greets them.
    const tenant: Party = {
      ...file.parties[0]!,
      personId: 'p2',
      name: 'Jo',
      canonical: 'phone:+447700900943' as Party['canonical'],
      channels: [{ kind: 'whatsapp', address: '+447700900943', lastInboundAt: '2026-09-11T10:00:40.000Z' }],
    };
    const added = addParty(file, tenant);
    if (!added.ok) throw new Error(added.reason);
    const turn = appendTurn(file, {
      at: '2026-09-11T10:00:40.000Z',
      channel: 'whatsapp',
      direction: 'inbound',
      partyId: 'p2',
      kind: 'text',
      body: 'Hi, I am the tenant',
      media: [],
      runId: null,
      approver: null,
    });
    if (!turn.ok) throw new Error(turn.reason);
    expect(buildComposerUser({ ...composeInput(file), party: tenant, turn: turn.value })).toMatch(
      /greet them once/,
    );
  });
});

describe("each sentence's source (`§drift` row 107)", () => {
  it('keeps only the facts the composer was shown under each sentence, and the reply-wide lists carry every id the sentences do', async () => {
    const file = fixture();
    const fact = recordFact(file, {
      key: 'job_type',
      value: 'leaking tap',
      source: { kind: 'thread', turnId: file.turns[0]!.id },
      by: 'scoping',
    });
    if (!fact.ok) throw new Error(fact.reason);
    const mine = fact.value.id;
    const reply = 'A leaking tap, got it.';
    const client = new FakeModelClient({
      composer: () => ({
        reply,
        factIds: [],
        kbIds: [],
        sources: [{ sentence: reply, factIds: [mine, 'fact_made_up'], kbIds: ['kb-hours'] }],
      }),
    });
    const res = await compose(composeInput(file), client);
    expect(res.output?.sources).toEqual([{ sentence: reply, factIds: [mine], kbIds: ['kb-hours'] }]);
    expect(res.output?.factIds).toEqual([mine]);
    expect(res.output?.kbIds).toEqual(['kb-hours']);
  });
  it('a scripted reply that names no sources parses with none, which lets no priced sentence through', async () => {
    const file = fixture();
    const client = new FakeModelClient({
      composer: () => ({ reply: 'A leaking tap, got it.', factIds: [], kbIds: [] }),
    });
    const res = await compose(composeInput(file), client);
    expect(res.output?.sources).toEqual([]);
  });
  it('the prompt it sends the model tells it the per-sentence rule the guards enforce', async () => {
    const client = new FakeModelClient({ composer: () => ({ reply: '', factIds: [], kbIds: [] }) });
    await compose(composeInput(fixture()), client);
    const system = client.calls.find((c) => c.role === 'composer')!.system;
    expect(system).toMatch(/A figure or a date is checked against the facts listed under its own sentence/);
    expect(system).toMatch(/sources \(one entry for each sentence/);
  });
});
