/**
 * Contract 6: describe_media once per media and refused when not fetched; confirm_location;
 * readiness is job type and a full postcode, photos never required; next_question in the fixed order
 * with its refusals; offer_call's three refusals; regulated is gas and asbestos only, artex neither.
 */
import { describe, expect, it } from 'vitest';
import {
  BEN,
  DEFAULT_FIXED_LINES,
  answered,
  appendTurn,
  ask,
  moneyQuestionMatch,
  offersCall,
  open,
  recordFact,
  regulatedMatch,
  regulatedNotGasMatch,
  scopingQuestionCount,
  textAsks,
  type CaseFile,
  type Turn,
} from '@handy-os/desk';
import {
  callJobCard,
  confirmLocation,
  describeMedia,
  jobReplyKind,
  namesJob,
  nextQuestion,
  readiness,
  regulated,
  workBesideRegulated,
  QUESTION_ORDER,
} from './scoping-tools';

function fixture(text = 'hi', media: Turn['media'] = []): CaseFile {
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
      kind: media.length ? 'media' : 'text',
      body: text,
      media,
    },
  });
  if (!r.ok) throw new Error(r.reason);
  return r.value;
}
const thread = (file: CaseFile) => ({ kind: 'thread' as const, turnId: file.turns[0]!.id });

describe('describe_media', () => {
  it('describes each photo once, persists it on the turn, records the vision call, and refuses unfetched media', async () => {
    const file = fixture('the tap', [
      {
        id: 'm1',
        kind: 'image',
        mime: 'image/png',
        path: '/tmp/x.png',
        url: '/api/media/x.png',
        description: null,
      },
      { id: 'm2', kind: 'image', mime: 'image/png', path: null, url: null, description: null },
    ]);
    let calls = 0;
    const describe = async () => {
      calls++;
      return {
        ok: true as const,
        description: 'kitchen mixer tap, dripping at the base',
        confidence: 'high' as const,
        model: 'gemini-3.6-flash',
        usage: { inputTokens: 500, outputTokens: 50 },
        durationMs: 10,
      };
    };
    const first = await describeMedia(file.turns[0]!, {
      describe,
      now: () => new Date('2026-09-11T10:00:01.000Z'),
    });
    expect(first.described).toHaveLength(1);
    expect(first.failures).toEqual([{ mediaId: 'm2', reason: 'the media has not been fetched' }]);
    expect(first.calls[0]).toMatchObject({
      role: 'vision',
      model: 'gemini-3.6-flash',
      inputTokens: 500,
      outputTokens: 50,
    });
    expect(file.turns[0]!.media[0]!.description?.description).toBe('kitchen mixer tap, dripping at the base');
    const again = await describeMedia(file.turns[0]!, { describe });
    expect(calls).toBe(1);
    expect(again.described).toHaveLength(1);
    expect(again.calls).toHaveLength(0);
  });
});

describe('confirm_location', () => {
  it('reads a full postcode with high confidence, an outward code medium, a named area low, nothing when ambiguous', () => {
    expect(confirmLocation("We're NG9 2AB.")).toMatchObject({
      postcode: 'NG9 2AB',
      outward: 'NG9',
      confidence: 'high',
    });
    expect(confirmLocation('we are in the ng9 area')).toMatchObject({
      postcode: null,
      outward: 'NG9',
      confidence: 'medium',
    });
    expect(confirmLocation('We live in Beeston')).toMatchObject({
      postcode: null,
      outward: null,
      confidence: 'low',
      text: 'Beeston',
    });
    expect(confirmLocation('one 6ft panel')).toMatchObject({
      postcode: null,
      outward: null,
      confidence: 'low',
      text: null,
    });
  });
});

