/**
 * The matchers the guards and the holds read (plan item R4): the parts of a turn a hold names, the
 * voice rules in code, the rule-based come-back classifier, and what a turn's own words can answer.
 *
 * Lifted from handyservices-app `server/comms-v2/desk/lexicon.test.ts`, whole.
 */
import { describe, expect, it } from 'vitest';
import {
  angerMatch,
  bannedWordMatch,
  bareQuoteRequest,
  comesBackMatch,
  complaintMatch,
  contentWords,
  deferralOf,
  moneyBesidePaying,
  moneyIsTermsOrHaggle,
  moneyPart,
  statesSupply,
  moneyQuestionMatch,
  partFor,
  partHeldBy,
  RE_BUSINESS_CLAIM,
  refundMatch,
  regulatedMatch,
  sentenceThanks,
  stressMatch,
  textAsks,
  textThanks,
  thirdPersonMatch,
  trustDoubtMatch,
  turnCanAnswer,
  turnParts,
} from './lexicon';

describe('the parts of a turn', () => {
  it('splits a turn into the questions it asks, and names the money part on its own (the two-part turn of 23 Sep 2026)', () => {
    const two = 'is the new tap itself included in the price? and can you do it cheaper for cash?';
    expect(turnParts(two)).toEqual([
      'is the new tap itself included in the price?',
      'can you do it cheaper for cash?',
    ]);
    expect(moneyPart(two)).toBe('can you do it cheaper for cash?');
    expect(turnParts('and is the waste pipe included? also can you do cash price?')).toEqual([
      'is the waste pipe included?',
      'can you do cash price?',
    ]);
    expect(moneyPart('and is the waste pipe included? also can you do cash price?')).toBe(
      'can you do cash price?',
    );
    expect(
      turnParts('Hi, can you put up a bathroom shelf for me? Do you supply the brackets yourself?'),
    ).toEqual(['can you put up a bathroom shelf for me?', 'Do you supply the brackets yourself?']);
    // A one-part turn is its own part; a greeting or a thanks is no part.
    expect(turnParts('can you bring one?')).toEqual(['can you bring one?']);
    expect(moneyPart('can you bring one?')).toBe('can you bring one?');
    expect(turnParts('Thanks! Is the £120 still ok?')).toEqual(['Is the £120 still ok?']);
    expect(partFor('Can you fix my tap and do you work weekends?', 'weekends')).toBe('do you work weekends?');
    // A price asked second is its own part (5.3): read as one part, a hold on what the line includes held the price too.
    expect(turnParts('What does that include, and how much is that line?')).toEqual([
      'What does that include,',
      'how much is that line?',
    ]);
    expect(partFor('What does that include, and how much is that line?', 'include')).toBe(
      'What does that include,',
    );
    expect(
      turnParts("what's included in the tap replacement bit and how much is that part on its own?"),
    ).toEqual(["what's included in the tap replacement bit", 'how much is that part on its own?']);
  });
  it("tells which part a hold stands for, by the same words, one inside the other, or most of the shorter one's content words", () => {
    expect(partHeldBy('can you do it cheaper for cash?', 'can you do it cheaper for cash?')).toBe(true);
    expect(
      partHeldBy('is the new tap itself included in the price?', 'can you do it cheaper for cash?'),
    ).toBe(false);
    // One shared word, the job's own noun, does not make a long part the held one (the golden journey, stage 6).
    expect(
      partHeldBy(
        'does the tap replacement include fitting and everything, or is that separate?',
        'how much is just the tap itself?',
      ),
    ).toBe(false);
    expect(partHeldBy('do you also do gutters?', 'do you do gutter cleaning')).toBe(true);
    // A short question still matches a lane's longer, paraphrased label of it.
    expect(partHeldBy('Are you insured?', 'public liability insured')).toBe(true);
    expect(partHeldBy('areas?', 'areas covered')).toBe(true);
    expect(partHeldBy('Do you supply the brackets yourself?', 'do you supply brackets')).toBe(true);
    expect(
      partHeldBy(
        'Can you bring one with you?',
        "No I haven't got one yet, the old one broke last week. Can you bring one with yo",
      ),
    ).toBe(true);
    expect(contentWords("Supply of the new mixer tap isn't included")).toEqual(
      new Set(['supply', 'mixer', 'tap', 'includ']),
    );
  });
  it('names the question a put-off is about', () => {
    expect(
      deferralOf("Sure, I'll check on that and come back to you.", 'Can you fit a shelf? Are you insured?'),
    ).toEqual({ words: "I'll check on that and come back", part: 'Are you insured?' });
    expect(deferralOf("I'll have a look and get back to you.", 'Can you fit a shelf?')).toBeNull();
  });
});

