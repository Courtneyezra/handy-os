/**
 * The journeys in the repository load, name only the drama customer, carry checkpoints written in
 * the customer's terms, and every photo they send is a committed free-licence file with its source
 * on record.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BOOKING_BEATS,
  checkpointsOf,
  JOURNEY_MEDIA_DIR,
  JOURNEYS_DIR,
  loadJourneys,
  validateJourney,
  type Beat,
  type Checkpoint,
  type Journey,
} from './journey-schema';
import {
  SANDBOX_EMAIL,
  SANDBOX_LANDLINE_E164,
  SANDBOX_PHONE_E164,
  SANDBOX_SECOND_PHONE_E164,
} from './sandbox-identity';

/** The first beat of a journey's first stage, and that beat's first checkpoint: what most cases here bend. */
const beatsOf = (j: Journey): Beat[] => j.stages[0]!.beats;
const firstBeat = (j: Journey): Beat => beatsOf(j)[0]!;
const firstCheckpoint = (j: Journey): Checkpoint => firstBeat(j).checkpoints![0]!;

const minimal = (over: Partial<Journey> = {}): Journey => ({
  id: 'j',
  title: 'a journey',
  kind: 'capability',
  persona: { name: 'Sam', about: 'a homeowner' },
  stages: [
    {
      id: 'one',
      title: 'first',
      beats: [
        {
          do: 'customer',
          text: 'hello',
          checkpoints: [{ id: 'replied', title: 'The customer gets a reply', replied: true }],
        },
      ],
    },
  ],
  ...over,
});

describe('journey files', () => {
  const loaded = loadJourneys();

  it('every journey in the repository is valid', () => {
    expect(loaded.problems).toEqual([]);
    expect(loaded.journeys.map((j) => j.id)).toEqual([
      'aftercare-claim-clarified',
      'aftercare-complaint-answered',
      'aftercare-complaint-chased',
      'aftercare-failed-completion',
      'aftercare-guarantee-claim',
      'aftercare-happy-check',
      'aftercare-review-and-referral',
      'ask-the-desk-bar',
      'ben-answers-the-customer-replies',
      'booked-job-questions',
      'booking-unclaimed-offer-round',
      'call-first',
      'complaint',
      'date-change',
      'dropped-claim',
      'easy-job-quoted-in-three-turns',
      'email-enquiry-quoted-by-email',
      'emergency-any-hour',
      'flexible-job-picked',
      'found-work-on-site',
      'goes-quiet-then-returns',
      'growth-draft-to-paid',
      'handyman-feed',
      'instant-booking-claimed',
      'knowledge-base-question',
      'landlord-asks-about-their-home',
      'landlord-files-a-paper',
      'landlord-several-properties',
      'materials-asked-twice',
      'named-offers-and-pick',
      'night-make-safe',
      'offer-lapses-after-a-day',
      'old-stop-new-enquiry',
      'price-haggle',
      'question-on-the-quote-turn',
      'quote-from-site-gas-work',
      'quote-from-site',
      'quote-revision',
      'quote-to-booking',
      'quoted-chat-closes-after-30-days',
      'returning-customer',
      'stop-and-opt-out',
      'team-paperwork-kept',
      'team-quality-feedback',
      'three-messages-at-once',
      'unclear-job-no-offers',
      'watch-clears-a-held-card',
      'web-form-lead',
      'yes-please-ring-me',
    ]);
  });

  it("the golden journey carries the captain's stages as customer picks revised them, each startable on its own", () => {
    const golden = loaded.journeys.find((j) => j.id === 'quote-to-booking')!;
    expect(golden.stages.map((s) => s.id)).toEqual([
      'first-contact',
      'explains-with-photos',
      'adds-more-work',
      'posted-before-booking',
      'quote-question',
      'books-handy-price',
      'booked-questions',
    ]);
    expect(golden.stages.slice(1).every((s) => !!s.seed)).toBe(true);
    expect(checkpointsOf(golden).length).toBeGreaterThanOrEqual(20);
  });

  it('no journey carries a phone number or an email that is not the sandbox identity', () => {
    const ours = new Set([
      SANDBOX_PHONE_E164,
      SANDBOX_SECOND_PHONE_E164,
      SANDBOX_LANDLINE_E164,
      SANDBOX_EMAIL.toLowerCase(),
    ]);
    for (const f of loaded.files) {
      const text = fs.readFileSync(path.join(JOURNEYS_DIR, f), 'utf8');
      const phones = text.match(/(?:\+44|\b0)\d[\d ]{8,12}\d/g) ?? [];
      const emails = text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/g) ?? [];
      expect(
        [...phones.map((p) => p.replace(/\s/g, '')), ...emails.map((e) => e.toLowerCase())].filter(
          (x) => !ours.has(x),
        ),
        f,
      ).toEqual([]);
    }
  });

  it('every photo a journey sends is committed, small, and has its source and licence on record', () => {
    const mediaDir = JOURNEY_MEDIA_DIR;
    const readme = fs.readFileSync(path.join(mediaDir, 'README.md'), 'utf8');
    const named = new Set(
      loaded.journeys.flatMap((j) =>
        j.stages.flatMap((s) => s.beats.flatMap((b) => (b.do === 'customer' ? (b.media ?? []) : []))),
      ),
    );
    expect(named.size).toBeGreaterThan(0);
    for (const file of fs.readdirSync(mediaDir).filter((f) => f !== 'README.md')) {
      expect(readme, `${file} has no row in the media README`).toContain(`\`${file}\``);
      expect(fs.statSync(path.join(mediaDir, file)).size, `${file} is over 300 KB`).toBeLessThan(300 * 1024);
    }
    for (const file of named) expect(fs.existsSync(path.join(mediaDir, file)), file).toBe(true);
  });
});