describe('readiness and next_question', () => {
  it('ready is the job type and a full postcode; photos never required', () => {
    const file = fixture();
    expect(readiness(file)).toEqual({ ready: false, missing: ['job type', 'a full postcode'] });
    recordFact(file, { key: 'job_type', value: 'leaking tap', source: thread(file), by: 'scoping' });
    expect(readiness(file).ready).toBe(false);
    recordFact(file, { key: 'location', value: 'NG9 2AB', source: thread(file), by: 'scoping' });
    expect(readiness(file).ready).toBe(true);
  });
  // Answer 167, and the page's `§case study` J: a place word or a half postcode never starts a quote.
  it.each(['office', 'the office', 'at the office in Beeston', 'NG9', 'Beeston'])(
    'is never ready on %s as the location, and keeps asking for the postcode',
    (where) => {
      const file = fixture();
      recordFact(file, { key: 'job_type', value: 'three small jobs', source: thread(file), by: 'scoping' });
      recordFact(file, { key: 'location', value: where, source: thread(file), by: 'scoping' });
      expect(readiness(file)).toEqual({ ready: false, missing: ['a full postcode'] });
      expect(nextQuestion(file)?.subject).toBe('postcode');
      recordFact(file, { key: 'location', value: 'NG9 2AB', source: thread(file), by: 'scoping' });
      expect(readiness(file).ready).toBe(true);
      expect(nextQuestion(file)?.subject).not.toBe('postcode');
    },
  );
  it('asks in the fixed order job, location, parking, someone in, photos, and never a subject asked and unanswered or photos twice', () => {
    const file = fixture();
    expect(nextQuestion(file)?.subject).toBe('job');
    recordFact(file, { key: 'job_type', value: 'leaking tap', source: thread(file), by: 'scoping' });
    expect(nextQuestion(file, ['which tap'])).toEqual({ subject: 'job', unknowns: ['which tap'] });
    ask(file, 'job');
    expect(nextQuestion(file, ['which tap'])?.subject).toBe('postcode');
    // Answered, and still unknowns: the job again, one detail at a time, up to the cap.
    answered(file, 'job');
    expect(nextQuestion(file, ['tap brand'])?.subject).toBe('job');
    ask(file, 'job');
    answered(file, 'job');
    ask(file, 'job');
    answered(file, 'job');
    expect(nextQuestion(file, ['still more'])?.subject).toBe('postcode');
    expect(nextQuestion(file, [])?.subject).toBe('postcode');
    recordFact(file, { key: 'location', value: 'NG9 2AB', source: thread(file), by: 'scoping' });
    // Parking and whether someone will be in are day-of-job questions and are never in the order before acceptance (answer 257).
    expect(nextQuestion(file)?.subject).toBe('timeframe');
    ask(file, 'timeframe');
    expect(nextQuestion(file)?.subject).toBe('media');
    ask(file, 'media');
    expect(nextQuestion(file)).toBeNull();
  });
  it('asks a detail of the job once at most when the job and a full postcode are already known (ruling 3; ranked fix 6)', () => {
    const file = fixture();
    recordFact(file, { key: 'job_type', value: 'retile bathroom wall', source: thread(file), by: 'scoping' });
    recordFact(file, { key: 'location', value: 'NG9 2AB', source: thread(file), by: 'scoping' });
    expect(readiness(file).ready).toBe(true);
    // Ready, and a detail still unknown: it is asked, the once.
    expect(nextQuestion(file, ['what the wall is made of'])).toEqual({
      subject: 'job',
      unknowns: ['what the wall is made of'],
    });
    ask(file, 'job');
    // Unanswered, it is never asked again; answered or not, no further job detail is asked on a ready conversation.
    expect(nextQuestion(file, ['what the wall is made of'])?.subject).toBe('timeframe');
    ask(file, 'timeframe');
    expect(nextQuestion(file, ['what the wall is made of'])?.subject).toBe('media');
    answered(file, 'job');
    expect(nextQuestion(file, ['what the wall is made of'])?.subject).toBe('media');
    expect(nextQuestion(file, ['tile size'])?.subject).toBe('media');
  });
  it('never asks parking or whether someone will be in: day-of-job questions wait until the quote is accepted (answer 257)', () => {
    const file = fixture();
    recordFact(file, { key: 'job_type', value: 'leaking tap', source: thread(file), by: 'scoping' });
    recordFact(file, { key: 'location', value: 'NG9 2AB', source: thread(file), by: 'scoping' });
    expect(QUESTION_ORDER).not.toContain('access');
    expect(QUESTION_ORDER).not.toContain('someone_in');
    expect(nextQuestion(file)?.subject).toBe('timeframe');
    ask(file, 'timeframe');
    expect(nextQuestion(file)?.subject).toBe('media');
    ask(file, 'media');
    for (const stage of ['scoping', 'ready', 'quoted'] as const) {
      file.stage = stage;
      expect(nextQuestion(file)).toBeNull();
    }
    // Volunteered, the facts are kept on the file; they change nothing about what is asked.
    recordFact(file, { key: 'access', value: 'parking outside', source: thread(file), by: 'scoping' });
    recordFact(file, {
      key: 'someone_in',
      value: 'key safe by the door',
      source: thread(file),
      by: 'scoping',
    });
    expect(nextQuestion(file)).toBeNull();
  });
  describe('a job from a call alone (`§nets` R11; answer 186)', () => {
    const fromCall = () => {
      const file = fixture();
      const call = appendTurn(file, {
        at: '2026-09-11T10:01:00.000Z',
        channel: 'call',
        direction: 'inbound',
        partyId: 'p1',
        kind: 'call_transcript',
        body: 'Customer: my fence panel has blown down, NG9 2AB',
        media: [],
        runId: null,
        approver: null,
      });
      if (!call.ok) throw new Error(call.reason);
      recordFact(file, {
        key: 'job_type',
        value: 'fence panel blown down',
        source: { kind: 'thread', turnId: call.value.id },
        by: 'call_reader',
      });
      recordFact(file, {
        key: 'location',
        value: 'NG9 2AB',
        source: { kind: 'thread', turnId: call.value.id },
        by: 'call_reader',
      });
      const said = appendTurn(file, {
        at: '2026-09-11T10:05:00.000Z',
        channel: 'whatsapp',
        direction: 'inbound',
        partyId: 'p1',
        kind: 'text',
        body: 'Thanks, here is what we talked about',
        media: [],
        runId: null,
        approver: null,
      });
      if (!said.ok) throw new Error(said.reason);
      return file;
    };
    it('readiness names the unconfirmed job as missing', () => {
      expect(readiness(fromCall())).toEqual({
        ready: false,
        missing: ['the job confirmed on the conversation'],
      });
    });
    it('asks the customer to confirm it once, naming it, and never again while unanswered', () => {
      const file = fromCall();
      expect(nextQuestion(file, ['which panel'])).toEqual({
        subject: 'job',
        unknowns: [
          'whether the job is fence panel blown down, from their call: name the job, and do not mention the phone or a call',
        ],
      });
      ask(file, 'job');
      expect(nextQuestion(file)?.subject).not.toBe('job');
      const later = appendTurn(file, {
        at: '2026-09-11T10:09:00.000Z',
        channel: 'whatsapp',
        direction: 'inbound',
        partyId: 'p1',
        kind: 'text',
        body: 'ok',
        media: [],
        runId: null,
        approver: null,
      });
      if (!later.ok) throw new Error(later.reason);
      expect(nextQuestion(file)?.subject).not.toBe('job');
      expect(readiness(file).ready).toBe(false);
    });
    it('is not asked once the customer confirmed it, and the file is ready', () => {
      const file = fromCall();
      recordFact(file, {
        key: 'job_type',
        value: 'fence panel blown down',
        source: { kind: 'thread', turnId: file.turns.at(-1)!.id },
        by: 'scoping',
      });
      expect(readiness(file)).toEqual({ ready: true, missing: [] });
      expect(nextQuestion(file)?.subject).not.toBe('job');
    });
    const says = (file: CaseFile, body: string, at: string) => {
      const t = appendTurn(file, {
        at,
        channel: 'whatsapp',
        direction: 'inbound',
        partyId: 'p1',
        kind: 'text',
        body,
        media: [],
        runId: null,
        approver: null,
      });
      if (!t.ok) throw new Error(t.reason);
      return t.value;
    };
    const cards = (file: CaseFile) => file.held.filter((i) => i.reason.startsWith('call_job_unconfirmed:'));
    it("a job asked about once and not confirmed goes on Ben's list once, never as a second question, and is released once the file is ready (answer 201)", () => {
      const file = fromCall();
      callJobCard(file, BEN);
      expect(cards(file)).toEqual([]);
      // Asked, and not yet answered: nothing for Ben.
      ask(file, 'job');
      callJobCard(file, BEN);
      expect(cards(file)).toEqual([]);
      // A "which job?" is answered by naming it, so it is not yet a job gone unconfirmed.
      says(file, 'sorry, which job?', '2026-09-11T10:07:00.000Z');
      callJobCard(file, BEN);
      expect(cards(file)).toEqual([]);
      // A reply that neither confirms, refuses nor asks: the item goes on Ben's list, once.
      says(file, 'ok great', '2026-09-11T10:09:00.000Z');
      callJobCard(file, BEN);
      callJobCard(file, BEN);
      expect(cards(file)).toHaveLength(1);
      expect(cards(file)[0]).toMatchObject({
        approver: { id: 'ben' },
        asked: 'a quote for fence panel blown down',
      });
      expect(cards(file)[0]!.reason).toContain('asked once whether that is the job and has not confirmed it');
      expect(nextQuestion(file)?.subject).not.toBe('job');
      // They confirm it later: the file is ready and the item is released, never raised again.
      recordFact(file, {
        key: 'job_type',
        value: 'fence panel blown down',
        source: { kind: 'thread', turnId: file.turns.at(-1)!.id },
        by: 'scoping',
      });
      callJobCard(file, BEN);
      expect(cards(file)).toEqual([]);
      expect(file.releases).toHaveLength(1);
    });
    it("a job asked about once goes on Ben's list when another question has since closed the window, and not after a no (answer 201)", () => {
      const closed = fromCall();
      ask(closed, 'job');
      says(closed, 'Could you send a photo of the panel?', '2026-09-11T10:07:00.000Z');
      ask(closed, 'media');
      callJobCard(closed, BEN);
      expect(cards(closed)).toHaveLength(1);

      const refused = fromCall();
      ask(refused, 'job');
      says(refused, 'no, it is the gate', '2026-09-11T10:07:00.000Z');
      recordFact(refused, {
        key: 'job_rejected',
        value: 'fence panel blown down',
        source: { kind: 'thread', turnId: refused.turns.at(-1)!.id },
        by: 'scoping',
      });
      callJobCard(refused, BEN);
      expect(cards(refused)).toEqual([]);
    });
    it('an answer to the job question from before the call does not count as asking the confirmation', () => {
      const file = fixture();
      ask(file, 'job');
      answered(file, 'job');
      const call = appendTurn(file, {
        at: '2026-09-11T10:01:00.000Z',
        channel: 'call',
        direction: 'inbound',
        partyId: 'p1',
        kind: 'call_transcript',
        body: 'Customer: gate hanging off',
        media: [],
        runId: null,
        approver: null,
      });
      if (!call.ok) throw new Error(call.reason);
      recordFact(file, {
        key: 'job_type',
        value: 'gate hanging off',
        source: { kind: 'thread', turnId: call.value.id },
        by: 'call_reader',
      });
      expect(nextQuestion(file)?.unknowns).toEqual([
        'whether the job is gate hanging off, from their call: name the job, and do not mention the phone or a call',
      ]);
    });
  });
  it('a shared job verb alone never names the job; a word of the job itself does', () => {
    expect(namesJob('can you also replace the bathroom light?', 'replace kitchen tap')).toBe(false);
    expect(namesJob('yes the kitchen one', 'replace kitchen tap')).toBe(true);
  });
  it('reads a reply to the confirmation question fail closed: which job, a no, a plain yes, or nothing', () => {
    for (const said of ['sorry, which job?', 'what job?']) expect(jobReplyKind(said)).toBe('clarify');
    for (const said of ['no', 'No, not quite', "that's wrong", "no it's the gate"])
      expect(jobReplyKind(said)).toBe('reject');
    for (const said of ['yes', 'Yeah', 'yep', 'Correct', "that's right", 'spot on', 'exactly', 'that one'])
      expect(jobReplyKind(said)).toBe('affirm');
    // A reply that opens with a yes is a yes, whatever follows it.
    for (const said of [
      "Yes that's the one, what is it likely to cost?",
      'Yes it is, but not really urgent',
      'yes, not right now though',
    ])
      expect(jobReplyKind(said)).toBe('affirm');
    // A leading pleasantry is not a no: what follows it is read.
    for (const said of ["No worries, that's the one", "No problem, that's right", 'No rush, spot on'])
      expect(jobReplyKind(said)).toBe('affirm');
    // A no is one the reply opens with, and a question about the price is not a "which job?".
    for (const said of [
      "The fence panel, it's not really urgent",
      'Great, what is it likely to cost?',
      'The fence panel, what is it going to cost?',
      'No worries',
    ])
      expect(jobReplyKind(said)).toBeNull();
    for (const said of ['No', 'wrong job', 'it is the wrong one']) expect(jobReplyKind(said)).toBe('reject');
    expect(jobReplyKind('Sorry, which job?')).toBe('clarify');
    for (const said of ['Can you come Tuesday?', 'ok', 'Thanks, here is what we talked about'])
      expect(jobReplyKind(said)).toBeNull();
  });
  it('skips photos once received or declined', () => {
    const declined = fixture();
    recordFact(declined, { key: 'job_type', value: 'tile', source: thread(declined), by: 'scoping' });
    recordFact(declined, { key: 'location', value: 'NG7 2PQ', source: thread(declined), by: 'scoping' });
    recordFact(declined, { key: 'access', value: 'fine', source: thread(declined), by: 'scoping' });
    recordFact(declined, { key: 'someone_in', value: 'yes', source: thread(declined), by: 'scoping' });
    recordFact(declined, { key: 'media_declined', value: 'true', source: thread(declined), by: 'scoping' });
    expect(nextQuestion(declined)?.subject).toBe('timeframe');
    ask(declined, 'timeframe');
    expect(nextQuestion(declined)).toBeNull();
    const received = fixture('the tap', [
      { id: 'm1', kind: 'image', mime: 'image/png', path: '/tmp/x', url: null, description: null },
    ]);
    recordFact(received, { key: 'job_type', value: 'tile', source: thread(received), by: 'scoping' });
    recordFact(received, { key: 'location', value: 'NG7 2PQ', source: thread(received), by: 'scoping' });
    recordFact(received, { key: 'access', value: 'fine', source: thread(received), by: 'scoping' });
    recordFact(received, { key: 'someone_in', value: 'yes', source: thread(received), by: 'scoping' });
    expect(nextQuestion(received)?.subject).toBe('timeframe');
    ask(received, 'timeframe');
    expect(nextQuestion(received)).toBeNull();
  });
});

