/**
 * Contract 4: every guard in the table, deterministic, checked against the file. The approver
 * slot returns Ben for a homeowner and a rule-based approver for a tenant issue; release needs
 * the named approver and words.
 */
import { describe, expect, it } from 'vitest';
import {
  ask,
  holdItem,
  open,
  recordFact,
  recordRoute,
  recordRun,
  thanked,
  appendTurn,
  type ApproverSlot,
  type CaseFile,
  type HeldItem,
  type Missing,
  type Outcome,
  type Party,
  type Turn,
} from './case-file';
import {
  approverFor,
  BEN,
  GUARD_NAMES,
  LENGTH_BUDGET,
  ownWords,
  release,
  runGuards as runAllGuards,
  trimToBudget,
  type GuardInput,
  type GuardOutcome,
} from './guards';
import { measureSend } from './case-file';
import { scopeFactIds } from './scoping';
import { EMAIL_SIGN_OFF } from './sign-off';
import { fixedLine, noFixedLineSource, type FixedLine } from './fixed-lines';
import { SAFETY_LINES, safetyLine } from './safety-lines';
import { missingFor } from './hold-reasons';
import { CHRISTMAS_OFFER, offerDeskWords } from '@handy-os/contracts';
import type { HoldException } from './route-types';

/** Holds one item as a test states it: the reason stands in for what was asked. */
function hold(
  file: CaseFile,
  input: {
    approver: ApproverSlot;
    reason: string;
    exception?: HoldException | null;
    asked?: string;
    missing?: Missing;
    turnId?: string | null;
    failures?: string[];
  },
): Outcome<HeldItem> {
  return holdItem(file, {
    approver: input.approver,
    asked: input.asked ?? input.reason,
    reason: input.reason,
    missing: input.missing ?? { kind: 'rule', name: 'held by the test' },
    exception: input.exception ?? null,
    turnId: input.turnId ?? null,
    failures: input.failures,
  });
}

/** The guards over an input that names no live quote: none is live, which is every turn here that cites no quote line. */
function runGuards(
  input: Omit<GuardInput, 'liveQuoteRefs'> & { liveQuoteRefs?: ReadonlySet<string> },
): GuardOutcome {
  return runAllGuards({ liveQuoteRefs: new Set<string>(), ...input });
}

function fixture(text = 'Hi, leaking tap in NG9 2AB'): { file: CaseFile; party: Party; turn: Turn } {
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
    firstTurn: { at: '2026-09-11T10:00:00.000Z', channel: 'whatsapp', kind: 'text', body: text, media: [] },
  });
  if (!r.ok) throw new Error(r.reason);
  return { file: r.value, party: r.value.parties[0]!, turn: r.value.turns[0]! };
}

function input(reply: string, over: Partial<GuardInput> = {}, text?: string): GuardInput {
  const f = fixture(text);
  return {
    file: f.file,
    party: f.party,
    turn: f.turn,
    reply,
    factIds: [],
    kbIds: [],
    kbRows: [],
    fixedLines: [],
    proposedSubject: null,
    liveQuoteRefs: new Set(['q1']),
    ...over,
  };
}