describe('the voice in code', () => {
  it('the banned words (tone rule T12), whole words only', () => {
    for (const [text, hit] of [
      ['All the best', 'best'],
      ['We offer solutions and more', 'solutions'],
      ["I'd be happy to help", "I'd be happy to"],
      ['open 24/7', '24/7'],
      ['100% sure', '100%'],
      ['Shelves, tiling etc.', 'etc.'],
      ['same day guaranteed', 'same day guaranteed'],
      ['the bestest', null],
      ['Thanks for the quick reply', null],
    ] as const) {
      expect(bannedWordMatch(text), text).toBe(hit);
    }
  });
  it('the third person (tone rule T8), with "Ben here" as the first person it is', () => {
    expect(thirdPersonMatch('Ben here from Handy Services')).toBeNull();
    expect(thirdPersonMatch("Good question, that one's for Ben to confirm!")).toBe('Ben');
    expect(thirdPersonMatch('the team will be in touch')).toBe('the team');
    expect(thirdPersonMatch("That's Ben's call")).toBe("Ben's");
    expect(thirdPersonMatch('I can do that for you')).toBeNull();
  });
  it('the come-back classifier (X29): a subject, a future and a putting-off verb, a hand-over to Ben, or a wait for an answer', () => {
    for (const bad of [
      "Good question, that one's for Ben to confirm!",
      "I'll check with the supplier and let you know",
      'Bear with me on that one',
      "I'll double check that for you",
      "Once I've checked the diary I will confirm",
      'I will ask Ben about the socket',
      'Someone will get back to you',
      'That will be confirmed shortly',
      "I'll keep you posted",
    ]) {
      expect(comesBackMatch(bad), bad).not.toBeNull();
    }
    for (const fine of [
      "I'll put the quote together and send it over",
      "Happy to give you a quick call if that's easier",
      'That price covers the fitting itself, not the tap.',
      'We can fit that on Tuesday',
      'Whereabouts are you?',
    ]) {
      expect(comesBackMatch(fine), fine).toBeNull();
    }
  });
  it('the widened claim lexicon (answer 140) reads supply, inclusion and payment claims, and not a question about the job', () => {
    for (const claim of [
      "Usually it's supplied by the customer",
      "fitting's covered but the key safe itself isn't supplied by me",
      'That price covers the fitting itself, not the tap.',
      "Supply of the new mixer tap isn't included",
      "We don't do gas work",
      'We take cash on the day',
      'no VAT',
    ]) {
      expect(RE_BUSINESS_CLAIM.test(claim), claim).toBe(true);
    }
    for (const plain of [
      'What is the wall made of?',
      'Happy to help with the shelf!',
      'Do you already have a key safe, or do you need to get one?',
      'Whereabouts are you?',
    ]) {
      expect(RE_BUSINESS_CLAIM.test(plain), plain).toBe(false);
    }
  });
});

describe('what a turn can answer', () => {
  it('stores an answer only where the words could carry it (the wrong answer stored on parking, R3 round 9)', () => {
    expect(turnCanAnswer('access', 'outside tap and socket in garage available')).toBe(false);
    expect(turnCanAnswer('access', 'you can park right outside')).toBe(true);
    expect(turnCanAnswer('access', 'Yes parking on the road')).toBe(true);
    expect(turnCanAnswer('someone_in', "I'll be in all day")).toBe(true);
    expect(turnCanAnswer('someone_in', 'water is in the garage')).toBe(false);
    expect(turnCanAnswer('someone_in', 'there is a key safe by the door')).toBe(true);
    expect(turnCanAnswer('postcode', 'NG9 2AB')).toBe(true);
    expect(turnCanAnswer('postcode', 'the tap is dripping')).toBe(false);
    expect(turnCanAnswer('media', 'photo attached')).toBe(true);
    expect(turnCanAnswer('media', 'ok', true)).toBe(true);
    expect(turnCanAnswer('media', 'ok')).toBe(false);
    expect(turnCanAnswer('job', 'anything at all')).toBe(true);
  });
});