describe('regulated', () => {
  it('is gas and asbestos only; plumbing, roofing, structural and electrical are ours', () => {
    const t = (body: string): Turn => ({ ...fixture(body).turns[0]! });
    expect(regulated(t('my gas hob has stopped')).regulated).toBe(true);
    expect(regulated(t('there is asbestos in the garage roof')).regulated).toBe(true);
    expect(regulated(t('the boiler is making a noise')).regulated).toBe(true);
    expect(regulated(t('leaking pipe under the sink')).regulated).toBe(false);
    expect(regulated(t('a few roof tiles have slipped')).regulated).toBe(false);
    expect(regulated(t('a socket has stopped working and a wall needs a lintel')).regulated).toBe(false);
    expect(regulated(t('the boiler cupboard door is hanging off')).regulated).toBe(false);
  });
  // Answer 169, "Remove artex; only gas and asbestos": artex is work we do, on both matchers.
  it('takes artex as ours, and tells asbestos apart from gas so the gas line never answers it (service/hold-reasons.ts)', () => {
    for (const body of [
      'Can you skim over my artex ceiling?',
      'do I need an artex test first',
      'Could you remove the artex from my ceiling?',
    ]) {
      expect(regulatedMatch(body), body).toBeNull();
      expect(regulatedNotGasMatch(body), body).toBeNull();
    }
    for (const body of ['there is asbestos in the garage roof']) {
      expect(regulatedMatch(body), body).not.toBeNull();
      expect(regulatedNotGasMatch(body), body).not.toBeNull();
    }
    for (const body of [
      'my gas hob has stopped',
      'the boiler is making a noise',
      'My combi keeps losing pressure',
      'The pilot light keeps going out',
      'a socket has stopped working',
    ]) {
      expect(regulatedNotGasMatch(body), body).toBeNull();
    }
  });
  it("reads a combi, a pilot light and a flue beside a gas word as gas, but not a combi oven, microwave or drill, or a wood burner's flue", () => {
    const t = (body: string): Turn => ({ ...fixture(body).turns[0]! });
    for (const body of [
      'My combi keeps losing pressure',
      'My combi boiler is not firing up and there is no hot water',
      'I need a new cupboard built in the hall and my boiler serviced',
      'Fitted a new box shelf last week, now my boiler is leaking water',
      'The kitchen cupboard hinge is loose, and my combi keeps losing pressure',
      'can you box in the pipes under my boiler',
      "the combi's lost pressure again",
      'my combi flue is leaking',
      'the boiler flue is dripping',
      'the flue on my gas fire is loose',
      'The pilot light keeps going out',
      'both pilot lights are out',
    ]) {
      expect(regulated(t(body)).regulated, body).toBe(true);
    }
    for (const body of [
      'can you fit a combi oven',
      'my combi microwave bracket fell off',
      'can I borrow your combi drill',
      'the flue pipe on my wood burner',
      'the chimney flue needs sweeping',
      'Need the stove flue looked at',
      'the boiler cupboard needs a new door',
      'The door on my combi boiler cupboard has come off its hinges',
      'Can you build a casing for my combi',
      'my combination lock is stuck',
      'it has a big influence on the price',
    ]) {
      expect(regulated(t(body)).regulated, body).toBe(false);
    }
  });
});