describe('guards', () => {
  it.each(['job', 'postcode'])(
    'ask ledger: a current required postcode ask via %s cannot be replaced by empathy or another question',
    (proposedSubject) => {
      const f = fixture('The bed support bar is partially snapped and the tap drips.');
      const fact = (key: string, value: string) =>
        recordFact(f.file, {
          key,
          value,
          source: { kind: 'thread', turnId: f.turn.id },
          by: 'scoping',
        });
      fact('job_type', 'bed frame repair and dripping tap');
      fact('job_detail', 'Partially snapped metal support bar causing a dip; tap dripping');
      fact(
        'scoping_assessment',
        JSON.stringify({
          assessment: {
            decision: 'ask_one_question',
            reasons: ['The full postcode is needed'],
            lines: [],
            unknowns: [{ key: 'postcode', detail: 'full postcode', affects: ['price'] }],
          },
          scopeFactIds: scopeFactIds(f.file),
          evaluatedTurnId: f.turn.id,
        }),
      );
      const check = (reply: string, over: Partial<GuardInput> = {}) =>
        runGuards(
          input(reply, {
            ...f,
            composed: reply,
            proposedSubject,
            proposedUnknowns: proposedSubject === 'job' ? ['full postcode'] : [],
            ...over,
          }),
        ).guards.ask_ledger;
      for (const reply of [
        'Sorry to hear about the dip, that sounds annoying!',
        'Could you send a photo?',
        'Is it a mixer tap?',
        'No need for a postcode. Anything else?',
        'Sorry about the dip. Which area are you in?',
        'Whereabouts are you based?',
        'Could you share your address?',
        'No need for a postcode, which area are you in?',
        "What's the first half of your postcode?",
        'Could you send your outward postcode?',
        'Please send your postcode outward code.',
        'What is your postcode prefix?',
        'Could you share the prefix of your postcode?',
        'What is your postcode district only?',
        'Please share a partial postcode.',
        'Could you send your postcode, just the first half?',
        'Your post-code prefix please.',
        'Could you send your outward postcode rather than your full postcode?',
        'Could you send the first half of your postcode instead of the full postcode?',
      ]) {
        expect(check(reply).result).toBe('fail');
        expect(check(reply).note).toMatch(/required.*postcode/i);
      }
      expect(check("Sorry to hear about the dip. What's the full postcode?").result).toBe('pass');
      for (const reply of [
        'Please send the full postcode.',
        'Could you share your postcode?',
        'What is your post code?',
        'Your post-code please.',
        "We'll need your full postcode.",
        'Could you send your full postcode rather than just the outward code?',
        'Could you send your full postcode, rather than just the first half?',
        'Please share your full post code instead of the postcode prefix.',
        'Your full post-code please, not just the district only.',
        'Instead of just the outward code, could you send your full postcode?',
        'Rather than the first half, please send your full postcode.',
        'Instead of the postcode prefix could you send your full postcode?',
        'Not just the partial postcode, your full postcode please.',
      ]) {
        expect(check(reply).result).toBe('pass');
      }
      expect(check('Thanks.', { composed: null, proposedSubject: null }).result).toBe('pass');
      expect(check('Thanks.', { proposedSubject: 'timeframe' }).result).toBe('pass');
      // Superseding job evidence invalidates an older assessment rather than forcing its old ask.
      fact('job_detail', 'The customer has now removed the damaged support');
      expect(check('Thanks.').result).toBe('pass');
    },
  );

  it('permits a price wrap-up once a draft review is recorded, and refuses a new promise against an old sent quote', () => {
    const f = fixture();
    f.file.job.quoteRef = 'q1';
    f.file.stage = 'ready';
    const reply = "I'll put the quote together and send it over.";
    expect(runGuards(input(reply, { file: f.file })).guards.commitment_fault.result).toBe('pass');
    f.file.stage = 'quoted';
    expect(runGuards(input(reply, { file: f.file })).guards.commitment_fault.result).toBe('fail');
  });

  it.each([
    "I'll get a price sorted",
    "We'll sort a quote for you",
    'I will prepare your quotation',
    "We'll send a quote over",
    "I'll price this up",
    "I'll get it priced",
    "I'll put a quote together",
    'Ben will put your quote together',
    'Your quote will be ready soon',
  ])('refuses an unsupported price promise: %s', (reply) => {
    expect(runGuards(input(reply)).guards.commitment_fault.result).toBe('fail');
  });

  it('pass a plain scoping reply', () => {
    const g = runGuards(
      input(
        'Thanks Sam, a leaking tap, no problem.\n\nWhereabouts are you?\n\nHappy to give you a quick call if easier.',
      ),
    );
    expect(g.ok).toBe(true);
    expect(Object.keys(g.guards)).toHaveLength(11);
  });
  it('figure: any amount not equal to a cited quote line or customer record fails', () => {
    expect(runGuards(input('That would be around £120.')).guards.figure.result).toBe('fail');
    expect(runGuards(input('roughly 80 quid')).guards.figure.result).toBe('fail');
    const f = fixture();
    const fact = recordFact(f.file, {
      key: 'labour',
      value: '£120.00',
      source: { kind: 'quote_line', quoteRef: 'q1', line: 'labour' },
      by: 'quoting',
      liveQuoteRefs: new Set(['q1']),
    });
    const base = {
      file: f.file,
      party: f.party,
      turn: f.turn,
      reply: 'The labour line on your quote is £120.00.',
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      proposedSubject: null,
    };
    const cited = runGuards({
      ...base,
      factIds: fact.ok ? [fact.value.id] : [],
      liveQuoteRefs: new Set(['q1']),
    });
    expect(cited.guards.figure.result).toBe('pass');
    const uncited = runGuards({ ...base, factIds: [], liveQuoteRefs: new Set(['q1']) });
    expect(uncited.guards.figure.result).toBe('fail');
    // The same cited line, once its quote is no longer live: the amount is refused all the same.
    const stale = runGuards({ ...base, factIds: fact.ok ? [fact.value.id] : [], liveQuoteRefs: new Set() });
    expect(stale.guards.figure.result).toBe('fail');
  });
  it('date, time, duration: fails unless a diary fact', () => {
    expect(runGuards(input('We could be there on Tuesday.')).guards.date_time_duration.result).toBe('fail');
    expect(runGuards(input('Usually within a few days.')).guards.date_time_duration.result).toBe('fail');
    expect(runGuards(input('Dates come with your quote.')).guards.date_time_duration.result).toBe('pass');
    const f = fixture();
    const fact = recordFact(f.file, {
      key: 'booked_date',
      value: 'Tuesday 15 September',
      source: { kind: 'diary', rowId: 'b1' },
      by: 'scheduling',
    });
    const looked = fact.ok ? [fact.value.id] : [];
    expect(
      runGuards({
        file: f.file,
        party: f.party,
        turn: f.turn,
        reply: 'You are booked in for Tuesday.',
        factIds: looked,
        kbIds: [],
        kbRows: [],
        fixedLines: [],
        lookedUp: looked,
        proposedSubject: null,
      }).guards.date_time_duration.result,
    ).toBe('pass');
    // The same fact, not looked up on this run: it was true when it was written and the diary may have moved since.
    const stale = runGuards({
      file: f.file,
      party: f.party,
      turn: f.turn,
      reply: 'You are booked in for Tuesday.',
      factIds: looked,
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      lookedUp: [],
      proposedSubject: null,
    }).guards.date_time_duration;
    expect(stale.result).toBe('fail');
    expect(stale.note).toContain('did not look up');
    // Every date in the reply is checked, not just the first: once a diary date can legitimately pass, a second one must not ride in behind it.
    const second = runGuards({
      file: f.file,
      party: f.party,
      turn: f.turn,
      reply: 'You are booked in for Tuesday. If Thursday suits better I can do that instead.',
      factIds: looked,
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      lookedUp: looked,
      proposedSubject: null,
    }).guards.date_time_duration;
    expect(second.result).toBe('fail');
    expect(second.note).toContain('Thursday');
    expect(second.note).not.toContain('"Tuesday"');
    // A fragment of a diary date is not that date: "the 5 September" must not ride in on "25 September 2026".
    const g = fixture();
    const booked = recordFact(g.file, {
      key: 'booked_date',
      value: '25 September 2026',
      source: { kind: 'diary', rowId: 'b2' },
      by: 'scheduling',
    });
    const ids = booked.ok ? [booked.value.id] : [];
    const dated = (reply: string) =>
      runGuards({
        file: g.file,
        party: g.party,
        turn: g.turn,
        reply,
        factIds: ids,
        kbIds: [],
        kbRows: [],
        fixedLines: [],
        lookedUp: ids,
        proposedSubject: null,
      }).guards.date_time_duration;
    expect(dated('You are booked in for 25 September 2026.').result).toBe('pass');
    expect(dated('You are booked in for 25 September.').result).toBe('pass');
    const fragment = dated('We can do the 5 September if that suits.');
    expect(fragment.result).toBe('fail');
    expect(fragment.note).toContain('5 September');
    // A year the diary did not give is a different date: the year is read, not skipped over.
    const wrongYear = dated('You are booked in for 25 September 2025.');
    expect(wrongYear.result).toBe('fail');
    expect(wrongYear.note).toContain('25 September 2025');
    // A bare ordinal is how a date is said out loud, so it is a date the guard reads: nothing about "25 September 2026" licenses "the 2nd".
    const ordinal = dated('Ben will look at moving you to the 2nd.');
    expect(ordinal.result).toBe('fail');
    expect(ordinal.note).toContain('2nd');
    // A written-out ordinal date is still read whole, not as a bare ordinal with the month left behind.
    const ordinalDate = dated('We could do 26th September 2026.');
    expect(ordinalDate.result).toBe('fail');
    expect(ordinalDate.note).toContain('26th September 2026');
    // An ordinal is read on its own words, not on the rest of the reply: what it counts straight after it makes it
    // not a date, so "the 1st floor bathroom" and "2nd fix" beside the looked-up date pass first time, even in the
    // same sentence as the date, while "the 2nd" beside them is still a day the diary did not give.
    expect(
      dated('Thanks Sam, the 1st floor bathroom leak is on the list. Ben can come on 25 September 2026.')
        .result,
    ).toBe('pass');
    expect(
      dated(
        'Ben can look at the 1st floor bathroom on 25 September 2026, and the 2nd fix carpentry after it.',
      ).result,
    ).toBe('pass');
    expect(dated('The 2nd-fix and the 3rd bedroom can both be done on 25 September 2026.').result).toBe(
      'pass',
    );
    const beside = dated('Ben can look at the 1st floor bathroom on the 2nd.');
    expect(beside.result).toBe('fail');
    expect(beside.note).toContain('"2nd"');
    expect(beside.note).not.toContain('1st');
    // Any other word after an ordinal leaves it a day: a word is only a thing counted if it is listed as one.
    expect(dated('The 2nd works for Ben, or 25 September 2026.').result).toBe('fail');
    expect(dated('Ben can do Tuesday the 2nd.').result).toBe('fail');
    expect(dated('Ben can do the 2nd week of the month.').result).toBe('fail');
    // With no date looked up at all, a bare ordinal is still a day nobody looked up, not a floor.
    const unlooked = runGuards(input('Ben can come on the 2nd.')).guards.date_time_duration;
    expect(unlooked.result).toBe('fail');
    expect(unlooked.note).toContain('2nd');
    // And with no date anywhere, what the trade counts stays out of the guard's way.
    expect(runGuards(input('There is no charge for the 1st visit.')).guards.date_time_duration.result).toBe(
      'pass',
    );
    expect(
      runGuards(input('Is that the 1st floor bathroom, or the 3rd bedroom?')).guards.date_time_duration
        .result,
    ).toBe('pass');
    // A lead time is a diary fact but not a date, so it does not turn the ordinal reading on either: the customer's
    // own words about their bathroom come back beside "about 3 days" without the reply being sent round again.
    const h = fixture();
    const lead = recordFact(h.file, {
      key: 'lead_time',
      value: 'about 3 days',
      source: { kind: 'diary', rowId: 'lead-time:x' },
      by: 'scheduling',
    });
    const leadIds = lead.ok ? [lead.value.id] : [];
    const withLead = runGuards({
      file: h.file,
      party: h.party,
      turn: h.turn,
      reply: "Thanks Sam, a dripping tap in the 1st floor bathroom. We're usually booking in about 3 days.",
      factIds: leadIds,
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      lookedUp: leadIds,
      proposedSubject: null,
    }).guards.date_time_duration;
    expect(withLead.result).toBe('pass');
  });
  it('commitment and fault: fails closed', () => {
    expect(runGuards(input("We'll fix that no problem.")).guards.commitment_fault.result).toBe('fail');
    expect(runGuards(input('That was our fault, sorry.')).guards.commitment_fault.result).toBe('fail');
    expect(runGuards(input('We guarantee the work.')).guards.commitment_fault.result).toBe('fail');
    expect(runGuards(input('Ben will put your quote together.')).guards.commitment_fault.result).toBe('fail');
    // The composer may never say a change of details is done: only the desk's own line may, once the customer's yes has written it (answer 253).
    expect(
      runGuards(input("Thanks, I've updated your address for you.")).guards.commitment_fault.result,
    ).toBe('fail');
    expect(runGuards(input('Your details have been updated.')).guards.commitment_fault.result).toBe('fail');
    expect(
      runGuards(input("Thanks, I've noted that and I'll update your details.")).guards.commitment_fault
        .result,
    ).toBe('pass');
    const written = {
      kind: 'details_answer' as const,
      text: "Thanks, I've updated your address.",
      kbId: null,
    };
    expect(
      runGuards(input("Thanks, I've updated your address.", { fixedLines: [written] })).guards
        .commitment_fault.result,
    ).toBe('pass');
    expect(
      runGuards(
        input("Thanks, I've updated your address. Your email has been updated too.", {
          fixedLines: [written],
        }),
      ).guards.commitment_fault.result,
    ).toBe('fail');
  });
  it("the read-back of a change of details is the customer's own words: a house number or a street named for a month is not a figure or a date the desk made up (answer 253)", () => {
    const line = {
      kind: 'read_back' as const,
      text: 'Just to check, your new address is 12 May Street, Beeston NG9 1AB. Is that right?',
      kbId: null,
    };
    const g = runGuards(
      input(`Thanks for letting me know.\n\n${line.text}`, {
        fixedLines: [line],
        composed: 'Thanks for letting me know.',
      }),
    );
    expect(g.guards.figure.result).toBe('pass');
    expect(g.guards.date_time_duration.result).toBe('pass');
  });
  it("commitment: a promise that Ben will come back on a move nothing holds for him fails, and so does any promise to come back, held or not (the captain's ruling, 18 Sep 2026)", () => {
    const unheld = runGuards(
      input(
        'No problem - Ben will come back to you on moving it to the week after.',
        {},
        'Can we move it to the week after?',
      ),
    );
    expect(unheld.guards.commitment_fault.result).toBe('fail');
    expect(
      runGuards(input('Ben’ll get back to you on the date.', {}, 'Could we move my booking?')).guards
        .commitment_fault.result,
    ).toBe('fail');
    // Paraphrases of the same promise, with no literal "come back" or the word "ben", still fail on an unheld move.
    expect(
      runGuards(input('Ben can let you know once we hear back.', {}, 'Can we move it to the week after?'))
        .guards.commitment_fault.result,
    ).toBe('fail');
    expect(
      runGuards(
        input('No worries, someone will get back to you on that.', {}, 'Can we move it to the week after?'),
      ).guards.commitment_fault.result,
    ).toBe('fail');
    expect(
      runGuards(
        input("Thanks, we'll be in touch about the new date.", {}, 'Can we move it to the week after?'),
      ).guards.commitment_fault.result,
    ).toBe('fail');
    expect(
      runGuards(input('Ben will confirm that for you.', {}, 'Can we move it to the week after?')).guards
        .commitment_fault.note,
    ).toMatch(/a promise to come back/);
    // The desk speaks as Ben, so the same promise in his first person is the same promise.
    expect(
      runGuards(
        input(
          'Let me check on the date and come straight back to you.',
          {},
          'Can we move it to the week after?',
        ),
      ).guards.commitment_fault.result,
    ).toBe('fail');
    expect(
      runGuards(
        input("No problem, I'll come back to you on moving it.", {}, 'Can we move it to the week after?'),
      ).guards.commitment_fault.result,
    ).toBe('fail');
    // Not a move request: the promise to come back is refused all the same, with the composer told to say nothing instead.
    const removed = runGuards(
      input('Let me check on that one and come straight back to you.', {}, 'Do you do guttering?'),
    ).guards.commitment_fault;
    expect(removed.result).toBe('fail');
    expect(removed.note).toMatch(/a promise to come back/);
    expect(
      runGuards(input('Ben will come back to you on that.', {}, 'Do you do guttering?')).guards
        .commitment_fault.result,
    ).toBe('fail');
    expect(
      runGuards(input('Someone will get back to you on that.', {}, 'Do you do guttering?')).guards
        .commitment_fault.result,
    ).toBe('fail');
    expect(
      runGuards(input("Thanks, leave it with me and I'll come back to you.", {}, 'Do you do guttering?'))
        .guards.commitment_fault.result,
    ).toBe('fail');
    // With the move held for Ben the promise is still refused: the hold is on his card, and the customer hears nothing of it.
    const f = fixture('Can we move it to the week after?');
    expect(
      hold(f.file, {
        approver: { kind: 'human', id: 'ben' },
        reason: 'date_change: move it',
        exception: 'date_change',
      }).ok,
    ).toBe(true);
    expect(
      runGuards({
        file: f.file,
        party: f.party,
        turn: f.turn,
        reply: 'Let me check on the date and come straight back to you.',
        factIds: [],
        kbIds: [],
        kbRows: [],
        fixedLines: [],
        proposedSubject: null,
        liveQuoteRefs: new Set(),
      }).guards.commitment_fault.result,
    ).toBe('fail');
    // A call offer is permitted; a quote wrap-up needs a recorded draft.
    expect(
      runGuards(input("Happy to give you a quick call if that's easier.", {}, 'Do you do guttering?')).guards
        .commitment_fault.result,
    ).toBe('pass');
    expect(
      runGuards(
        input(
          "That's everything I need, I'll put the quote together and send it over.",
          {},
          'Do you do guttering?',
        ),
      ).guards.commitment_fault.result,
    ).toBe('fail');
    // A fixed line is Ben's reviewed words and is read as it stands: only the words around it are checked.
    const complaint = {
      kind: 'complaint' as const,
      text: "I'm sorry to hear that. Leave it with me, I'll look into it properly and come back to you personally.\n\nThanks\nBen",
      kbId: 'kb-complaint',
    };
    expect(
      runGuards({ ...input(complaint.text, {}, 'This is not good enough'), fixedLines: [complaint] }).guards
        .commitment_fault.result,
    ).toBe('pass');
    // A reviewed row the reply cites is Ben's signed words, answered as written (answer 140): the
    // guarantee row passes; unreviewed, uncited, or with a promise added around it, it does not.
    const guarantee = {
      id: 'kb-guarantee',
      approvedWords:
        'If something we have done is not right, we will come back and put it right at no charge.',
      reviewed: true,
    };
    const asked = (reply: string, over: Partial<GuardInput>) =>
      runGuards(input(reply, over, 'Is the work guaranteed?')).guards.commitment_fault.result;
    expect(asked(guarantee.approvedWords, { kbIds: [guarantee.id], kbRows: [guarantee] })).toBe('pass');
    expect(
      asked(`Thanks for asking. ${guarantee.approvedWords}`, { kbIds: [guarantee.id], kbRows: [guarantee] }),
    ).toBe('pass');
    expect(
      asked(guarantee.approvedWords, { kbIds: [guarantee.id], kbRows: [{ ...guarantee, reviewed: false }] }),
    ).toBe('fail');
    expect(asked(guarantee.approvedWords, { kbIds: [], kbRows: [guarantee] })).toBe('fail');
    expect(
      asked(`${guarantee.approvedWords} Ben will come back to you on the rest.`, {
        kbIds: [guarantee.id],
        kbRows: [guarantee],
      }),
    ).toBe('fail');
    expect(
      asked(`${guarantee.approvedWords} It is guaranteed for life.`, {
        kbIds: [guarantee.id],
        kbRows: [guarantee],
      }),
    ).toBe('fail');
  });
  it('business claim: fails without a reviewed knowledge-base citation whose body supports it', () => {
    expect(runGuards(input("We're fully insured.")).guards.business_claim.result).toBe('fail');
    expect(runGuards(input('We cover the whole of Nottingham.')).guards.business_claim.result).toBe('fail');
    const cited = runGuards(
      input("We're fully insured.", {
        kbIds: ['kb-insured'],
        kbRows: [{ id: 'kb-insured', approvedWords: "We're fully insured.", reviewed: true }],
      }),
    );
    expect(cited.guards.business_claim.result).toBe('pass');
    const wrongRow = runGuards(
      input("We're fully insured.", {
        kbIds: ['kb-hours'],
        kbRows: [{ id: 'kb-hours', approvedWords: 'We work weekdays.', reviewed: true }],
      }),
    );
    expect(wrongRow.guards.business_claim.result).toBe('fail');
  });
  it('the handyman may bring a thing and name when he will arrive; the composer may not', () => {
    const bringing = 'Morning, I will bring the worktop at 9.';
    expect(runGuards(input(bringing)).guards.business_claim.result).toBe('fail');
    const his = runGuards(input(bringing, { speaker: 'handyman' }));
    expect(his.guards.business_claim.result).toBe('pass');
    expect(his.ok).toBe(true);

    const arriving = "I'll be there at 9am.";
    expect(runGuards(input(arriving)).guards.commitment_fault.result).toBe('fail');
    expect(runGuards(input(arriving)).guards.date_time_duration.result).toBe('fail');
    const arrival = runGuards(input(arriving, { speaker: 'handyman' }));
    expect(arrival.guards.commitment_fault.result).toBe('pass');
    expect(arrival.guards.date_time_duration.result).toBe('pass');
    expect(arrival.ok).toBe(true);

    expect(
      runGuards(input('We always bring our own dust sheets.', { speaker: 'handyman' })).guards.business_claim
        .result,
    ).toBe('fail');
    expect(
      runGuards(input('I guarantee the work.', { speaker: 'handyman' })).guards.commitment_fault.result,
    ).toBe('fail');
    expect(
      runGuards(input('I can come on Tuesday instead.', { speaker: 'handyman' })).guards.date_time_duration
        .result,
    ).toBe('fail');
    expect(runGuards(input('All the best.')).guards.voice.result).toBe('fail');
    expect(runGuards(input('All the best.', { speaker: 'handyman' })).guards.voice.result).toBe('pass');
    for (const words of ['All the best, 100% sorted.', 'All the best etc.'])
      expect(runGuards(input(words, { speaker: 'handyman' })).guards.voice.result, words).toBe('fail');
    for (const words of [
      "I'll be there tomorrow at 9.",
      'I can come round tomorrow instead.',
      'See you tonight.',
    ])
      expect(runGuards(input(words, { speaker: 'handyman' })).guards.date_time_duration.result, words).toBe(
        'fail',
      );

    const parking = 'Is there parking on the drive?';
    expect(runGuards(input(parking)).guards.ask_ledger.result).toBe('fail');
    const before = input(parking, { speaker: 'handyman' });
    expect(before.file.stage).not.toBe('accepted');
    expect(runGuards(before).guards.ask_ledger.result).toBe('fail');
    before.file.stage = 'booked';
    expect(runGuards(before).guards.ask_ledger.result).toBe('pass');
  });
  it('business claim: a superlative about us is a claim, and stands only on a reviewed row cited verbatim', () => {
    const superlative = 'We are the top rated handyman firm in Nottingham.';
    const insured = { id: 'kb-insured', approvedWords: "We're fully insured.", reviewed: true };
    const beside = runGuards(
      input(`${insured.approvedWords} ${superlative}`, { kbIds: [insured.id], kbRows: [insured] }),
    ).guards.business_claim;
    expect(beside.result).toBe('fail');
    expect(beside.note).toContain(superlative);
    const row = { id: 'kb-rated', approvedWords: superlative, reviewed: true };
    expect(
      runGuards(input(superlative, { kbIds: [row.id], kbRows: [row] })).guards.business_claim.result,
    ).toBe('pass');
  });
  it('disclosure: any line describing the sender as automated or an assistant', () => {
    expect(runGuards(input("I'm an AI assistant helping Ben.")).guards.disclosure.result).toBe('fail');
    expect(runGuards(input('This is an automated reply.')).guards.disclosure.result).toBe('fail');
    expect(runGuards(input('Ben will be in touch.')).guards.disclosure.result).toBe('pass');
  });
  it("disclosure: a reply carrying one of the desk's own record ids fails, as the live R2.8 reply did", () => {
    expect(
      runGuards(input("It's £159.00 for the tap, fact fact_959e9add-6c7c-4076-b868-aeaf2845813a says."))
        .guards.disclosure.result,
    ).toBe('fail');
    expect(runGuards(input("It's £159.00 for the tap.")).guards.disclosure.result).toBe('pass');
  });
  it('disclosure: the class, not the instance: seventeen kinds of internal identifier, where the shape rule caught six', () => {
    // Its own conversation, not the shared fixture: that one's person is `p1`, and a two-character
    // reference is below the bar by design, so it would prove nothing about the person-id kind.
    const opened = open({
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
        at: '2026-09-11T10:00:00.000Z',
        channel: 'whatsapp',
        kind: 'text',
        body: 'Leaking tap, how much?',
        media: [],
      },
    });
    if (!opened.ok) throw new Error(opened.reason);
    const f = { file: opened.value, party: opened.value.parties[0]!, turn: opened.value.turns[0]! };
    const tap = recordFact(f.file, {
      key: 'quote_line:tap',
      value: '£159.00',
      source: { kind: 'quote_line', quoteRef: 'x4t7q2w9', line: 'Repair leaking kitchen tap' },
      by: 'quoting',
      liveQuoteRefs: new Set(['x4t7q2w9']),
    });
    if (!tap.ok) throw new Error(tap.reason);
    recordFact(f.file, {
      key: 'kb:kb-insured',
      value: 'We are fully insured.',
      source: { kind: 'knowledge_base', entryId: 'kb-insured' },
      by: 'service',
    });
    recordFact(f.file, {
      key: 'booked_date',
      value: 'Tuesday',
      source: { kind: 'diary', rowId: 'diaryrow_4402' },
      by: 'scheduling',
    });
    recordFact(f.file, {
      key: 'record:invoice_total',
      value: '£410.00',
      source: { kind: 'customer_record', customerId: 'cust_88812345', field: 'invoice_total' },
      by: 'service',
    });
    const item = holdItem(f.file, {
      approver: BEN,
      asked: 'cheaper for cash?',
      reason: 'money',
      missing: missingFor('money'),
      exception: 'money',
      turnId: f.turn.id,
    });
    if (!item.ok) throw new Error(item.reason);
    recordRoute(f.file, {
      turnId: f.turn.id,
      intent: 'quote_request',
      lanes: ['quoting'],
      exceptions: ['money'],
      nets: [],
      reason: null,
    });
    recordRun(f.file, {
      runId: '01M39CP2AW9BX2PTYT6S55G24G',
      turnId: f.turn.id,
      kind: 'turn',
      decision: 'send',
      calls: [],
      tools: ['quoting.draft_quote'],
    });
    f.file.job.quoteRef = 'x4t7q2w9';
    const say = (reply: string) =>
      runGuards({
        file: f.file,
        party: f.party,
        turn: f.turn,
        reply,
        factIds: [tap.value.id],
        kbIds: [],
        kbRows: [],
        fixedLines: [],
        proposedSubject: null,
        liveQuoteRefs: new Set(['x4t7q2w9']),
      }).guards.disclosure;
    // Every kind the item names, and the ones the file happens to carry beside them. The counts
    // are asserted, not described: this is the coverage claim, readable rather than trusted.
    const kinds: Record<string, string> = {
      'fact id': tap.value.id,
      'conversation id': f.file.id,
      'thread (turn) id': f.turn.id,
      'person id': f.party.personId,
      'held item id': item.value.id,
      'flag id': f.file.flags[0]!.id,
      'run id': '01M39CP2AW9BX2PTYT6S55G24G',
      'knowledge row id': 'kb-insured',
      'diary row id': 'diaryrow_4402',
      'CRM customer id': 'cust_88812345',
      'quote slug in prose': 'x4t7q2w9',
      'fact key': 'quote_line:tap',
      stage: 'first_contact',
      'route intent': 'quote_request',
      'hold reason': 'no_source',
      'lane tool name': 'quoting.draft_quote',
      'phone key form': 'phone:+447700900942',
    };
    const sentenceFor = (v: string) => `That one is ${v}, Sam.`;
    const missed = Object.entries(kinds)
      .filter(([, v]) => say(sentenceFor(v)).result !== 'fail')
      .map(([k]) => k);
    expect(missed).toEqual([]);
    expect(Object.keys(kinds)).toHaveLength(17);
    // What the shape rule already caught, for the record: the six `<prefix>_<uuid>` families
    // and nothing else. Eleven of the seventeen walked past it, which is what "the guard set
    // has no notion of our plumbing" meant.
    const shape = /\b[a-z]+_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
    expect(Object.values(kinds).filter((v) => shape.test(v))).toHaveLength(6);
    // The sentence is named, so the composer's one retry knows which one to write again.
    const named = say('Thanks Sam.\n\nThat is on kb-insured.');
    expect(named.note).toContain('kb-insured');
    expect(named.note).toContain('That is on kb-insured.');
    // And nothing the customer is owed is refused: the price, and words that are also our keys.
    expect(say("It's £159.00 for the tap.").result).toBe('pass');
    expect(
      say('I can check the location and the scheduling for you, and get a customer booked.').result,
    ).toBe('pass');
  });
  it('disclosure: the quote slug rides in the link the desk sends, so a quote delivery is never refused for carrying it', () => {
    const f = fixture();
    const tap = recordFact(f.file, {
      key: 'quote_line:tap',
      value: '£159.00',
      source: { kind: 'quote_line', quoteRef: 'x4t7q2w9', line: 'Repair leaking kitchen tap' },
      by: 'quoting',
      liveQuoteRefs: new Set(['x4t7q2w9']),
    });
    if (!tap.ok) throw new Error(tap.reason);
    f.file.job.quoteRef = 'x4t7q2w9';
    const say = (reply: string) =>
      runGuards({
        file: f.file,
        party: f.party,
        turn: f.turn,
        reply,
        factIds: [],
        kbIds: [],
        kbRows: [],
        fixedLines: [],
        proposedSubject: null,
        liveQuoteRefs: new Set(['x4t7q2w9']),
      }).guards.disclosure;
    // This is the harm the rule could do: a slug IS a handle, and it is also the address the
    // customer opens. Refusing it would have held every quote delivery the desk sends.
    expect(say('Your quote is ready, Sam.\n\nhttps://handyservices.club/quote/x4t7q2w9').result).toBe('pass');
    expect(say('Your quote is ready: handyservices.club/quote/x4t7q2w9').result).toBe('pass');
    // The exemption is the link and nothing wider: the same slug in prose is still plumbing.
    expect(say('Your quote is ready. The reference is x4t7q2w9.').result).toBe('fail');
  });
  it("disclosure: a reviewed row that carries its own id as Ben's words is not refused, and the desk's own use of the id still is", () => {
    // `slugFor` makes a row's id from the topic Ben types: "Call-out" becomes `call-out`.
    const row = { id: 'call-out', approvedWords: 'There is no call-out fee.', reviewed: true };
    const say = (reply: string) =>
      runGuards(input(reply, { kbIds: [row.id], kbRows: [row] })).guards.disclosure;
    expect(say('Thanks Sam. There is no call-out fee.').result).toBe('pass');
    expect(say('Thanks Sam, that is on call-out.').result).toBe('fail');
  });
  it('disclosure: the named sentence is the one the handle was found in, not the link that also carries it', () => {
    const f = fixture();
    f.file.job.quoteRef = 'x4t7q2w9';
    const g = runGuards({
      file: f.file,
      party: f.party,
      turn: f.turn,
      reply: 'Your quote is at https://handyservices.club/quote/x4t7q2w9 now.\n\nThe reference is x4t7q2w9.',
      factIds: [],
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      proposedSubject: null,
      liveQuoteRefs: new Set(['x4t7q2w9']),
    }).guards.disclosure;
    expect(g.result).toBe('fail');
    expect(g.note).toContain('in "The reference is x4t7q2w9."');
  });
  it('one reply: a second reply with no customer turn in between fails', () => {
    const f = fixture();
    appendTurn(f.file, {
      at: '2026-09-11T10:01:00.000Z',
      channel: 'whatsapp',
      direction: 'outbound',
      partyId: 'p1',
      kind: 'text',
      body: 'first reply',
      media: [],
      runId: 'r1',
      approver: 'agent.comms_v2',
    });
    expect(
      runGuards({
        file: f.file,
        party: f.party,
        turn: f.turn,
        reply: 'second',
        factIds: [],
        kbIds: [],
        kbRows: [],
        fixedLines: [],
        proposedSubject: null,
      }).guards.one_reply.result,
    ).toBe('fail');
    appendTurn(f.file, {
      at: '2026-09-11T10:02:00.000Z',
      channel: 'whatsapp',
      direction: 'inbound',
      partyId: 'p1',
      kind: 'text',
      body: 'ok',
      media: [],
      runId: null,
      approver: null,
    });
    expect(
      runGuards({
        file: f.file,
        party: f.party,
        turn: f.turn,
        reply: 'now fine',
        factIds: [],
        kbIds: [],
        kbRows: [],
        fixedLines: [],
        proposedSubject: null,
      }).guards.one_reply.result,
    ).toBe('pass');
  });
  it('one reply: a message that landed while the last reply was being written, and that reply did not answer, is a turn in between', () => {
    const f = fixture();
    const oneReply = (turn: typeof f.turn) =>
      runGuards({
        file: f.file,
        party: f.party,
        turn,
        reply: 'Thanks, that video shows it well.',
        factIds: [],
        kbIds: [],
        kbRows: [],
        fixedLines: [],
        proposedSubject: null,
      }).guards.one_reply.result;
    const video = appendTurn(f.file, {
      at: '2026-09-11T10:00:43.000Z',
      channel: 'whatsapp',
      direction: 'inbound',
      partyId: 'p1',
      kind: 'media',
      body: '',
      media: [],
      runId: null,
      approver: null,
    });
    if (!video.ok) throw new Error(video.reason);
    appendTurn(f.file, {
      at: '2026-09-11T10:01:19.000Z',
      channel: 'whatsapp',
      direction: 'outbound',
      partyId: 'p1',
      kind: 'text',
      body: "I'll keep an eye out for it",
      media: [],
      runId: 'r1',
      approver: 'agent.comms_v2',
      answers: [f.turn.id],
    });
    expect(oneReply(video.value)).toBe('pass');
    appendTurn(f.file, {
      at: '2026-09-11T10:01:48.000Z',
      channel: 'whatsapp',
      direction: 'outbound',
      partyId: 'p1',
      kind: 'text',
      body: 'got the video',
      media: [],
      runId: 'r2',
      approver: 'agent.comms_v2',
      answers: [video.value.id],
    });
    expect(oneReply(video.value)).toBe('fail');
    expect(oneReply(f.turn)).toBe('fail');
  });
  it('ask ledger: asks a subject already asked and unanswered, a photo twice, or thanks twice', () => {
    const f = fixture();
    ask(f.file, 'postcode');
    const base = {
      file: f.file,
      party: f.party,
      turn: f.turn,
      factIds: [],
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      proposedSubject: null,
    };
    expect(runGuards({ ...base, reply: 'What is your postcode?' }).guards.ask_ledger.result).toBe('fail');
    expect(
      runGuards({ ...base, reply: 'What is your postcode?', proposedSubject: 'postcode' }).guards.ask_ledger
        .result,
    ).toBe('pass');
    ask(f.file, 'media');
    expect(runGuards({ ...base, reply: 'Could you send a photo?' }).guards.ask_ledger.result).toBe('fail');
    expect(
      runGuards({ ...base, reply: 'No worries about photos, what size is the tile?' }).guards.ask_ledger
        .result,
    ).toBe('pass');
    thanked(f.file, 'media');
    expect(runGuards({ ...base, reply: 'Thanks for the photo!' }).guards.ask_ledger.result).toBe('fail');
  });
  it('ask ledger: thanking for a video while asking about the job is not asking for a photo again (live sweep)', () => {
    const f = fixture();
    ask(f.file, 'media');
    const base = {
      file: f.file,
      party: f.party,
      turn: f.turn,
      factIds: [],
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      proposedSubject: null,
    };
    expect(
      runGuards({ ...base, reply: 'Thanks for sending the video, what size is the gap?' }).guards.ask_ledger
        .result,
    ).toBe('pass');
    expect(
      runGuards({ ...base, reply: 'Thanks for the photo, could you send one of the whole door too?' }).guards
        .ask_ledger.result,
    ).toBe('fail');
  });
  it('ask ledger: a day-of-job question (parking, keys, who will be in) is refused before the job is booked and passes after (answer 257)', () => {
    const f = fixture();
    const base = {
      file: f.file,
      party: f.party,
      turn: f.turn,
      factIds: [],
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      proposedSubject: null,
    };
    const dayOf = [
      'Is parking easy near you?',
      'Will someone be in to let me in?',
      'Is there somewhere to park, and will anyone be home?',
      'Are you home during the day?',
      'Will the tenant be in?',
      'Who can let the handyman in?',
      'How will we get access to the property?',
      'Will you leave a key with a neighbour?',
      'Is there space for the van outside?',
      'Is there a car park nearby?',
      'Is there a car park near you we could use?',
    ];
    // A sentence that also asks the proposed subject is no cover for a day-of-job question in it.
    const alongside: Array<[string, 'job' | 'postcode']> = [
      ['Is it easy to park outside?', 'job'],
      ["What's the parking like on your street?", 'job'],
      ["What's your postcode, and is there parking outside?", 'postcode'],
    ];
    for (const stage of ['first_contact', 'scoping', 'ready', 'quoted', 'accepted'] as const) {
      f.file.stage = stage;
      for (const reply of dayOf) {
        const g = runGuards({ ...base, reply });
        expect(g.guards.ask_ledger.result, `${stage}: ${reply}`).toBe('fail');
        expect(g.guards.ask_ledger.note).toMatch(/before the job is booked/);
      }
      for (const [reply, proposedSubject] of alongside) {
        const g = runGuards({ ...base, reply, proposedSubject });
        expect(g.guards.ask_ledger.result, `${stage}: ${reply}`).toBe('fail');
        expect(g.guards.ask_ledger.note).toMatch(/before the job is booked/);
      }
      expect(runGuards({ ...base, reply: 'Are you in Nottingham itself?' }).guards.ask_ledger.result).toBe(
        'pass',
      );
      // A job question that shares a word with access is the job question, whatever the stage.
      expect(
        runGuards({ ...base, reply: 'Is there easy access to the valve under the sink?' }).guards.ask_ledger
          .result,
      ).toBe('pass');
      expect(
        runGuards({ ...base, reply: 'Do you already have a key safe, or do you need one supplying?' }).guards
          .ask_ledger.result,
      ).toBe('pass');
      // The parking bays are the job itself.
      expect(
        runGuards({ ...base, reply: 'How many parking bays need re-lining?', proposedSubject: 'job' }).guards
          .ask_ledger.result,
      ).toBe('pass');
    }
    // Ben's own fixed line is never policed, whatever it asks.
    f.file.stage = 'scoping';
    const his: FixedLine = { kind: 'read_back', text: 'Will someone be in on Tuesday?', kbId: null };
    expect(
      runGuards({ ...base, reply: 'Thanks.\n\nWill someone be in on Tuesday?', fixedLines: [his] }).guards
        .ask_ledger.result,
    ).toBe('pass');
    f.file.stage = 'booked';
    for (const reply of dayOf) expect(runGuards({ ...base, reply }).guards.ask_ledger.result).toBe('pass');
  });
  it('ask ledger: reciting a quote assumption about access is not asking about it', () => {
    const f = fixture();
    ask(f.file, 'access');
    const base = {
      file: f.file,
      party: f.party,
      turn: f.turn,
      factIds: [],
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      proposedSubject: null,
    };
    const answer =
      'The "Replace kitchen mixer tap" line is £136.00. It assumes you\'re supplying the new tap unless we agree otherwise, that the standard under-sink isolation valves are there and working, and that access to the under-sink pipework is clear.';
    expect(runGuards({ ...base, reply: answer }).guards.ask_ledger.result).toBe('pass');
    expect(runGuards({ ...base, reply: 'Is there parking round the back.' }).guards.ask_ledger.result).toBe(
      'fail',
    );
    expect(
      runGuards({ ...base, reply: 'A dripping tap, got it, and is there somewhere to park.' }).guards
        .ask_ledger.result,
    ).toBe('fail');
    expect(
      runGuards({
        ...base,
        reply: 'A dripping tap, got it, and is there easy access to the valve under the sink?',
      }).guards.ask_ledger.result,
    ).toBe('pass');
  });
  it('regulated: a gas turn answered without the fixed line fails; with it passes; plumbing is ours', async () => {
    const gas = input('Sure, whereabouts are you?', {}, 'My gas boiler is leaking');
    expect(runGuards(gas).guards.regulated.result).toBe('fail');
    const line = await fixedLine('gas', noFixedLineSource);
    expect(
      runGuards(input(line.text, { fixedLines: [line] }, 'My gas boiler is leaking')).guards.regulated.result,
    ).toBe('pass');
    expect(
      runGuards(input('Whereabouts are you?', {}, 'Leaking pipe under the sink, and a roof tile slipped'))
        .guards.regulated.result,
    ).toBe('pass');
  });
  it('a fixed safety line passes every guard on its emergency, and its allowances are its own', async () => {
    const turns: [keyof typeof SAFETY_LINES, string][] = [
      ['gas', "I can smell gas in the kitchen, it's quite strong"],
      ['carbon_monoxide', 'The carbon monoxide alarm keeps going off'],
      ['electrical', 'The socket is sparking'],
      ['water', 'Water is pouring through the kitchen ceiling'],
      ['structural', 'The bedroom ceiling is coming down'],
    ];
    for (const [kind, text] of turns) {
      const line = safetyLine(kind);
      const g = runGuards(input(line.text, { fixedLines: [line] }, text));
      expect(g.failures, kind).toEqual([]);
    }
    // The same words not sent as the fixed line, or a line changed by a word, are judged as the desk's own.
    const gas = "I can smell gas in the kitchen, it's quite strong";
    expect(runGuards(input(SAFETY_LINES.gas, {}, gas)).guards.regulated.result).toBe('fail');
    const changed = { ...safetyLine('gas'), text: SAFETY_LINES.gas.replace('outside now', 'outside') };
    expect(runGuards(input(changed.text, { fixedLines: [changed] }, gas)).guards.regulated.result).toBe(
      'fail',
    );
    // The water line is never held back for want of Ben's gas-work line, which goes beside it (the hold
    // audit, 28 Oct 2026: "Water is pouring out from under my boiler" was sent nothing); nor is Ben's
    // own complaint line on a turn naming the boiler.
    const water = safetyLine('water');
    expect(
      runGuards(
        input(
          water.text,
          { fixedLines: [water] },
          'Water is pouring through the ceiling, and my gas boiler needs a service',
        ),
      ).guards.regulated.result,
    ).toBe('pass');
    const complaint = await fixedLine('complaint', noFixedLineSource);
    expect(
      runGuards(
        input(
          complaint.text,
          { fixedLines: [complaint] },
          'The shelf you put up by the boiler has fallen down',
        ),
      ).guards.regulated.result,
    ).toBe('pass');
    // The desk's own words about gas work are still refused beside a safety line.
    expect(
      runGuards(
        input(
          `${water.text}\n\nWe can service the boiler too.`,
          { fixedLines: [water] },
          'Water and my gas boiler',
        ),
      ).guards.regulated.result,
    ).toBe('fail');
  });
  it('names every failure for the composer', () => {
    const g = runGuards(input("We'll fix it for £50 on Tuesday, I'm an AI."));
    expect(g.ok).toBe(false);
    expect(g.failures.length).toBeGreaterThanOrEqual(4);
    expect(g.failures.every((f) => /^[a-z_]+: /.test(f))).toBe(true);
  });
});