describe('money words the quote itself will not settle (`§nets` R2; answer 164)', () => {
  it('"how much?" about the jobs listed is money the quote answers; a fee, a rate, a deposit, a discount or a haggle is Ben\'s before any quote', () => {
    for (const text of [
      'How much for both?',
      'Roughly how much would that be?',
      'What would that cost?',
      'Can you give me a ballpark?',
    ]) {
      expect(moneyQuestionMatch(text), text).toBeTruthy();
      expect(moneyIsTermsOrHaggle(text), text).toBe(false);
    }
    for (const text of [
      'Do you charge a call-out fee?',
      'What is your hourly rate?',
      'Is there a deposit?',
      'Any discount for cash?',
      'Is that the best you can do?',
      'Would you take 120?',
    ]) {
      expect(moneyQuestionMatch(text), text).toBeTruthy();
      expect(moneyIsTermsOrHaggle(text), text).toBe(true);
    }
  });
});

describe('a bare quote request lists no job (answer 164)', () => {
  it('matches only a turn that is nothing but a request for a quote, a price or an estimate', () => {
    for (const text of [
      'Hi, can I get a quote please?',
      'quote please',
      'I need a quote',
      'Can you give me a price?',
      'Looking for an estimate',
      'Are you able to quote?',
      'Hello there, could we have a rough quote? Thanks',
    ]) {
      expect(bareQuoteRequest(text), text).toBe(true);
    }
    for (const text of [
      'Fence panel blown down and the side gate is hanging off, NG7 1AA',
      'Can I get a quote for a leaking tap?',
      'Quote for two doors please',
      'Hi, can I get a quote please? The fence is down',
      'Hi',
      'How much?',
      '',
    ]) {
      expect(bareQuoteRequest(text), text).toBe(false);
    }
  });
});

describe('what a reply asks, as the ask ledger records it for every customer', () => {
  it('media and access keep the sentence-wide reading: an asking word anywhere in the sentence', () => {
    expect(textAsks('When you get a chance, a photo of the gate would be great.', 'media')).toBe(true);
    expect(textAsks('For parking, is it on-street?', 'access')).toBe(true);
  });

  it("so does the postcode: an ordinary customer's postcode ask is recorded as it always was", () => {
    expect(textAsks('When you get a chance, the postcode for the job would be handy.', 'postcode')).toBe(
      true,
    );
  });
});