describe('lexicon', () => {
  it('reads a money question but not an enquiry for a quote', () => {
    expect(moneyQuestionMatch('How much roughly?')).toBeTruthy();
    expect(moneyQuestionMatch('Can you do it any cheaper?')).toBeTruthy();
    expect(moneyQuestionMatch('Hi, can I get a quote for a leaking tap?')).toBeNull();
  });
  it('reads haggling in everyday words as money, but not job talk that looks like it', () => {
    for (const body of [
      'Is that the best you can do?',
      'Any wiggle room on that?',
      "That's a bit steep isn't it",
      'Can you do it for less than that?',
      'Would you do it for less than 150?',
      "That's a bit dear",
      "That's over my budget",
      'My budget is 200',
      "I'm on a tight budget",
      'Can you do it for £100?',
      'You quoted me £150, any cheaper?',
      'Someone else quoted me 80 for it',
      'Can you match 90?',
      'Could you do mates rates?',
      'Can I pay cash for less?',
      'Can you do any better on that?',
      'Can you go any lower?',
      'Can you go any lower on the price?',
      'Could you go any lower on the price?',
      'Can you go lower than 150?',
      'Is there any room to move on that?',
      'That seems a lot for a tap',
      'Any chance of a deal if I book two jobs?',
      'Do you do a pensioner rate?',
      'Can you do it for 100?',
      'Would you take 120?',
      'Can you accept 90?',
      'Would u take 80 cash?',
      'Can you knock a tenner off?',
      'Would you do 150 cash?',
      'Too pricey for me',
      'Can you meet me halfway?',
      'That is a bit steep for a tap',
      'Too dear for me',
      'Can you do it for less money?',
      'Is that negotiable?',
      'Can I pay in instalments?',
      'Could you knock some off?',
    ]) {
      expect(moneyQuestionMatch(body), body).toBeTruthy();
    }
    for (const body of [
      'Any news on the quote?',
      'Can you match the paint colour?',
      'Could you lower the shelf a bit?',
      "I'll take it",
      'The drip is a lot worse today',
      'Can you do any better than a patch repair?',
      "That's a lot better, thanks",
      "That's a lot of water",
      "It'll take 20 minutes",
      'Can you do it for 2 hours on Friday?',
      'Can you take 3 of the old doors away?',
      'Dear Ben, my tap drips',
      'Is there any room to move the wardrobe?',
      'Could you knock the old tiles off?',
      'I can take 2 photos when I get home',
      'It will take 2 people to lift',
      'Could you do it for 3 doors?',
      'Will it take 45?',
      'The job should take 30.',
      'the old shed can take 30.',
      'I can take 20 photos if you like',
      'what budget hinges do you use',
      'you quoted me last week for the shelves, can you also do the gate',
      'Can you do it for 10am?',
      "We'll go lower on the shelf height",
      'Sounds a lot like a washer',
      'The roof is quite steep, can you still do the gutters?',
      'the stairs are very steep',
      'The mirror is too high, could it go lower?',
      'Can you do the shelf for less than an hour?',
      'We paid for less work last time',
      'The roof is a bit steep, will you need scaffolding?',
      'Could you go lower with the TV bracket?',
      'Can the TV go any lower on the wall?',
      'Could the shelf go any lower?',
      'Can you go any lower with the TV bracket?',
    ]) {
      expect(moneyQuestionMatch(body), body).toBeNull();
    }
  });
  it('reads a call offer and its negation, and an ask of a subject outside a dismissive clause', () => {
    expect(offersCall('Happy to give you a quick call if easier.')).toBeTruthy();
    expect(offersCall("No problem, we won't call you, text is fine.")).toBeNull();
    expect(offersCall('Or I can ring you if that is easier?')).toBeTruthy();
    expect(offersCall('We can chat over the phone if you prefer.')).toBeTruthy();
    // A call that already happened, or was tried, is not an offer, and a question beside it is still about the job.
    expect(offersCall('As we discussed on the phone, could you send a photo?')).toBeNull();
    expect(offersCall('Great speaking to you on the phone.')).toBeNull();
    expect(offersCall('We tried to call you back but no luck.')).toBeNull();
    expect(scopingQuestionCount('As we discussed on the phone, could you send a photo?')).toBe(1);
    expect(offersCall('Happy to give you a quick call this morning if easier?')).toBeTruthy();
    expect(
      offersCall("We're trying to fit you in Thursday so Ben will call you tomorrow to confirm."),
    ).toBeTruthy();
    expect(offersCall('I tried to find a slot and can give you a ring later if easier?')).toBeTruthy();
    expect(scopingQuestionCount('I tried to find a slot and can give you a ring later if easier?')).toBe(0);
    expect(offersCall('As I said I can give you a ring tomorrow.')).toBeTruthy();
    expect(offersCall('I spoke to Ben and he will call you tomorrow.')).toBeTruthy();
    for (const offer of [
      'Ben tried to call you earlier and will ring you again',
      'Happy chatting on the phone if easier?',
      'Happy speaking to you on the phone if easier?',
      'As I mentioned earlier a quick call might help.',
    ])
      expect(offersCall(offer), offer).toBeTruthy();
    for (const past of [
      'Is that the door we talked about on the phone?',
      'Did you get the quote after we spoke on the phone?',
      'Did the photos I mentioned on the phone come through?',
      'As we discussed on the phone could you send a photo?',
      'Was it you I spoke to on the phone yesterday?',
    ]) {
      expect(offersCall(past), past).toBeNull();
      expect(scopingQuestionCount(past), past).toBe(1);
    }
    expect(offersCall('As we discussed yesterday on the phone, could you send a photo?')).toBeNull();
    expect(offersCall("We've spoken before on the phone.")).toBeNull();
    expect(scopingQuestionCount('Happy to give you a quick call this morning if easier?')).toBe(0);
    for (const past of [
      'As we spoke about on the phone, could you send a photo?',
      'As we talked about on the phone, could you send a photo?',
      'We spoke earlier on the phone.',
      'Thanks for chatting with me on the phone.',
    ])
      expect(offersCall(past), past).toBeNull();
    expect(scopingQuestionCount('As we spoke about on the phone, could you send a photo?')).toBe(1);
    expect(scopingQuestionCount('As we talked about on the phone, could you send a photo?')).toBe(1);
    expect(scopingQuestionCount('Want me to give you a call?')).toBe(0);
    expect(textAsks('If it is easy, could you send a photo?', 'media')).toBe(true);
    expect(textAsks('No worries about photos, what size is the tile?', 'media')).toBe(false);
    // Thanks for media in one clause and a job question in another is no ask for media.
    expect(textAsks('Thanks for sending the video, what size is the gap?', 'media')).toBe(false);
    expect(textAsks('Cheers for the photos, which wall is it going on?', 'media')).toBe(false);
    expect(textAsks('Thanks for the photo, could you send one of the whole door too?', 'media')).toBe(true);
    expect(textAsks('Thanks for the pics, could you pop another over of the hinge?', 'media')).toBe(true);
    expect(textAsks('Thanks for the photo. Could you send a video of it running?', 'media')).toBe(true);
    expect(textAsks('Whereabouts are you?', 'postcode')).toBe(true);
    expect(textAsks('Whereabouts does it catch when it sticks?', 'postcode')).toBe(false);
    expect(textAsks('Where is it sticking, top or side?', 'postcode')).toBe(false);
    expect(textAsks("What's your postcode?", 'postcode')).toBe(true);
    // The lead-time line (answer 140) says what the timing depends on; it asks nothing.
    expect(textAsks(DEFAULT_FIXED_LINES.lead_time, 'postcode')).toBe(false);
    expect(textAsks('It depends on where you are, what is your postcode?', 'postcode')).toBe(true);
    expect(
      scopingQuestionCount(
        'Got it. Where does it catch? Top or side? Happy to give you a quick call if easier?',
      ),
    ).toBe(2);
  });
});