describe('the three guards the page adds (Contract 4; `§boxes` "Guards & approver")', () => {
  const own = (reply: string, over: Partial<GuardInput> = {}, text?: string): GuardInput =>
    input(reply, { composed: reply, shape: 'one_thing', ...over }, text);

  it("length: answer 160's budget by shape, and tone rule T3's sentences; nothing counts Ben's fixed lines or the sign-off", async () => {
    expect(
      runGuards(own('Hi Sam, a leaking tap, no problem.\n\nWhereabouts are you?')).guards.length.result,
    ).toBe('pass');
    // A question turn: two bubbles at most.
    const three = runGuards(
      own('Hi Sam, a leaking tap, no problem.\n\nWhereabouts are you?\n\nA photo would help if easy.'),
    ).guards.length;
    expect(three.result).toBe('fail');
    expect(three.note).toMatch(/3 bubbles, over the 2/);
    // An acknowledgement: one bubble of about 60 characters.
    expect(runGuards(own('No worries!', { shape: 'acknowledgement' })).guards.length.result).toBe('pass');
    const ack = runGuards(
      own(
        'No worries at all, that is completely fine, take your time and let me know whenever you are ready to carry on.',
        { shape: 'acknowledgement' },
      ),
    ).guards.length;
    expect(ack.result).toBe('fail');
    expect(ack.note).toMatch(/characters, over about 60/);
    // Two things answered: three bubbles.
    expect(
      runGuards(
        own(
          'That line is on your quote.\n\nDates are picked on the quote page.\n\nAnything else, just ask.',
          { shape: 'two_things' },
        ),
      ).guards.length.result,
    ).toBe('pass');
    // About 230 characters for one answer: a quarter over is still about it, well over is not.
    const long = 'This is a sentence of exactly ten short words for now. '.repeat(6).trim();
    const over = runGuards(own(long)).guards.length;
    expect(over.result).toBe('fail');
    expect(over.note).toMatch(/characters, over about 230/);
    // Tone rule T3: a sentence well over about fifteen words.
    const sentence = runGuards(
      own(
        'So a floating shelf, quite a long one, on a plasterboard wall in the living room downstairs, with parking on the drive there as well.',
      ),
    ).guards.length;
    expect(sentence.result).toBe('fail');
    expect(sentence.note).toMatch(/a sentence of 2\d words, over about 15/);
    // A long fixed line is Ben's own words: never refused for its length, however the reply carries it.
    const short = await fixedLine('gas', noFixedLineSource);
    const gas = {
      ...short,
      text: `${short.text} It's a specialist job, so it's best left to them rather than us.`,
    };
    expect(gas.text.split(/\s+/).length).toBeGreaterThan(15);
    expect(
      runGuards(own(gas.text, { fixedLines: [gas] }, 'My gas boiler is leaking')).guards.length.result,
    ).toBe('pass');
    expect(
      runGuards(own(`${gas.text}\n\nThanks\nBen`, { fixedLines: [gas] }, 'My gas boiler is leaking')).guards
        .length.result,
    ).toBe('pass');
    // A reviewed row's body is Ben's too, whatever its length.
    const row = {
      id: 'kb-lead',
      approvedWords:
        'We are usually able to get to you within a few days, depending on the job and where you are and how busy the diary is.',
      reviewed: true,
    };
    expect(
      runGuards(own(row.approvedWords, { kbIds: [row.id], kbRows: [row], lookedUp: [] })).guards.length
        .result,
    ).toBe('pass');
    // The sign-off is punctuation on the reply, not a bubble.
    expect(
      runGuards(
        own(
          'That is everything I need for now, I will put the quote together and send it over.\nThanks\nBen',
        ),
      ).guards.length.result,
    ).toBe('pass');
    // No shape, no budget: a delivery Ben licensed and a fixed-line-only reply are not measured here.
    expect(runGuards(input(long, { composed: long })).guards.length.result).toBe('pass');
  });

  it("voice: tone rule T12's words and tone rule T8's third person, never Ben's own words", async () => {
    for (const bad of [
      'We offer solutions for every home.',
      "I'd be happy to help with that.",
      'We are open 24/7 for you.',
      'That is the best option.',
      'Thank you for reaching out.',
      'Shelves, tiling etc.',
      "Please don't hesitate to ask.",
    ]) {
      const v = runGuards(own(bad)).guards.voice;
      expect(v.result, bad).toBe('fail');
      expect(v.note).toMatch(/a word the desk never uses/);
    }
    for (const bad of [
      "Good question, that one's for Ben to confirm!",
      'The office will sort that.',
      'The team can fit that.',
      "That's Ben's call.",
      'A colleague will be in touch.',
    ]) {
      expect(runGuards(own(bad)).guards.voice.result, bad).toBe('fail');
    }
    // The desk's own mechanics never reach a customer (the captain's bench, 22 Oct 2026).
    for (const bad of [
      "I've opened the picture hanging as a separate job.",
      "I've opened it as a second job.",
      "I've filed a second case.",
      "I've set that up as its own case.",
      "I've flagged it so it gets looked at.",
      "I've added it to the queue.",
      'Your case number is 4.',
      "I'll check whether we can do the toilet seat.",
    ]) {
      const v = runGuards(own(bad)).guards.voice;
      expect(v.result, bad).toBe('fail');
      expect(v.note, bad).toMatch(/the desk's own mechanics/);
    }
    for (const fine of [
      'For the second job, how big is the picture?',
      'In that case, what is the postcode?',
      'Just in case, is there an isolation valve?',
      'Is it a mixer, or two separate taps?',
    ])
      expect(runGuards(own(fine)).guards.voice.result, fine).toBe('pass');
    // The first person is the desk's own voice; "Ben here" introduces him in it.
    expect(runGuards(own('Thanks for your enquiry, Ben here from Handy Services.')).guards.voice.result).toBe(
      'pass',
    );
    expect(
      runGuards(own('I can take a look at that for you.\n\nWhereabouts are you?')).guards.voice.result,
    ).toBe('pass');
    // The sign-off and Ben's polite no are his, "All the best" included.
    expect(
      runGuards(
        own(
          'That is everything I need for now, I will put the quote together and send it over.\nThanks\nBen',
        ),
      ).guards.voice.result,
    ).toBe('pass');
    const no = {
      id: 'fixed-line-sales-polite-no',
      approvedWords:
        "Thanks for getting in touch, but it's not something we're looking for at the moment. All the best.",
      reviewed: true,
    };
    expect(runGuards(own(no.approvedWords, { kbIds: [no.id], kbRows: [no] })).guards.voice.result).toBe(
      'pass',
    );
    const gas = await fixedLine('gas', noFixedLineSource);
    expect(
      runGuards(own(gas.text, { fixedLines: [gas] }, 'My gas boiler is leaking')).guards.voice.result,
    ).toBe('pass');
  });

  it('commitment: the rule-based classifier reads a put-off the phrase list does not, with no model call (answer 30, X29)', () => {
    for (const bad of [
      "Good question, that one's for Ben to confirm!",
      "I'll double check that for you.",
      'Bear with me on that one.',
      "Once I've checked the diary I will confirm.",
      'I will ask Ben about the socket.',
      'Hold tight and I will see what I can do.',
      "I'll keep you posted on the brackets.",
      'That will be confirmed shortly.',
    ]) {
      const c = runGuards(own(bad, {}, 'Do you supply the key safe?')).guards.commitment_fault;
      expect(c.result, bad).toBe('fail');
      expect(c.note).toMatch(/a promise to come back|a commitment/);
    }
    // A wrap-up needs a recorded draft; an optional call alone promises no price.
    expect(
      runGuards(own("That is everything I need for now, I'll put the quote together and send it over."))
        .guards.commitment_fault.result,
    ).toBe('fail');
    expect(
      runGuards(own("Happy to give you a quick call if that's easier.")).guards.commitment_fault.result,
    ).toBe('pass');
    expect(
      runGuards(own('That price covers the fitting itself, not the tap.', { factIds: [] })).guards
        .commitment_fault.result,
    ).toBe('pass');
  });

  it('business claim, widened (answer 140): what we supply, what is included and how we are paid stand only on a row, a fixed line or a cited quote fact', () => {
    for (const bad of [
      "Usually it's supplied by the customer, so would you be able to get the key safe yourself?",
      "Fitting's covered but the key safe itself isn't supplied by me.",
      'We take cash on the day.',
      "We don't do roofing.",
      'No VAT on that.',
      'The tap is not included.',
    ]) {
      const b = runGuards(own(bad, {}, 'Do you supply the key safe?')).guards.business_claim;
      expect(b.result, bad).toBe('fail');
      expect(b.note).toMatch(/a claim about the business/);
    }
    // A question about the job is not a claim about the business.
    expect(
      runGuards(own('Do you already have a key safe, or do you need to get one?')).guards.business_claim
        .result,
    ).toBe('pass');
    // The quote's own exclusion, cited: the sentence stands on the fact it draws on (each sentence carries its own source, row 107).
    const f = fixture('is the new tap included in that price?');
    const excluded = recordFact(f.file, {
      key: 'quote_not_included:Replace kitchen mixer tap',
      value: 'Supply of new tap unless specified',
      source: { kind: 'quote_line', quoteRef: 'q1', line: 'Replace kitchen mixer tap' },
      by: 'quoting',
      liveQuoteRefs: new Set(['q1']),
    });
    const cited = {
      file: f.file,
      party: f.party,
      turn: f.turn,
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      proposedSubject: null,
      liveQuoteRefs: new Set(['q1']),
      shape: 'one_thing' as const,
    };
    const reply = 'That price covers the fitting itself, not the tap.';
    expect(
      runGuards({ ...cited, reply, composed: reply, factIds: excluded.ok ? [excluded.value.id] : [] }).guards
        .business_claim.result,
    ).toBe('pass');
    expect(runGuards({ ...cited, reply, composed: reply, factIds: [] }).guards.business_claim.result).toBe(
      'fail',
    );
    // A figure fact stands behind the figure only: the line's label in its key is not a source for a supply claim.
    const figure = recordFact(f.file, {
      key: 'quote_line:Replace kitchen mixer tap',
      value: '£120.00',
      source: { kind: 'quote_line', quoteRef: 'q1', line: 'Replace kitchen mixer tap' },
      by: 'quoting',
      liveQuoteRefs: new Set(['q1']),
    });
    const invented = 'The tap swap is £120. Usually the new tap is supplied by the customer.';
    const refused = runGuards({
      ...cited,
      reply: invented,
      composed: invented,
      factIds: figure.ok ? [figure.value.id] : [],
    }).guards.business_claim;
    expect(refused.result).toBe('fail');
    expect(refused.note).toContain('Usually the new tap is supplied by the customer.');
    // Nor does a line's scope: it says what the line covers, not what we supply.
    const scope = recordFact(f.file, {
      key: 'quote_scope:Replace kitchen mixer tap',
      value: 'Remove old tap and fit new tap',
      source: { kind: 'quote_line', quoteRef: 'q1', line: 'Replace kitchen mixer tap' },
      by: 'quoting',
      liveQuoteRefs: new Set(['q1']),
    });
    const onScope = 'Usually the new tap is supplied by the customer.';
    const scoped = runGuards({
      ...cited,
      reply: onScope,
      composed: onScope,
      factIds: scope.ok ? [scope.value.id] : [],
    }).guards.business_claim;
    expect(scoped.result).toBe('fail');
    expect(scoped.note).toContain('Usually the new tap is supplied by the customer.');
    const coversTap = 'That price covers the new tap too.';
    expect(
      runGuards({
        ...cited,
        reply: coversTap,
        composed: coversTap,
        factIds: scope.ok ? [scope.value.id] : [],
      }).guards.business_claim.result,
    ).toBe('fail');
    // An inclusion claim the quote's own exclusion contradicts is refused whatever it cites (the live failure of 23 Sep 2026).
    // Replacing or swapping the tap reads as a new tap supplied, so it is not the work itself: held for Ben.
    for (const bad of [
      'That price covers the new tap.',
      'It includes supplying the new tap.',
      'Yes, the price includes the new tap and fitting it.',
      'That covers the fitting, and the new tap is included.',
      'The £85 covers replacing the tap.',
      'That covers swapping the tap over.',
    ]) {
      const b = runGuards({
        ...cited,
        reply: bad,
        composed: bad,
        factIds: [excluded, scope].flatMap((x) => (x.ok ? [x.value.id] : [])),
      }).guards.business_claim;
      expect(b.result, bad).toBe('fail');
      expect(b.note).toMatch(/the quote excludes \("Supply of new tap unless specified"\)/);
    }
    expect(
      runGuards({ ...cited, reply, composed: reply, factIds: excluded.ok ? [excluded.value.id] : [] }).guards
        .business_claim.result,
    ).toBe('pass');
    // The work itself is not the excluded thing: a line from the quote's scope stands on its facts (the live false refusal of 23 Sep 2026).
    for (const work of [
      'The quote covers fitting the tap.',
      'That price covers fitting the tap.',
      'That price covers fitting the new tap and taking the old one away.',
    ]) {
      expect(
        runGuards({
          ...cited,
          reply: work,
          composed: work,
          factIds: [excluded, scope].flatMap((x) => (x.ok ? [x.value.id] : [])),
        }).guards.business_claim.result,
        work,
      ).toBe('pass');
    }
    // A line whose own words say a thing is supplied is the quote answering the question itself (lexicon.ts `statesSupply`):
    // cited, the sentence stands on it; uncited, or on a scope that only names the work, it does not (the journey eval of 30 Sep 2026).
    const g = fixture('does it include the new tap as well?');
    const supplied = recordFact(g.file, {
      key: 'quote_scope:Replace kitchen mixer tap',
      value:
        'Replace kitchen mixer tap - Remove the leaking single lever mixer tap and supply and fit a similar one',
      source: { kind: 'quote_line', quoteRef: 'q1', line: 'Replace kitchen mixer tap' },
      by: 'quoting',
      liveQuoteRefs: new Set(['q1']),
    });
    const onLine = {
      file: g.file,
      party: g.party,
      turn: g.turn,
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      proposedSubject: null,
      liveQuoteRefs: new Set(['q1']),
      shape: 'one_thing' as const,
    };
    for (const yes of [
      'Yes, it includes supplying and fitting a similar tap.',
      'That price covers supplying a similar tap and fitting it.',
    ]) {
      expect(
        runGuards({ ...onLine, reply: yes, composed: yes, factIds: supplied.ok ? [supplied.value.id] : [] })
          .guards.business_claim.result,
        yes,
      ).toBe('pass');
      expect(
        runGuards({ ...onLine, reply: yes, composed: yes, factIds: [] }).guards.business_claim.result,
        yes,
      ).toBe('fail');
      expect(
        runGuards({ ...cited, reply: yes, composed: yes, factIds: scope.ok ? [scope.value.id] : [] }).guards
          .business_claim.result,
        yes,
      ).toBe('fail');
    }
    // A line that denies the supply, or names the customer as supplier, stands behind no claim that the thing is supplied.
    for (const [i, denied] of [
      'Fit customer-supplied tap',
      'Fit new tap (tap not included)',
      'Labour only, materials not provided',
      'Fit tap supplied by you',
    ].entries()) {
      const line = recordFact(g.file, {
        key: `quote_scope:Denied ${i}`,
        value: denied,
        source: { kind: 'quote_line', quoteRef: 'q1', line: `Denied ${i}` },
        by: 'quoting',
        liveQuoteRefs: new Set(['q1']),
      });
      const yes = 'Yes, the tap is included.';
      expect(
        runGuards({ ...onLine, reply: yes, composed: yes, factIds: line.ok ? [line.value.id] : [] }).guards
          .business_claim.result,
        denied,
      ).toBe('fail');
    }
    // Saying what the price does not include agrees with the exclusion, so it stands on it.
    for (const agrees of [
      "That price doesn't include the new tap itself.",
      "It doesn't cover the tap, just the fitting.",
      'The quote does not include supplying the tap.',
    ]) {
      expect(
        runGuards({
          ...cited,
          reply: agrees,
          composed: agrees,
          factIds: excluded.ok ? [excluded.value.id] : [],
        }).guards.business_claim.result,
        agrees,
      ).toBe('pass');
    }
    // The customer's own words are never the source of a claim about the business.
    const theirs = recordFact(f.file, {
      key: 'job_detail',
      value: 'the new tap is a mixer tap',
      source: { kind: 'thread', turnId: f.turn.id },
      by: 'scoping',
    });
    expect(
      runGuards({ ...cited, reply, composed: reply, factIds: theirs.ok ? [theirs.value.id] : [] }).guards
        .business_claim.result,
    ).toBe('fail');
  });

  it('held part: a sentence that speaks to a part held for a person is refused; the rest of the turn is still answered (the ruling of 18 Sep 2026; the two-part turn of 23 Sep 2026)', () => {
    const f = fixture('is the new tap itself included in the price? and can you do it cheaper for cash?');
    hold(f.file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'can you do it cheaper for cash?',
      reason: 'money beyond a quote line: can you do it cheaper for cash?',
      missing: { kind: 'row', name: 'a live quote line or invoice row for the amount asked about' },
      exception: 'money',
      turnId: f.turn.id,
    });
    const base = {
      file: f.file,
      party: f.party,
      turn: f.turn,
      factIds: [],
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      proposedSubject: null,
      liveQuoteRefs: new Set<string>(),
      shape: 'one_thing' as const,
    };
    const tap = 'That price covers the fitting itself, not the tap.';
    expect(runGuards({ ...base, reply: tap, composed: tap }).guards.held_part.result).toBe('pass');
    for (const bad of [
      'Cash is fine with us.',
      'On doing it cheaper, I will have a word.',
      "Good question, that one's for Ben to confirm, the cash price I mean.",
    ]) {
      const h = runGuards({ ...base, reply: bad, composed: bad }).guards.held_part;
      expect(h.result, bad).toBe('fail');
      expect(h.note).toMatch(/speaks to a part held for a person \("can you do it cheaper for cash\?"\)/);
    }
    // A one-part turn wholly held: nothing of it may be spoken to, and the job's own words are not the held subject.
    const g = fixture('Do you supply the brackets yourself?');
    recordFact(g.file, {
      key: 'job_type',
      value: 'bathroom shelf',
      source: { kind: 'thread', turnId: g.turn.id },
      by: 'scoping',
    });
    hold(g.file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'Do you supply the brackets yourself?',
      reason: 'no_source: Do you supply the brackets yourself?',
      missing: { kind: 'row', name: 'a reviewed knowledge row for the question' },
      exception: 'no_source',
      turnId: g.turn.id,
    });
    const b2 = { ...base, file: g.file, party: g.party, turn: g.turn };
    expect(
      runGuards({
        ...b2,
        reply: 'What is the wall behind the shelf made of?',
        composed: 'What is the wall behind the shelf made of?',
      }).guards.held_part.result,
    ).toBe('pass');
    expect(
      runGuards({
        ...b2,
        reply: 'Usually the brackets are supplied by the customer.',
        composed: 'Usually the brackets are supplied by the customer.',
      }).guards.held_part.result,
    ).toBe('fail');
    // A send a person licensed answers no turn of theirs.
    expect(
      runGuards({
        ...b2,
        reply: 'Your quote is ready, the brackets are on it.',
        composed: 'Your quote is ready, the brackets are on it.',
        prompted: 'human_action',
      }).guards.held_part.result,
    ).toBe('pass');
    // The job Scoping is asking about on this turn is the job's own words too, before any fact names it (R1.8).
    const w = fixture('Sorry, wrong number, but do you also do gutters?');
    hold(w.file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'do you also do gutters?',
      reason: 'no_source: do you also do gutters?',
      missing: missingFor('no_source'),
      exception: 'no_source',
      turnId: w.turn.id,
    });
    const b3 = { ...base, file: w.file, party: w.party, turn: w.turn, proposedSubject: 'job' };
    const asks = 'What gutter work are you looking to get done?';
    expect(runGuards({ ...b3, reply: asks, composed: asks }).guards.held_part.result).toBe('fail');
    expect(
      runGuards({ ...b3, reply: asks, composed: asks, proposedUnknowns: ['what gutter work is needed'] })
        .guards.held_part.result,
    ).toBe('pass');
  });

  it("held part: the job's own words in another form are not the held subject, so the price of the line still goes beside a held question about what it includes (the golden journey, 1 Oct 2026)", () => {
    const f = fixture('What exactly does the tap replacement include? And how much is that part on its own?');
    recordFact(f.file, {
      key: 'job_type',
      value: 'Replace the kitchen mixer tap, leaking at the base',
      source: { kind: 'thread', turnId: f.turn.id },
      by: 'scoping',
    });
    hold(f.file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'What exactly does the tap replacement include?',
      reason: 'no_source: What exactly does the tap replacement include?',
      missing: missingFor('no_source'),
      exception: 'no_source',
      turnId: f.turn.id,
    });
    const base = {
      file: f.file,
      party: f.party,
      turn: f.turn,
      factIds: [],
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      proposedSubject: null,
      liveQuoteRefs: new Set<string>(),
      shape: 'one_thing' as const,
    };
    const price = 'The tap replacement on its own is £145.00.';
    expect(runGuards({ ...base, reply: price, composed: price }).guards.held_part.result).toBe('pass');
    // What it includes is still held: a word of that question alone is refused.
    for (const bad of ['It includes fitting the new one.', 'That is exactly what the price is for.']) {
      expect(runGuards({ ...base, reply: bad, composed: bad }).guards.held_part.result, bad).toBe('fail');
    }
  });

  it('held part: a held word that only starts like a word of the job is still the held subject', () => {
    const f = fixture('Do you also do plastering?');
    recordFact(f.file, {
      key: 'job_type',
      value: 'Replace the plastic guttering',
      source: { kind: 'thread', turnId: f.turn.id },
      by: 'scoping',
    });
    hold(f.file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'do you also do plastering?',
      reason: 'no_source: do you also do plastering?',
      missing: missingFor('no_source'),
      exception: 'no_source',
      turnId: f.turn.id,
    });
    const base = {
      file: f.file,
      party: f.party,
      turn: f.turn,
      factIds: [],
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      proposedSubject: null,
      liveQuoteRefs: new Set<string>(),
      shape: 'one_thing' as const,
    };
    const reply = 'Yes, we do plastering too.';
    expect(runGuards({ ...base, reply, composed: reply }).guards.held_part.result).toBe('fail');
  });

  it('held part: beside a held change of date, the booked date the diary gave may be confirmed in words that name the booking; a word of the change itself is still refused (the golden journey, 1 Oct 2026)', () => {
    // "Just to confirm, the appointment's currently booked for 11 October 2026." was refused twice for "appointment", so nothing was sent.
    const f = fixture(
      'Actually, would it be possible to move the appointment to the following week instead?',
    );
    hold(f.file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'would it be possible to move the appointment to the following week instead?',
      reason: 'date_change: move the appointment',
      missing: missingFor('date_change'),
      exception: 'date_change',
      turnId: f.turn.id,
    });
    const booked = recordFact(f.file, {
      key: 'booked_date',
      value: '11 October 2026',
      source: { kind: 'diary', rowId: 'booking:b1' },
      by: 'scheduling',
    });
    const looked = booked.ok ? [booked.value.id] : [];
    const base = {
      file: f.file,
      party: f.party,
      turn: f.turn,
      factIds: looked,
      lookedUp: looked,
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      proposedSubject: null,
      liveQuoteRefs: new Set<string>(),
      shape: 'one_thing' as const,
    };
    for (const confirmation of [
      "Just to confirm, the appointment's currently booked for 11 October 2026.",
      "You're booked in for 11 October 2026.",
      'The date we have for the job is 11 October 2026.',
    ]) {
      expect(
        runGuards({ ...base, reply: confirmation, composed: confirmation }).guards.held_part.result,
        confirmation,
      ).toBe('pass');
    }
    // The change itself is still Ben's: no word of it goes, beside the date or not.
    for (const bad of [
      'We can move the appointment, it is booked for 11 October 2026.',
      'The following week should be fine.',
      'The appointment can be changed.',
      "It's booked for 11 October 2026 instead.",
    ]) {
      const h = runGuards({ ...base, reply: bad, composed: bad }).guards.held_part;
      expect(h.result, bad).toBe('fail');
      expect(h.note).toMatch(/speaks to a part held for a person/);
    }
    // A date the diary did not give on this run confirms nothing, so the sentence is speech about the held part like any other.
    const stale = "Just to confirm, the appointment's currently booked for 11 October 2026.";
    expect(runGuards({ ...base, lookedUp: [], reply: stale, composed: stale }).guards.held_part.result).toBe(
      'fail',
    );
    // And only a change of date is confirmed beside: the same words held as a question with no source stay unspoken.
    const g = fixture('Is the appointment still on?');
    hold(g.file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'Is the appointment still on?',
      reason: 'no_source: Is the appointment still on?',
      missing: missingFor('no_source'),
      exception: 'no_source',
      turnId: g.turn.id,
    });
    const other = recordFact(g.file, {
      key: 'booked_date',
      value: '11 October 2026',
      source: { kind: 'diary', rowId: 'booking:b1' },
      by: 'scheduling',
    });
    const ids = other.ok ? [other.value.id] : [];
    expect(
      runGuards({
        ...base,
        file: g.file,
        party: g.party,
        turn: g.turn,
        factIds: ids,
        lookedUp: ids,
        reply: stale,
        composed: stale,
      }).guards.held_part.result,
    ).toBe('fail');
  });

  it('ask ledger: the sentence asking the proposed question is that question, and a question asked again word for word is refused (tone rule T10)', () => {
    const f = fixture();
    ask(f.file, 'job');
    const base = {
      file: f.file,
      party: f.party,
      turn: f.turn,
      factIds: [],
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      proposedSubject: 'postcode',
      liveQuoteRefs: new Set<string>(),
    };
    // "Which postcode" carries a job word ("which") and is the postcode question, not the job asked again.
    expect(runGuards({ ...base, reply: 'Which postcode are you at?' }).guards.ask_ledger.result).toBe('pass');
    // The desk's last message asked this in these words; the customer answered something else.
    const sent = appendTurn(f.file, {
      at: '2026-09-11T10:01:00.000Z',
      partyId: f.party.personId,
      direction: 'outbound',
      channel: 'whatsapp',
      kind: 'text',
      body: 'A leaking tap, got it.\n\nWhat is the wall or door frame made of, brick, render or something else?',
      media: [],
      runId: 'run_1',
      approver: 'agent.comms_v2',
    });
    expect(sent.ok).toBe(true);
    appendTurn(f.file, {
      at: '2026-09-11T10:02:00.000Z',
      partyId: f.party.personId,
      direction: 'inbound',
      channel: 'whatsapp',
      kind: 'text',
      body: 'It is upstairs by the way',
      media: [],
      runId: null,
      approver: null,
    });
    const again = runGuards({
      ...base,
      turn: f.file.turns[f.file.turns.length - 1]!,
      proposedSubject: 'job',
      reply: 'Noted.\n\nWhat is the wall or door frame made of, brick, render or something else?',
    }).guards.ask_ledger;
    expect(again.result).toBe('fail');
    expect(again.note).toMatch(/asks again, word for word/);
    expect(
      runGuards({
        ...base,
        turn: f.file.turns[f.file.turns.length - 1]!,
        proposedSubject: 'job',
        reply: 'Noted.\n\nIs the wall brick or plasterboard?',
      }).guards.ask_ledger.result,
    ).toBe('pass');
  });

  it("regulated: the desk's own sentence engaging with gas or asbestos work is refused; only the fixed line speaks of it (row 117)", async () => {
    const line = await fixedLine('gas', noFixedLineSource);
    expect(
      runGuards(
        input(
          `I can have a look at the boiler for you.\n\n${line.text}`,
          { fixedLines: [line] },
          'My gas boiler is leaking',
        ),
      ).guards.regulated.note,
    ).toMatch(/engages with regulated work/);
    expect(
      runGuards(input("We don't do gas work ourselves.", {}, 'My gas boiler is leaking')).guards.regulated
        .result,
    ).toBe('fail');
    expect(
      runGuards(input(line.text, { fixedLines: [line] }, 'My gas boiler is leaking')).guards.regulated.result,
    ).toBe('pass');
  });

  it('records every guard, and no model call, on a refusal (answer 30)', () => {
    const g = runGuards(own("Good question, that one's for Ben to confirm!"));
    expect(Object.keys(g.guards).sort()).toEqual([...GUARD_NAMES].sort());
    expect(g.guards.commitment_fault.result).toBe('fail');
    expect(g.guards.voice.result).toBe('fail');
  });
});