describe('validateJourney', () => {
  it('accepts a minimal journey', () => {
    expect(validateJourney(minimal())).toEqual([]);
  });

  it("refuses a checkpoint written in the desk's own parts, so a journey survives a different design", () => {
    const j = minimal();
    firstCheckpoint(j).title = 'The scoping specialist asks a question';
    expect(validateJourney(j).join('\n')).toMatch(/names a part of the desk \(specialist\)/);
    const k = minimal();
    Object.assign(firstCheckpoint(k), { lanes: ['scoping'] });
    expect(validateJourney(k).join('\n')).toMatch(/lanes is not a field a checkpoint scores/);
  });

  it('refuses a journey that proves nothing, a later stage with no seed, and a beat that is neither scripted nor played, and takes one that is both', () => {
    const none = minimal();
    delete firstBeat(none).checkpoints;
    expect(validateJourney(none).join('\n')).toMatch(/no beat carries a checkpoint/);
    const unseeded = minimal({
      stages: [...minimal().stages, { id: 'two', title: 'second', beats: [{ do: 'run' }] }],
    });
    expect(validateJourney(unseeded).join('\n')).toMatch(/every stage after the first needs a seed/);
    // Text for the scripted door and a goal for an AI-played customer may sit on one beat.
    const both = minimal();
    Object.assign(firstBeat(both), { goal: 'say hello' });
    expect(validateJourney(both)).toEqual([]);
    // A photo with no words is a scripted message of its own; with no words and no photo it is nothing.
    const photoOnly = minimal();
    delete (firstBeat(photoOnly) as { text?: string }).text;
    Object.assign(firstBeat(photoOnly), { media: ['dripping-tap.jpg'] });
    expect(validateJourney(photoOnly, JOURNEY_MEDIA_DIR).join('\n')).not.toMatch(/or media alone/);
    const empty = minimal();
    delete (firstBeat(empty) as { text?: string }).text;
    expect(validateJourney(empty).join('\n')).toMatch(/or media alone/);
  });

  it('takes a start (the door and its seed), a later turn on another channel and the rulings a checkpoint cites, and refuses the wrong shapes of each', () => {
    const form = minimal({ start: { door: 'form', postcode: 'NG9 2AB', seed: { whatsapp: true } } });
    firstCheckpoint(form).rulings = [250, 176];
    beatsOf(form).push({
      do: 'customer',
      text: 'following up',
      channel: 'sms',
      checkpoints: [{ id: 'again', title: 'A reply', replied: true }],
    });
    expect(validateJourney(form)).toEqual([]);
    const seededToo = minimal({ start: { door: 'sms' } });
    seededToo.stages[0]!.seed = { thread: [{ from: 'customer', text: 'hello' }] };
    expect(validateJourney(seededToo).join('\n')).toMatch(
      /through its start or from its first stage's seed, not both/,
    );
    const badDoor = minimal({ start: { door: 'carrier pigeon' as never } });
    expect(validateJourney(badDoor).join('\n')).toMatch(
      /start.door must be one of whatsapp, sms, form, email/,
    );
    const notFirst = minimal({
      start: { door: 'sms' },
      stages: [
        {
          id: 'one',
          title: 'first',
          beats: [{ do: 'run', checkpoints: [{ id: 'r', title: 'A reply', replied: true }] }],
        },
      ],
    });
    expect(validateJourney(notFirst).join('\n')).toMatch(/begins with a customer beat/);
    const channelOnFirst = minimal({ start: { door: 'sms' } });
    Object.assign(firstBeat(channelOnFirst), { channel: 'email' });
    expect(validateJourney(channelOnFirst).join('\n')).toMatch(/carries no channel of its own/);
    const mediaOnFirst = minimal({ start: { door: 'whatsapp', seed: { optOut: 'marketing' } } });
    Object.assign(firstBeat(mediaOnFirst), { media: ['tap.jpg'] });
    expect(validateJourney(mediaOnFirst).join('\n')).toMatch(/POST \/start, which carries no photos/);
    const smsMedia = minimal();
    beatsOf(smsMedia).push({
      do: 'customer',
      text: 'pic',
      channel: 'sms',
      media: ['x.jpg'],
      checkpoints: [{ id: 'm', title: 'A reply', replied: true }],
    });
    expect(validateJourney(smsMedia).join('\n')).toMatch(/an SMS cannot carry media/);
    const burst = minimal();
    beatsOf(burst).push({
      do: 'customer',
      text: 'They are oak',
      burst: ['about 90cm each', 'going on the chimney breast wall'],
      checkpoints: [{ id: 'b', title: 'A reply', replied: true }],
    });
    expect(validateJourney(burst)).toEqual([]);
    const smsBurst = minimal();
    beatsOf(smsBurst).push({
      do: 'customer',
      text: 'oak',
      channel: 'sms',
      burst: ['90cm'],
      checkpoints: [{ id: 'b', title: 'A reply', replied: true }],
    });
    expect(validateJourney(smsBurst).join('\n')).toMatch(/a burst follows a scripted WhatsApp message/);
    const emptyBurst = minimal();
    beatsOf(emptyBurst).push({
      do: 'customer',
      text: 'oak',
      burst: [' '],
      checkpoints: [{ id: 'b', title: 'A reply', replied: true }],
    });
    expect(validateJourney(emptyBurst).join('\n')).toMatch(/burst must be the further messages' words/);
    const burstOnFirst = minimal({ start: { door: 'whatsapp' } });
    Object.assign(firstBeat(burstOnFirst), { burst: ['more'] });
    expect(validateJourney(burstOnFirst).join('\n')).toMatch(/POST \/start, which carries one message/);
    const badRulings = minimal();
    Object.assign(firstCheckpoint(badRulings), { rulings: ['answer 4'] });
    expect(validateJourney(badRulings).join('\n')).toMatch(/rulings must be the answer numbers/);
    const onlyRulings = minimal();
    firstBeat(onlyRulings).checkpoints![0] = { id: 'r', title: 'A reply', rulings: [4] };
    expect(validateJourney(onlyRulings).join('\n')).toMatch(/names nothing to score/);
  });

  it('takes a handyman approval that changes times and materials or asks for what is not his, and the offer checkpoints (WP6)', () => {
    const j = minimal({ fixture: 'offer-sequence' });
    beatsOf(j).push({
      do: 'handyman_approve',
      lines: [
        { line: 'tap', minutes: 75, addMaterials: [{ sku: 'MAT-PTFE', quantity: 1 }] },
        { line: 'shelves', remove: true },
        { line: 'tap', assumptions: ['No valve'] },
        { line: 'shelves', sendToBen: true },
      ],
      checkpoints: [
        {
          id: 'offers',
          title: 'One at a time',
          offersMade: 2,
          offerOpen: true,
          handymanHolds: false,
          approvedByHandyman: false,
          refusedWithReason: true,
        },
      ],
    });
    expect(validateJourney(j)).toEqual([]);
    const bad = minimal();
    beatsOf(bad).push({
      do: 'handyman_approve',
      lines: [{ line: 'tap' }, { line: 'tap', addMaterials: [{ sku: 'MAT-PTFE', quantity: 0 }] }] as never,
      checkpoints: [{ id: 'o', title: 'Offers', offersMade: -1, offerOpen: 'yes' as never }],
    });
    const problems = validateJourney(bad).join('\n');
    expect(problems).toMatch(/lines must be \[\{ line, minutes\?/);
    expect(problems).toMatch(/offersMade must be a whole number from 0/);
    expect(problems).toMatch(/offerOpen must be true or false/);
  });

  it('takes each booking beat with a bookingActed checkpoint, and refuses a blank one', () => {
    for (const kind of BOOKING_BEATS) {
      const j = minimal();
      beatsOf(j).push({
        do: kind,
        checkpoints: [{ id: 'acted', title: 'The booking skill acted', bookingActed: 'ask_paid_day' }],
      });
      expect(validateJourney(j), kind).toEqual([]);
    }
    const blank = minimal();
    beatsOf(blank).push({
      do: 'pick_paid_day',
      checkpoints: [{ id: 'acted', title: 'Acted', bookingActed: ' ' }],
    });
    expect(validateJourney(blank).join('\n')).toMatch(/bookingActed names the recorded tools/);
  });

  it('refuses a checkpoint on a beat that shows the customer nothing, a bad regex and a repeated id', () => {
    const j = minimal();
    beatsOf(j).push({
      do: 'clock',
      hours: 2,
      checkpoints: [{ id: 'replied', title: 'A reply', replied: true, says: ['('], quoteLines: ['['] }],
    });
    const problems = validateJourney(j).join('\n');
    expect(problems).toMatch(/clock shows the customer nothing/);
    expect(problems).toMatch(/checkpoint id is used twice/);
    expect(problems).toMatch(/says holds a regex that does not compile/);
    expect(problems).toMatch(/quoteLines holds a regex that does not compile/);
  });

  it('takes a call placed and then recorded under one run name, and refuses a nameless run or a missing recording', () => {
    const ok = minimal();
    beatsOf(ok).push(
      { do: 'ben_place_call', run: 'attempt' },
      { do: 'ben_record_call', run: 'attempt', recording: 'call-first-lead' },
    );
    expect(validateJourney(ok)).toEqual([]);
    const bad = minimal();
    beatsOf(bad).push(
      { do: 'ben_place_call', run: 'Not A Slug' },
      { do: 'ben_record_call', run: 'attempt', recording: 'no-such-recording' },
    );
    const problems = validateJourney(bad).join('\n');
    expect(problems).toMatch(/ben_place_call needs the run's name/);
    expect(problems).toMatch(/recording no-such-recording has no twilio.json/);
  });

  it('lets a beat that shows the customer nothing carry checks of the record alone, and no reply check', () => {
    const ok = minimal();
    beatsOf(ok).push({
      do: 'book_callback',
      checkpoints: [
        {
          id: 'kept',
          title: 'Kept',
          callback: { open: true, atAgreedTime: true },
          seededQuoteKept: true,
          quoteVersionsWritten: 0,
        },
      ],
    });
    expect(validateJourney(ok)).toEqual([]);
    const bad = minimal();
    beatsOf(bad).push({
      do: 'book_callback',
      checkpoints: [{ id: 'kept', title: 'Kept', seededQuoteKept: true, replied: true }],
    });
    expect(validateJourney(bad).join('\n')).toMatch(/book_callback shows the customer nothing/);
  });

  it('refuses a callback check that asks nothing or asks what it cannot read', () => {
    const j = minimal();
    beatsOf(j).push(
      { do: 'book_callback', checkpoints: [{ id: 'empty', title: 'Empty', callback: {} }] },
      {
        do: 'callback_follow_up_rings',
        checkpoints: [
          {
            id: 'wrong',
            title: 'Wrong',
            callback: { open: 'yes', followUpRang: true, callsPlaced: -1, followUpRangWithinSeconds: 1.5 },
          } as unknown as Checkpoint,
        ],
      },
    );
    const problems = validateJourney(j).join('\n');
    expect(problems).toMatch(/empty: callback must say what to check of the booked callback/);
    for (const field of ['open', 'followUpRang', 'callsPlaced', 'followUpRangWithinSeconds'])
      expect(problems).toContain(`callback.${field} is not a check of the booked callback`);
  });

  it('arms a model fault on the draft or on the desk’s reading, and refuses anything else', () => {
    const armed = (on: string) => {
      const j = minimal();
      beatsOf(j)[0] = {
        ...firstBeat(j),
        modelFails: { status: 503, error: 'the gateway answered 503', calls: 1, on },
      } as Beat;
      return validateJourney(j).join('\n');
    };
    expect(armed('reading')).toBe('');
    expect(armed('draft')).toBe('');
    expect(armed('router')).toMatch(/modelFails needs .* the draft or the reading/);
  });

  it('diagnoses a null checkpoint beside a record check', () => {
    const j = minimal();
    beatsOf(j).push({
      do: 'clock',
      hours: 2,
      checkpoints: [
        null as unknown as Checkpoint,
        { id: 'which', title: 'Some callback', callback: { open: true } },
      ],
    });
    const problems = validateJourney(j).join('\n');
    expect(problems).toMatch(/a checkpoint must be an object/);
    expect(problems).toMatch(/clock shows the customer nothing/);
  });
});