describe('gas beside work we do (the ruling of 18 Sep 2026)', () => {
  it('takes the job type Scoping read as work we do only when it names none of the gas work', () => {
    expect(workBesideRegulated('boiler', 'repair a crack in the lounge ceiling')).toBe(
      'repair a crack in the lounge ceiling',
    );
    expect(workBesideRegulated('gas', 'put up two shelves')).toBe('put up two shelves');
    // A belt under the model, failing closed to the freeze.
    expect(workBesideRegulated('boiler', 'boiler removal and ceiling repair')).toBeNull();
    expect(workBesideRegulated('gas hob', 'hob replacement')).toBeNull();
    expect(workBesideRegulated('combi', 'new combi')).toBeNull();
    expect(workBesideRegulated('boiler', null)).toBeNull();
    expect(workBesideRegulated('boiler', '  ')).toBeNull();
  });
});

describe('optional timeframe', () => {
  it('asks once, never holds readiness, and skips a volunteered preference', () => {
    const file = fixture();
    recordFact(file, { key: 'job_type', value: 'leaking tap', source: thread(file), by: 'scoping' });
    recordFact(file, { key: 'location', value: 'NG9 2AB', source: thread(file), by: 'scoping' });
    ask(file, 'media');
    expect(nextQuestion(file)?.subject).toBe('timeframe');
    expect(readiness(file).ready).toBe(true);
    ask(file, 'timeframe');
    expect(nextQuestion(file)).toBeNull();
    answered(file, 'timeframe');
    expect(nextQuestion(file)).toBeNull();
    const other = fixture();
    recordFact(other, { key: 'job_type', value: 'leaking tap', source: thread(other), by: 'scoping' });
    recordFact(other, { key: 'location', value: 'NG9 2AB', source: thread(other), by: 'scoping' });
    recordFact(other, {
      key: 'customer_timeframe',
      value: JSON.stringify({ urgency: 'flexible', byDate: null, label: 'no rush' }),
      source: thread(other),
      by: 'scoping',
    });
    expect(nextQuestion(other)?.subject).not.toBe('timeframe');
  });
});