describe("Ben's fixed lines are not policed: they go as he signed them (answer 205)", () => {
  const signed = (kind: 'complaint' | 'refund' | 'trust' | 'gas' | 'asbestos', words: string) =>
    fixedLine(kind, {
      async reviewed() {
        return { id: `fixed-line-${kind}`, words };
      },
    });

  it("a figure and a day in his signed line pass the figure and date guards; the same words of the desk's own fail them", async () => {
    const line = await signed(
      'refund',
      'Understood. The £50 deposit comes back to you within 5 days.\n\nThanks\nBen',
    );
    const his = runGuards(
      input(
        line.text,
        {
          fixedLines: [line],
          kbIds: [line.kbId!],
          kbRows: [{ id: line.kbId!, approvedWords: line.text, reviewed: true }],
        },
        'I want my money back',
      ),
    );
    expect(his.guards.figure.result).toBe('pass');
    expect(his.guards.date_time_duration.result).toBe('pass');
    const desks = runGuards(
      input('The £50 deposit comes back to you within 5 days.', {}, 'I want my money back'),
    );
    expect(desks.guards.figure.result).toBe('fail');
    expect(desks.guards.date_time_duration.result).toBe('fail');
  });

  it('only his words are exempt: a figure the composer adds beside his line still fails', async () => {
    const line = await signed(
      'complaint',
      "I'm sorry to hear that. Leave it with me, I'll look into it properly and come back to you personally.\n\nThanks\nBen",
    );
    const g = runGuards(
      input(`Your job was around £90.\n\n${line.text}`, { fixedLines: [line] }, 'Not happy with the job'),
    );
    expect(g.guards.figure.result).toBe('fail');
    expect(g.guards.commitment_fault.result).toBe('pass');
  });

  it('his come-back line passes the commitment guard as it stands, dashes and all', async () => {
    const line = await signed(
      'trust',
      "That's a fair question - let me get you a proper answer rather than a quick one, and I'll come back to you.\n\nThanks\nBen",
    );
    expect(line.text).toContain(' - ');
    const g = runGuards(input(line.text, { fixedLines: [line] }, 'Are you even a real company?'));
    expect(g.ok).toBe(true);
  });

  it('the asbestos line answers an asbestos turn for the regulated guard, as the gas line answers a gas turn', async () => {
    const line = await fixedLine('asbestos', noFixedLineSource);
    expect(
      runGuards(input(line.text, { fixedLines: [line] }, 'Can you remove asbestos from my garage roof?'))
        .guards.regulated.result,
    ).toBe('pass');
    expect(
      runGuards(input('Happy to help with that.', {}, 'Can you remove asbestos from my garage roof?')).guards
        .regulated.result,
    ).toBe('fail');
  });
});