describe('the R13 belts (`§nets` R13; answers 212, 238): each written for precision, so a plain enquiry fires none', () => {
  it('a complaint is about our work, our visit or our service, never a bare bad word about the job to be done', () => {
    for (const text of [
      'Your last job was rubbish, I want it redone',
      'Honestly the last visit was a shambles, I am not happy',
      'I want to complain about the fitter',
      'Really disappointed with the finish on the bathroom',
      'The work was shoddy and he left a mess',
      'Your guy scratched my new floor',
      'Poor workmanship on the door, it does not close',
      'I will be reporting this to trading standards',
      'Not impressed with the service to be honest',
      'I would like to make a formal complaint about the job',
      'This is a complaint about the fitter you sent',
      'Complaint: the tiles are cracked already',
      'The shelf you put up has fallen down, I want it redone',
      'The fitter was useless',
      'you fixed the tap and the tap needs redoing',
      'You fitted our fence, now the fence needs redoing',
      'you fixed the tap, now the tap needs redoing',
      'The work was shoddy, the paint is peeling on the old door you painted',
      'I am unhappy with the job, the tiles are coming off with the old grout',
      'The job was terrible and the finish on the old skirting is worse',
      'The shelf you fitted last month fell down and I am not happy about it.',
      'the shelf you put up has fallen off, not happy',
      'The shelf you put up last week has fallen off the wall, not happy at all',
    ])
      expect(complaintMatch(text), text).not.toBeNull();
    for (const text of [
      'Hi, you replaced my kitchen tap a while back. Now a bathroom tile has cracked, could you quote to replace it?',
      'You fitted our shelves last year! Now a bathroom tile is broken.',
      'You repaired our gate last year? Now a bathroom tile is leaking.',
      'You replaced my kitchen tap last year\nNow a bathroom tile has cracked.',
      'Hi, can you quote for a fence panel? The old one is in a terrible state. NG7 1AA',
      'The wall is in an awful state, can you plaster it?',
      'No complaints about the last job, can you do the gutters too?',
      "Can't complain about the price. When can you come?",
      'The weather has been terrible, is Tuesday still on?',
      'The old shelf fell down, can you put a new one up?',
      'My landlord is rubbish at getting things fixed, can you help?',
      'The last handyman did a terrible job on our bathroom tiles, need it redone. Can you quote?',
      'Previous builder botched the fitting',
      'The fence is in a terrible state, the fitting came loose',
      'My neighbour complained about the fence',
      'Tenant is unhappy with the state of the door',
      'Shoddy work by the last guy, can you quote to fix?',
      'Poor finish on the old skirting, can you redo it?',
      'Honestly terrible work by the previous owner',
      'Do you think the grout is shoddy?',
      'As you can see it is terrible, can you fix it?',
      'I was unhappy with the last quote I got elsewhere',
      'Our neighbour made a complaint about the hedge, can you trim it?',
      'The council made a complaint about our fence, can you replace it?',
      'You put up shelves in the lounge last year, I want them done again in the bedroom',
      'You fitted our kitchen, we need that done again at our new house',
      'You fitted our kitchen last year, now we need the bathroom redone',
      'Ben fixed our gate, we also need the fence put right',
      'you fixed the tap and I need the sink redone',
      'I want to raise a complaint with my landlord about the damp, can you quote?',
      'We need to make a complaint to the council about the fence, can you give us a report?',
      "I'm going to file a complaint with the council about next door's extension, can you measure it?",
      'We had a complaint from our neighbour about the hedge, can you trim it?',
      'Are you insured?',
    ])
      expect(complaintMatch(text), text).toBeNull();
  });
  it("a refund is money back asked for, not a deposit's terms", () => {
    for (const text of [
      'I want a refund for the work you did',
      'I want my money back',
      'I will do a chargeback',
      'Can I get the deposit refunded, the job never happened',
      'I would like my money back',
      'Money back please',
    ])
      expect(refundMatch(text), text).not.toBeNull();
    for (const text of [
      'Is the deposit refundable?',
      'Do I get a refund if I cancel?',
      'What is your refund policy?',
      'How much for both?',
      'Do you offer a money back guarantee?',
      'Can I get money back guarantee',
    ])
      expect(refundMatch(text), text).toBeNull();
  });
  it('a trust doubt is a scam worry or a doubt we are who we say; insurance and reviews are general questions', () => {
    for (const text of [
      'How do I know you are not a scam?',
      'Is this even a real company?',
      'Are you legit?',
      'This sounds a bit dodgy to be honest',
      'How do I know you are who you say you are?',
      'Sounds too good to be true',
      'Is this a scam?',
      'You lot are scammers',
    ])
      expect(trustDoubtMatch(text), text).not.toBeNull();
    for (const text of [
      'Are you insured?',
      'Do you have any reviews I can look at?',
      'Is this a proper firm?',
      'Is the tap a real Bristan one or a copy?',
      'Are you able to come Tuesday?',
      'Is this real damp or just condensation?',
      'Is that genuine oak or veneer?',
      'I was scammed by a builder last year, can you finish the job he left?',
      'This is a scam-proof lock?',
    ])
      expect(trustDoubtMatch(text), text).toBeNull();
  });
  it("anger is aimed at us or the job, not an intensifier or a haggle (open question CF10's default)", () => {
    for (const text of [
      'This is an absolute joke, when are you actually coming?',
      'I am absolutely furious with you lot',
      'Are you having a laugh?',
      'You are taking the piss now',
      'Fucking useless service',
      'Pissed off that nobody turned up',
      'I am sick of chasing you',
      'Disgusting way to treat a customer',
      'What the hell is going on with my quote',
    ])
      expect(angerMatch(text), text).not.toBeNull();
    for (const text of [
      'It is bloody freezing in here, can you look at the radiator?',
      'A hell of a job you did on the decking, thanks!',
      'That price is ridiculous, can you do it cheaper?',
      'I am not angry, just want to know when you can come',
      'The shed is in a bit of a state, can you have a look?',
      'Cheers Ben, top job',
      'Can you quote for the fence panel? NG7 1AA',
      "I'm sick of this dripping tap, can you replace it?",
      'Fed up with the damp in the kitchen',
      'The bathroom is disgusting after the tenants left, can you regrout it?',
    ])
      expect(angerMatch(text), text).toBeNull();
  });
  it("stress is what the customer says they are under, not the job's urgency", () => {
    for (const text of [
      'I am so stressed about this, the tenants move in Friday',
      'Honestly I am at my wits end with this leak',
      'Getting really anxious about the state of the bathroom',
      'We are desperate, no idea who else to call',
      'I am panicking a bit, the buyers come round tomorrow',
      "It's been a nightmare, please help",
      'It has been an absolute nightmare, please help us',
      "It's been a nightmare, please help\nThanks, Sarah",
      "It's been a nightmare, please help?",
      "I can't cope with this on top of everything",
    ])
      expect(stressMatch(text), text).not.toBeNull();
    for (const text of [
      'It is quite urgent, can you come asap?',
      'The door is a nightmare to shut in the damp, can you plane it?',
      'Not stressed about the date, whenever suits',
      'Anxious to get it done before the tenants arrive, can you do next week?',
      'The bolt is under a lot of stress, should it be thicker?',
      'Can you quote for a fence panel? NG7 1AA',
      'Desperately need someone to fix the cupboard door',
      'The garden is a real nightmare, can you clear it?',
      'The garden has been a nightmare to keep tidy, can you clear it?',
      'The previous tenants have been a real nightmare',
      "Our garden is overgrown, it's been a nightmare to keep tidy, can you clear it?",
      "it's been a nightmare, please can you quote the garden",
      'It has been an absolute nightmare, please can you help',
      "Our garden is overgrown, it's been a nightmare, could you help clear it?",
      "it's been a nightmare, can you help with the garden",
      "it's been a nightmare, help with the garden would be great",
    ])
      expect(stressMatch(text), text).toBeNull();
  });
  it('none of the five reads gas or money, and the regulated belt is untouched by them', () => {
    const gas = 'My gas hob is not lighting';
    expect(regulatedMatch(gas)).toBe('gas hob');
    for (const m of [complaintMatch, refundMatch, trustDoubtMatch, angerMatch, stressMatch])
      expect(m(gas), m.name).toBeNull();
    expect(moneyQuestionMatch('I want my money back')).toBeNull();
  });
});