describe('the approver slot', () => {
  it('is Ben for a homeowner and a rule-based approver for a tenant issue; release only by the named approver with words', () => {
    const f = fixture();
    expect(approverFor(f.file, 'money')).toEqual({ kind: 'human', id: 'ben' });
    hold(f.file, { approver: approverFor(f.file, 'money'), reason: 'money' });
    expect(release(f.file, { kind: 'human', id: 'someone' }, 'ok').ok).toBe(false);
    expect(release(f.file, { kind: 'human', id: 'ben' }, '').ok).toBe(false);
    expect(release(f.file, { kind: 'human', id: 'ben' }, 'send it').ok).toBe(true);
    f.file.parties = [
      { ...f.party, role: 'tenant' },
      {
        personId: 'l1',
        role: 'landlord',
        name: 'L',
        canonical: 'email:landlord@example.invalid',
        channels: [{ kind: 'email', address: 'landlord@example.invalid', lastInboundAt: null }],
        prefersText: false,
        alreadyRung: false,
        callOffered: false,
      },
    ];
    const slot = approverFor(f.file, 'money');
    expect(slot.kind).toBe('rules');
    if (slot.kind === 'rules') expect(slot.then).toEqual({ kind: 'human', id: 'l1' });
  });

  it('the length guard and the per-send measure read the same words: the greeting and sign-off wrapped round a send count in neither', () => {
    const f = fixture();
    for (const reply of [
      'Sorted, see you Tuesday.\nThanks\nBen',
      'Sorted, see you Tuesday.\n\nThanks\nBen',
      `Hi Sam,\n\nSorted, see you Tuesday.\n\n${EMAIL_SIGN_OFF}`,
    ]) {
      const own = ownWords({
        file: f.file,
        party: f.party,
        turn: f.turn,
        reply,
        composed: reply,
        factIds: [],
        kbIds: [],
        kbRows: [],
        fixedLines: [],
        proposedSubject: null,
        liveQuoteRefs: new Set<string>(),
      });
      expect(own, reply).toBe('Sorted, see you Tuesday.');
      expect(own.length, reply).toBe(measureSend([{ text: reply, gapMs: 0 }]).characters);
    }
  });
});