describe('a thanks read for its subject (`§drift` row 116)', () => {
  it("reads gratitude and the subject's words in one clause", () => {
    expect(sentenceThanks('Thanks for the postcode, Sam.', 'postcode')).toBe(true);
    expect(sentenceThanks('Cheers for the address.', 'postcode')).toBe(true);
    expect(sentenceThanks('Cheers for letting me know about the parking.', 'access')).toBe(true);
    expect(sentenceThanks('Thanks for confirming someone will be in.', 'someone_in')).toBe(true);
    expect(sentenceThanks("Thanks for letting me know you'll be in.", 'someone_in')).toBe(true);
    expect(sentenceThanks('Thanks for the extra details.', 'job')).toBe(true);
    expect(sentenceThanks('Thanks for sending the video over.', 'media')).toBe(true);
    expect(sentenceThanks('Much appreciated, the photos show it well.', 'media')).toBe(false);
  });
  it('does not read a place as someone being in, a thanks for one subject as another, or a dismissal as a thanks', () => {
    expect(sentenceThanks('Thanks for the photo, you are in NG9.', 'someone_in')).toBe(false);
    expect(sentenceThanks('Thanks for the photo, you are in NG9.', 'media')).toBe(true);
    expect(sentenceThanks('Thanks for the postcode.', 'media')).toBe(false);
    expect(sentenceThanks('Thanks, no need for photos.', 'media')).toBe(false);
    expect(sentenceThanks('Thanks for getting in touch about the tap.', 'job')).toBe(false);
    expect(sentenceThanks('Your postcode is on the quote, thanks.', 'postcode')).toBe(false);
    expect(
      sentenceThanks('Thanks Sam, could you send the full new address with the postcode?', 'postcode'),
    ).toBe(false);
    expect(sentenceThanks('Thanks, could you send the measurements?', 'job')).toBe(false);
    expect(sentenceThanks('Thanks for the photos, I have noted the new address.', 'media')).toBe(true);
    expect(sentenceThanks('Thanks for the photos, I have noted the new address.', 'postcode')).toBe(false);
    expect(textThanks('Thanks Sam, could you send the full new address with the postcode?', 'postcode')).toBe(
      false,
    );
    // Across sentences the thanks and the word part company.
    expect(textThanks('Thanks Sam. Your postcode is NG9 2AB.', 'postcode')).toBe(false);
    expect(textThanks('Got it.\n\nThanks for the postcode.', 'postcode')).toBe(true);
  });
  it("reads a person's prose the same way: the thanks and the word must fall in one clause", () => {
    expect(textThanks('Thanks for the postcode Sam, I will be round Tuesday.', 'postcode')).toBe(true);
    expect(textThanks('Thanks Sam, what is your postcode?', 'postcode')).toBe(false);
    expect(textThanks('Thanks, and the photo is clear enough.', 'media')).toBe(false);
    expect(textThanks('Cheers for the photo.', 'media')).toBe(true);
    expect(textThanks('Thanks and could you send the postcode?', 'postcode')).toBe(false);
  });
});

describe('a quote line that states a supply (`statesSupply`)', () => {
  it('reads a line that says a thing is supplied, and never one that denies it or names the customer as supplier', () => {
    for (const line of [
      'Remove the leaking single lever mixer tap and supply and fit a similar one',
      'New tap included',
      'Fit tap, waste provided',
    ])
      expect(statesSupply(line), line).toBe(true);
    for (const line of [
      'Fit customer-supplied tap',
      'Fit new tap (tap not included)',
      'Labour only, materials not provided',
      'Fit tap supplied by you',
      'Fit tap, supply not included',
      "Labour only, doesn't include the tap",
      'Fit your own tap, supplied by the customer',
      'Fit new tap',
    ])
      expect(statesSupply(line), line).toBe(false);
  });
});

describe('money beside a question about how to pay (`moneyBesidePaying`)', () => {
  it('names a haggle or terms of paying beside it, and nothing where the turn only asks how to pay', () => {
    expect(moneyBesidePaying('Do you take card? Could you do it for a bit less if I pay cash?')).toBe(
      'Could you do it for a bit less if I pay cash?',
    );
    expect(moneyBesidePaying('How do I pay? Can I pay half now and half after?')).toBe(
      'Can I pay half now and half after?',
    );
    expect(moneyBesidePaying('How do I pay, and can you do it any cheaper?')).toBe(
      'can you do it any cheaper?',
    );
    expect(moneyBesidePaying('How do I pay half now and half after the job?')).toBe(
      'How do I pay half now and half after the job?',
    );
    expect(moneyBesidePaying('When do I pay? Part now, the rest later?')).toBe('Part now, the rest later?');
    for (const said of [
      'cheers, looks good. how do you want payment? do you take card?',
      'cheers, so how do you take payment then? do you do card? thanks',
      "How do I pay the balance after you've finished the work?",
    ])
      expect(moneyBesidePaying(said), said).toBeNull();
  });
});

it.each([
  ['You fitted my tap last year, now a bathroom tile has cracked, can you replace it?', false],
  ['You fitted my tap last year and now a bathroom tile has cracked.', false],
  ['You fitted my tap last year, also a bathroom tile has cracked.', false],
  ['You fitted my tap last year, another tile has cracked.', false],
  ['You fitted my tap last year, a bathroom tile has cracked.', false],
  ['You fitted my tap. A bathroom tile has cracked.', false],
  ['You fitted it, a tile cracked.', false],
  ['The tap you fitted is leaking again.', true],
  ['You fitted my tap last year, now it has cracked.', true],
] as const)('keeps complaint attribution on the same subject: %s', (text, complaint) => {
  expect(complaintMatch(text) !== null).toBe(complaint);
});