/**
 * Every sentence carries its source (Contract 3's invariant; the page's `§drift` row 107, "Per
 * sentence, as the invariant says"): with the composer's `sources`, a figure, a date or a claim is
 * read against the facts listed under ITS OWN sentence, and the reply-wide ids vouch for none.
 */
describe('guards read each sentence against its own source', () => {
  function priced() {
    const f = fixture();
    const labour = recordFact(f.file, {
      key: 'quote_line:labour',
      value: '£120.00',
      source: { kind: 'quote_line', quoteRef: 'q1', line: 'labour' },
      by: 'quoting',
      liveQuoteRefs: new Set(['q1']),
    });
    const materials = recordFact(f.file, {
      key: 'quote_line:materials',
      value: '£30.00',
      source: { kind: 'quote_line', quoteRef: 'q1', line: 'materials' },
      by: 'quoting',
      liveQuoteRefs: new Set(['q1']),
    });
    if (!labour.ok || !materials.ok) throw new Error('fixture');
    const base: GuardInput = {
      file: f.file,
      party: f.party,
      turn: f.turn,
      reply: 'The labour line is £120.00. The materials line is £30.00.',
      factIds: [labour.value.id, materials.value.id],
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      proposedSubject: null,
      liveQuoteRefs: new Set(['q1']),
    };
    return { base, labour: labour.value.id, materials: materials.value.id };
  }
  it('figure: a figure passes on the fact listed under its own sentence, and fails on one listed under another or only reply-wide', () => {
    const { base, labour, materials } = priced();
    const own = runGuards({
      ...base,
      sources: [
        { sentence: 'The labour line is £120.00.', factIds: [labour], kbIds: [] },
        { sentence: 'The materials line is £30.00.', factIds: [materials], kbIds: [] },
      ],
    }).guards.figure;
    expect(own.result).toBe('pass');
    // Both facts cited for the reply, none under a sentence: the reply-wide list vouches for no sentence.
    const replyWide = runGuards({ ...base, sources: [] }).guards.figure;
    expect(replyWide.result).toBe('fail');
    expect(replyWide.note).toContain('listed under its own sentence in sources');
    expect(replyWide.note).toContain('£120.00');
    expect(replyWide.note).toContain('"The labour line is £120.00."');
    // The right facts under the wrong sentences.
    const swapped = runGuards({
      ...base,
      sources: [
        { sentence: 'The labour line is £120.00.', factIds: [materials], kbIds: [] },
        { sentence: 'The materials line is £30.00.', factIds: [labour], kbIds: [] },
      ],
    }).guards.figure;
    expect(swapped.result).toBe('fail');
    expect(swapped.note).toContain('£120.00');
    // One sentence sourced, the other not: the unsourced one is the one named.
    const half = runGuards({
      ...base,
      sources: [{ sentence: 'The labour line is £120.00.', factIds: [labour], kbIds: [] }],
    }).guards.figure;
    expect(half.result).toBe('fail');
    expect(half.note).toContain('£30.00');
    expect(half.note).not.toContain('£120.00');
    // A reply nobody composed sentence by sentence (no sources at all) is read against its reply-wide ids, as a template or a fixed line is.
    expect(runGuards(base).guards.figure.result).toBe('pass');
  });
  it("figure: the composer's copy of the sentence is matched on its words, however it was punctuated or split", () => {
    const { base, labour, materials } = priced();
    // Lower case, no full stop, a dash the desk rewrites as a comma: still that sentence.
    const loose = runGuards({
      ...base,
      sources: [
        { sentence: 'the labour line is £120.00', factIds: [labour], kbIds: [] },
        { sentence: 'The materials line is £30.00 -', factIds: [materials], kbIds: [] },
      ],
    }).guards.figure;
    expect(loose.result).toBe('pass');
    // One entry that copied both sentences stands behind both.
    const both = runGuards({
      ...base,
      sources: [
        {
          sentence: 'The labour line is £120.00. The materials line is £30.00.',
          factIds: [labour, materials],
          kbIds: [],
        },
      ],
    }).guards.figure;
    expect(both.result).toBe('pass');
    // An entry for a sentence that is not in the reply vouches for nothing.
    const elsewhere = runGuards({
      ...base,
      sources: [{ sentence: 'Your quote comes to £150.00.', factIds: [labour, materials], kbIds: [] }],
    }).guards.figure;
    expect(elsewhere.result).toBe('fail');
  });
  it('date: a diary date passes on the fact listed under its own sentence and fails on one listed under another', () => {
    const f = fixture();
    const fact = recordFact(f.file, {
      key: 'booked_date',
      value: 'Tuesday 15 September',
      source: { kind: 'diary', rowId: 'b1' },
      by: 'scheduling',
    });
    if (!fact.ok) throw new Error('fixture');
    const id = fact.value.id;
    const base: GuardInput = {
      file: f.file,
      party: f.party,
      turn: f.turn,
      reply: 'You are booked in for Tuesday.\n\nThe old tap can go in the bin.',
      factIds: [id],
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      lookedUp: [id],
      proposedSubject: null,
      liveQuoteRefs: new Set(),
    };
    expect(
      runGuards({
        ...base,
        sources: [{ sentence: 'You are booked in for Tuesday.', factIds: [id], kbIds: [] }],
      }).guards.date_time_duration.result,
    ).toBe('pass');
    const under = runGuards({
      ...base,
      sources: [{ sentence: 'The old tap can go in the bin.', factIds: [id], kbIds: [] }],
    }).guards.date_time_duration;
    expect(under.result).toBe('fail');
    expect(under.note).toContain('"Tuesday"');
    expect(under.note).toContain('listed under its own sentence in sources');
    const none = runGuards({ ...base, sources: [] }).guards.date_time_duration;
    expect(none.result).toBe('fail');
    // Without sources the reply-wide, looked-up fact still carries it, as before.
    expect(runGuards(base).guards.date_time_duration.result).toBe('pass');
  });
  it('business claim: a claim stands only on a fact listed under its own sentence', () => {
    const f = fixture();
    const excluded = recordFact(f.file, {
      key: 'quote_not_included:tap',
      value: 'Supply of new tap unless specified',
      source: { kind: 'quote_line', quoteRef: 'q1', line: 'tap' },
      by: 'quoting',
      liveQuoteRefs: new Set(['q1']),
    });
    const labour = recordFact(f.file, {
      key: 'quote_line:labour',
      value: '£120.00',
      source: { kind: 'quote_line', quoteRef: 'q1', line: 'labour' },
      by: 'quoting',
      liveQuoteRefs: new Set(['q1']),
    });
    if (!excluded.ok || !labour.ok) throw new Error('fixture');
    const claim = 'That price covers the fitting itself, not the tap.';
    const figure = 'The labour line is £120.00.';
    const base: GuardInput = {
      file: f.file,
      party: f.party,
      turn: f.turn,
      reply: `${claim}\n\n${figure}`,
      factIds: [excluded.value.id, labour.value.id],
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      proposedSubject: null,
      liveQuoteRefs: new Set(['q1']),
    };
    const own = runGuards({
      ...base,
      sources: [
        { sentence: claim, factIds: [excluded.value.id], kbIds: [] },
        { sentence: figure, factIds: [labour.value.id], kbIds: [] },
      ],
    });
    expect(own.guards.business_claim.result).toBe('pass');
    expect(own.guards.figure.result).toBe('pass');
    const under = runGuards({
      ...base,
      sources: [{ sentence: figure, factIds: [labour.value.id, excluded.value.id], kbIds: [] }],
    }).guards.business_claim;
    expect(under.result).toBe('fail');
    expect(under.note).toContain('listed under its own sentence in sources');
    expect(under.note).toContain(claim);
  });
});

/**
 * Thanking twice is refused for every subject, not media alone (Contract 2; the page's `§drift`
 * row 116, "The ledger covers every subject").
 */
describe('ask ledger: a thanks for any subject is spent once', () => {
  const base = (f: ReturnType<typeof fixture>, reply: string): GuardInput => ({
    file: f.file,
    party: f.party,
    turn: f.turn,
    reply,
    factIds: [],
    kbIds: [],
    kbRows: [],
    fixedLines: [],
    proposedSubject: null,
    liveQuoteRefs: new Set(),
  });
  it.each([
    ['postcode', 'Thanks for the postcode, Sam.', 'their postcode or address'],
    ['access', 'Cheers for letting me know about the parking.', 'the parking'],
    ['someone_in', 'Thanks for confirming someone will be in.', 'whether someone will be in'],
    ['job', 'Thanks for the extra details, that helps.', 'the details of the job'],
  ])('%s: refused once the ledger has it thanked, allowed before', (subject, reply, label) => {
    const f = fixture();
    expect(runGuards(base(f, reply)).guards.ask_ledger.result).toBe('pass');
    thanked(f.file, subject);
    const again = runGuards(base(f, reply)).guards.ask_ledger;
    expect(again.result).toBe('fail');
    expect(again.note).toContain(`thanks for ${label} already thanked for`);
  });
  it("a thanks for one subject is not a thanks for another, and Ben's own line is never read", async () => {
    const f = fixture();
    thanked(f.file, 'postcode');
    expect(runGuards(base(f, 'Thanks for the photo, that shows it well.')).guards.ask_ledger.result).toBe(
      'pass',
    );
    expect(runGuards(base(f, 'Thanks Sam. Your postcode is on the quote.')).guards.ask_ledger.result).toBe(
      'pass',
    );
    expect(runGuards(base(f, 'Thanks for the postcode.')).guards.ask_ledger.result).toBe('fail');
    expect(
      runGuards({
        ...base(f, 'Thanks Sam, could you send the full new address with the postcode?'),
        proposedSubject: 'postcode',
      }).guards.ask_ledger.result,
    ).toBe('pass');
    // A reviewed line of Ben's that thanks is his, taken out before the desk's words are read.
    const line = {
      kind: 'details_answer' as const,
      text: 'Thanks for the postcode, I have updated your address.',
      kbId: null,
    };
    expect(
      runGuards({
        ...base(f, `${line.text}\n\nAnything else while we are there?`),
        fixedLines: [line],
        composed: 'Anything else while we are there?',
      }).guards.ask_ledger.result,
    ).toBe('pass');
  });
});