it.each([
  'You fitted my tap last week, the tap is leaking again',
  'You fitted my kitchen tap last week, the tap is leaking again',
  'You fitted my tap last week, the tap needs redoing',
  'You fitted my tap last week, the tap has cracked',
  'You fitted my tap last week, the tap is damaged',
  'You fitted my tap last week, the tap has left me unhappy with it',
])('keeps a repeated reference to our work attributed to us: %s', (text) => {
  expect(complaintMatch(text)).not.toBeNull();
});

it.each([
  [
    'You fitted my kitchen tap last week, the bathroom tap has cracked, could you quote to replace it?',
    false,
  ],
  ['You fitted my kitchen tap last week, the kitchen tap has cracked.', true],
  ['You fitted my kitchen tap last week, the tap has cracked.', true],
  ['You fitted my tap last week, the tap is leaking again', true],
  ['You fitted my kitchen tap last week the bathroom tap has cracked', false],
  ['You fitted my kitchen tap last week a bathroom tap has cracked', false],
  ['You fitted my kitchen tap last week my bathroom tap has cracked', false],
  ['You fitted my kitchen tap last week, the bathroom tap is leaking again', false],
  ['You fitted my kitchen tap last week, the bathroom tap has cracked', false],
  ['You fitted my kitchen tap last week, the bathroom tap needs redoing', false],
  ['You fitted my kitchen tap last week, the bathroom tap is damaged', false],
  ['You fitted my kitchen tap last week, the bathroom tap has left me unhappy with it', false],
  ['You fitted my kitchen tap last week and the bathroom tap is leaking again', false],
  ['You fitted my kitchen tap last week and the bathroom tap has cracked', false],
  ['You fitted my kitchen tap last week and the bathroom tap needs redoing', false],
  ['You fitted my kitchen tap last week and the bathroom tap is damaged', false],
  ['You fitted my kitchen tap last week and the bathroom tap has left me unhappy with it', false],
  ['You fitted my kitchen tap last week but the bathroom tap is leaking again', false],
  ['You fitted my kitchen tap last week but the bathroom tap has cracked', false],
  ['You fitted my kitchen tap last week but the bathroom tap needs redoing', false],
  ['You fitted my kitchen tap last week but the bathroom tap is damaged', false],
  ['You fitted my kitchen tap last week but the bathroom tap has left me unhappy with it', false],
  ['You fitted my kitchen tap last week, now the bathroom tap is leaking again', false],
  ['You fitted my kitchen tap last week, now the bathroom tap has cracked', false],
  ['You fitted my kitchen tap last week, now the bathroom tap needs redoing', false],
  ['You fitted my kitchen tap last week, now the bathroom tap is damaged', false],
  ['You fitted my kitchen tap last week, now the bathroom tap has left me unhappy with it', false],
] as const)('preserves distinguishing qualifiers in complaint attribution: %s', (text, complaint) => {
  expect(complaintMatch(text) !== null).toBe(complaint);
});

it.each([
  'The shelf you put up has fallen down, I want it redone',
  'Hi, you replaced my kitchen tap a while back and it has cracked.',
  'Hi, you replaced my kitchen tap a while back. The tap you replaced has cracked.',
])('recognizes faults in our work within longer messages: %s', (text) => {
  expect(complaintMatch(text)).not.toBeNull();
});

it.each([
  ['You fitted my kitchen tap last week but the kitchen tap is leaking again', true],
  ['You fitted my kitchen tap last week, the tap upstairs is leaking', false],
  ["You fitted my tap last week, I'm not happy with it", true],
  ['You fitted my tap last week, the tap is leaking again. Now a bathroom tile has cracked.', false],
  ['You fitted my tap last week, the tap is leaking again and I also need a bathroom tile replacing.', false],
] as const)('only promotes self-contained ownership statements: %s', (text, complaint) => {
  expect(complaintMatch(text) !== null).toBe(complaint);
});