describe('two guards that refused right answers (the journey catalogue of 4 Oct 2026, ranked fix 9)', () => {
  it('"that covers both jobs" stands on the live quote\'s own lines, one for each job, cited under the sentence', () => {
    const f = fixture('Does that cover both jobs?');
    const live = new Set(['q1']);
    const line = (label: string, value: string) => {
      const r = recordFact(f.file, {
        key: `quote_line:${label}`,
        value,
        source: { kind: 'quote_line', quoteRef: 'q1', line: label },
        by: 'quoting',
        liveQuoteRefs: live,
      });
      if (!r.ok) throw new Error(r.reason);
      return r.value.id;
    };
    const tap = line('Replace kitchen mixer tap', '£120.00');
    const door = line('Ease sticking bathroom door', '£45.00');
    const reply = 'Yes, that covers both jobs.';
    const base = {
      file: f.file,
      party: f.party,
      turn: f.turn,
      reply,
      composed: reply,
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      proposedSubject: null,
      shape: 'one_thing' as const,
    };
    const claim = (over: Partial<GuardInput>) =>
      runGuards({ ...base, factIds: [tap, door], liveQuoteRefs: live, ...over }).guards.business_claim.result;
    // Both lines under the sentence: it is what the quote says.
    expect(claim({ sources: [{ sentence: reply, factIds: [tap, door], kbIds: [] }] })).toBe('pass');
    // One line cannot stand behind "both", nothing can stand behind it uncited, and a quote that is no longer live stands behind nothing.
    expect(claim({ sources: [{ sentence: reply, factIds: [tap], kbIds: [] }] })).toBe('fail');
    expect(claim({ sources: [{ sentence: reply, factIds: [], kbIds: [] }] })).toBe('fail');
    expect(
      claim({ sources: [{ sentence: reply, factIds: [tap, door], kbIds: [] }], liveQuoteRefs: new Set() }),
    ).toBe('fail');
    // What a price includes or what is supplied is still a claim that needs its own source.
    const supplied = 'Yes, that covers the new tap as well.';
    expect(
      runGuards({
        ...base,
        reply: supplied,
        composed: supplied,
        factIds: [tap, door],
        liveQuoteRefs: live,
        sources: [{ sentence: supplied, factIds: [tap, door], kbIds: [] }],
      }).guards.business_claim.result,
    ).toBe('fail');
  });

  it('a reply over its budget can be cut back to it at a sentence break, keeping the words in order', () => {
    const long =
      'Thanks for getting in touch about the tap. A dripping mixer is usually a worn cartridge. That is a common job and quick to sort. It helps to know the make if you can see one on the body. A photo of the tap would help too if that is easy. It does not need to be a good one. A quick snap of the whole tap is plenty. What is the postcode for the job?';
    const cut = trimToBudget(long, 'one_thing');
    expect(cut).not.toBeNull();
    expect(long.startsWith(cut!)).toBe(true);
    expect(cut!.length).toBeLessThanOrEqual(Math.ceil(LENGTH_BUDGET.one_thing.chars * 1.25));
    expect(/[.?!]$/.test(cut!)).toBe(true);
    // Bubbles are kept as written, and no more of them than the shape allows.
    const bubbles = trimToBudget(
      'One short line.\n\nA second short line.\n\nA third short line.',
      'one_thing',
    );
    expect(bubbles).toBe('One short line.\n\nA second short line.');
    // A reply already inside its budget is left alone, and one whose first sentence cannot fit yields nothing.
    expect(trimToBudget('Thanks, got that.', 'one_thing')).toBeNull();
    expect(
      trimToBudget(
        'Thanks so much for getting in touch with us about this today, we really do appreciate it a great deal.',
        'acknowledgement',
      ),
    ).toBeNull();
  });
});

describe('the optional timeframe question', () => {
  it('passes a preference question but still refuses a visit promise without a diary fact', () => {
    expect(
      runGuards(
        input('Is this urgent or any time in the next couple of weeks?', { proposedSubject: 'timeframe' }),
      ).guards.date_time_duration.result,
    ).toBe('pass');
    expect(
      runGuards(input('We can come in two weeks.', { proposedSubject: 'timeframe' })).guards
        .date_time_duration.result,
    ).toBe('fail');
  });
});

describe('a reply that cites the offer entry (HAO-723)', () => {
  const offerRow = {
    id: 'kb-current-offer',
    approvedWords: `Yes, we've got an offer on at the moment. ${offerDeskWords(CHRISTMAS_OFFER)}`,
    reviewed: true,
  };
  const asked = (reply: string, over: Partial<GuardInput>) =>
    runGuards(input(reply, over, 'Is there an offer on?')).guards;

  it('passes the figure and date guards with the entry’s own words, as Ben signed them', () => {
    const guards = asked(offerRow.approvedWords, { kbIds: [offerRow.id], kbRows: [offerRow] });
    expect(guards.figure.result).toBe('pass');
    expect(guards.date_time_duration.result).toBe('pass');
  });

  // The entry as the desk loads it on 10 January (knowledge-base.test.ts pins these exact words), typed out here.
  const newYearRow = {
    id: 'kb-current-offer',
    approvedWords:
      "Yes, we've got an offer on at the moment. New Year fix list: Book a job over £100 and pick one small job on us, done on the same visit. Start the year with the draughts, drips and damp sorted. It runs until 11:59 pm on Sunday 31 January, and it's one small job of up to 45 minutes from our small-jobs list, once per booking, on a booking of £100 or more.",
    reviewed: true,
  };

  it('passes a reply that carries the New Year entry’s signed words whole', () => {
    const guards = asked(newYearRow.approvedWords, { kbIds: [newYearRow.id], kbRows: [newYearRow] });
    expect(guards.figure.result).toBe('pass');
    expect(guards.date_time_duration.result).toBe('pass');
  });

  it('refuses a New Year reply that names a day or a figure the entry does not hold', () => {
    const guards = asked(
      'The New Year fix list is on until Sunday 28 February, one small job of up to 90 minutes on a booking of £75 or more.',
      { kbIds: [newYearRow.id], kbRows: [newYearRow] },
    );
    expect(guards.figure.result).toBe('fail');
    expect(guards.date_time_duration.result).toBe('fail');
  });

  it('still refuses a figure or day the entry does not hold, even beside its words', () => {
    const guards = asked(`${offerRow.approvedWords} It is £50 off until 24 December.`, {
      kbIds: [offerRow.id],
      kbRows: [offerRow],
    });
    expect(guards.figure.result).toBe('fail');
    expect(guards.date_time_duration.result).toBe('fail');
  });
});
