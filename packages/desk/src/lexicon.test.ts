/**
 * The matchers the guards and the holds read (plan item R4): the parts of a turn a hold names, the
 * voice rules in code, the rule-based come-back classifier, and what a turn's own words can answer.
 *
 * Lifted from handyservices-app `server/comms-v2/desk/lexicon.test.ts`, whole.
 */
import { describe, expect, it } from 'vitest';
import { UNSURE_STOP_QUESTION } from '@handy-os/contracts';
import {
  treeMarked,
  treeWorkAsked,
  isUnsureStopReply,
  angerMatch,
  angerAtUsMatch,
  asksForCall,
  bannedWordMatch,
  bareQuoteRequest,
  HOURS_ANSWER_ALLOWED,
  comesBackMatch,
  complaintMatch,
  contentWords,
  deferralOf,
  erasureMatch,
  moneyBesidePaying,
  moneyIsTermsOrHaggle,
  moneyPart,
  statesSupply,
  moneyQuestionMatch,
  partFor,
  partHeldBy,
  RE_BUSINESS_CLAIM,
  refundMatch,
  regulatedDenied,
  regulatedMatch,
  withoutGasRecordAsk,
  sentenceThanks,
  stressMatch,
  textAsks,
  textThanks,
  thirdPersonMatch,
  trustDoubtMatch,
  turnCanAnswer,
  turnParts,
  turnsDownGasWork,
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
    // Rulebook K8 (captain's word on HAO-1774's plan): "24/7" passes the hours answer only.
    expect(bannedWordMatch('We are open 24/7', HOURS_ANSWER_ALLOWED)).toBeNull();
    expect(bannedWordMatch('We are open 24/7 and the best', HOURS_ANSWER_ALLOWED)).toBe('best');
    expect(bannedWordMatch('We are open 24/7')).toBe('24/7');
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
      // What they get from us is no supply claim (the batch-4 live re-play, golden 187).
      "You'll get a quote link here on WhatsApp.",
      "You'll get the link on here once it's priced up.",
      "you'll get a quick call from us",
    ]) {
      expect(RE_BUSINESS_CLAIM.test(plain), plain).toBe(false);
    }
    for (const claim of [
      "You'll need to get a new tap",
      "You'd need to get the key safe yourself",
      "You'll get a new mixer tap",
    ])
      expect(RE_BUSINESS_CLAIM.test(claim), claim).toBe(true);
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
      'The shelf you fitted last month fell down and I am not happy about it.',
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
      'the shelf you put up has fallen off, not happy',
      'The shelf you put up last week has fallen off the wall, not happy at all',
    ])
      expect(complaintMatch(text), text).not.toBeNull();
    for (const text of [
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
  it.each([
    'you',
    'your service',
    'Handy',
    'the handyman',
    'Ben',
    'our work',
    'the quote',
    'the price',
    'the visit',
    'the service',
  ])('recognizes anger explicitly directed at %s', (target) => {
    expect(angerAtUsMatch(`I'm furious with ${target}`)).not.toBeNull();
  });
  it.each([
    "I'm fed up with you",
    "I'm disgusted with you",
    "I'm sick of you",
    "I've had enough of you",
    "I'm fed up with chasing you",
    "I'm fed up with waiting for you",
    "I'm fed up with waiting",
    "I'm fed up with chasing",
    "I'm furious; can you fit a shelf?",
    "I'm furious, can you fit a shelf?",
    "I'm furious but not at you",
    "You haven't replied. I'm furious",
    "I'm furious with my landlord and your service",
  ])('recognizes message-wide anger targets: %s', (text) => {
    expect(angerAtUsMatch(text)).not.toBeNull();
  });
  it.each([
    "I'm furious with my landlord; can you fit a shelf?",
    'I AM FURIOUS WITH MY LANDLORD; CAN YOU FIT A SHELF?',
    "I'm fed up with my landlord",
    "I'm fed up with my neighbour; can you fit a shelf?",
    "I'm furious with Alice; can you fit a shelf?",
    "I'm furious",
    'Fed up with the damp in the kitchen',
    "I'm furious with my landlord, your shelf needs fitting",
  ])('keeps unclear or external anger non-stopping: %s', (text) => {
    expect(angerMatch(text)).not.toBeNull();
    expect(angerAtUsMatch(text)).toBeNull();
  });
  it("a refund is money back asked for, not a deposit's terms", () => {
    for (const text of [
      'I want a refund for the work you did',
      'I want my money back',
      'I will do a chargeback',
      'Can I get the deposit refunded, the job never happened',
      'I would like my money back',
      'Money back please',
      // Golden 152 and the hold audit (28 Oct 2026): a deposit asked back, in words the belt missed.
      'Can I get my deposit back please',
      "I paid a deposit and don't want it back but I want it back",
      "I don't want my payment back, but I need my deposit back",
      "I don't know what to do; I want my payment back",
      "I paid a deposit but I'd like it back please, I've changed my mind",
    ])
      expect(refundMatch(text), text).not.toBeNull();
    for (const text of [
      "I paid a deposit and don't want it back, please finish the job",
      "I don't want my deposit back",
      'I do not need my payment back',
      'I paid a payment and never want it back',
      'Is the deposit refundable?',
      'Do I get a refund if I cancel?',
      'What is your refund policy?',
      'How much for both?',
      'Do you offer a money back guarantee?',
      'Can I get money back guarantee',
      'Do I get the deposit back if I cancel?',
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
  it("anger sentiment is not an intensifier or a haggle (open question CF10's default)", () => {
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
      'Fed up with the damp in the kitchen',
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
  it('phone calls the customer finds stressful are a wish to keep to text, never stress (ruling 238, sweep s007)', () => {
    for (const text of [
      'I find phone calls a bit stressful, can we keep to messages?',
      'Calls stress me out to be honest, text is better',
      'Phone calls make me anxious, could we do it all on here?',
      'I get anxious on the phone, sorry',
      'I have phone anxiety so text please',
    ])
      expect(stressMatch(text), text).toBeNull();
    for (const text of [
      "I'm so stressed, the tenants move in Friday, please call me",
      'I find phone calls a bit stressful, and honestly I am at my wits end with this leak',
      'I am panicking, can you ring me?',
    ])
      expect(stressMatch(text), text).not.toBeNull();
  });
  it('none of the five reads gas or money, and the regulated belt is untouched by them', () => {
    const gas = 'My gas hob is not lighting';
    expect(regulatedMatch(gas)).toBe('gas hob');
    for (const m of [complaintMatch, refundMatch, trustDoubtMatch, angerMatch, stressMatch])
      expect(m(gas), m.name).toBeNull();
    expect(moneyQuestionMatch('I want my money back')).toBeNull();
  });
});

// The captain's words on the home file ("Location of services for water gas etc"): a where-is question is
// about the home's file, so the gas line and the note to Ben do not answer it.
describe('a tenant asking where a gas place is', () => {
  it.each([
    'And where is my gas meter?',
    'Where is the gas shut off valve?',
    "where's my boiler",
    'Where can I find the gas meter',
    'wheres my gas meter',
    'Do you know where my gas meter is?',
    'Can you tell me where the boiler is',
    'Where is my gas boiler?',
    "Where's my combi boiler?",
    'Where is the gas supply valve?',
    'Where is my boiler and gas meter? Thanks',
    'Where is my boiler located?',
    'Hi Ben, where is the boiler?',
    'Hello! Where is the gas meter?',
    'Hi there, where is the gas meter',
    'Good morning, where is the boiler?',
    'Sorry, where is the boiler?',
    'Where is the boiler in my flat?',
    "Where's the gas meter? I can't find it.",
    'Where would the gas meter be?',
    'Where is the stopcock and the gas meter?',
    'Where is the gas meter and the fuse box?',
    'Where are the gas and electric meters?',
    'Where is the main gas valve?',
    'Where is the gas main?',
    'Where is the boiler?\n\nThanks,\nJane',
    'Where is the gas meter and where is the water stop tap?',
  ])('is no statement of gas work: %s', (text) => {
    expect(regulatedMatch(text)).toBeNull();
  });
  // The pattern backtracks, so no two readings may match the same words: one inbound text must not hold the worker.
  it('reads a list of gas meters within the length guard in milliseconds', () => {
    const list = 'Where is ' + 'gas meter, '.repeat(24) + 'x';
    expect(list.length).toBeLessThanOrEqual(400);
    const start = Date.now();
    regulatedMatch(list);
    expect(Date.now() - start).toBeLessThan(300);
  });
  it('never reads a message over 400 characters as a lone where question', () => {
    const long = 'Where is the boiler' + ' and the boiler'.repeat(26) + '?';
    expect(long.length).toBeGreaterThan(400);
    expect(regulatedMatch(long)).toBe('boiler');
  });
  it.each([
    'Where is my gas meter? I can smell gas',
    'Where is the boiler, it needs a service',
    'Where is my gas meter, the boiler is not working',
    'My gas hob is not lighting',
    'Can you move the gas meter?',
    'Where are you based? I need a new gas hob fitted',
    'Where is the stopcock? Also can you move the gas meter',
    'Where are you? My boiler is making a banging noise',
    'My boiler keeps losing pressure, where is the filling loop?',
    'Where is my gas meter, the pilot light keeps going out',
    'Where is the asbestos? Can you remove it',
    "Where's my boiler? It's not heating",
    'Where is the boiler, the radiators are cold',
    'Where is the boiler? It is showing an error code',
    'Where is the boiler? Water is dripping from it',
    'Where is my boiler? I want a new one',
    'Where is the boiler, can you take a look at it',
    'Where is my boiler? It has gone off',
    'Where is the gas meter, can you swap it',
    'Where is the gas meter? Can you box it in',
    "I know where the boiler is, it's not heating",
  ])('still states gas work: %s', (text) => {
    expect(regulatedMatch(text)).not.toBeNull();
  });
});

// The sweep's s030: a denied mention is not gas work; the model reads it in context.
describe('a regulated word the customer denies', () => {
  it.each([
    "It's not gas, just a dripping radiator valve.",
    'The work is not gas work, it is a radiator valve.',
    'Nothing to do with gas. The radiator valve drips.',
    "The radiator valve is dripping, it's not a gas or boiler problem, just the valve.",
    'Nothing to do with the boiler, the tap in the bath drips.',
    "It's the valve at the bottom of the radiator, not the boiler or anything gas, and it's only a slow drip",
    "It's just the valve though, not the boiler or anything gas, so hopefully that's ok for you?",
    // Scoreboard 3: "related" after the word (s030), a bare "not the" mid-clause and "its" typed bare (s038).
    "I'm pretty sure it's just the valve itself and not the boiler or anything gas related",
    'Not the boiler or anything gas-related, just the valve',
    'think its just the valve not the boiler. can you sort it',
    'the valve at the bottom is dripping, think its just the valve not the boiler',
    'its not gas btw',
    'its a plain one lol\nits not gas btw just the valve dripping not the boiler\nthe one i bought is white',
    "It's the radiator, not the boiler though",
    // The batch-4 live re-play (29 Oct 2026), s030: a boiler said to be fine, "thing" ending the denial, "didn't mean".
    "It's definitely just the valve, the boiler's fine and the heating works. Is this something you can sort out?",
    'The boiler is working fine, it is just the radiator valve',
    "Oh no, sorry, I didn't mean gas! It's definitely not a gas or boiler thing, it's just the valve on the radiator dripping.",
    "It's not a boiler issue or anything, just the valve",
    // Batch 5's live re-play (30 Oct 2026), s030: a hedge after the denial.
    "It's not the boiler or gas as far as I can tell, just the valve itself.",
    'Not the boiler I think, just the valve dripping',
  ])('is no statement of gas work: %s', (text) => {
    expect(regulatedMatch(text)).toBeNull();
    expect(regulatedDenied(text)).toBe(true);
  });
  it.each(['.', '!', '?', ';', '\n'])('keeps positive status local across %j', (boundary) => {
    for (const status of ['is fine', 'works', 'is working fine']) {
      const text = `The boiler ${status}${boundary} The radiator valve is leaking`;
      expect(regulatedMatch(text)).toBeNull();
      expect(regulatedDenied(text)).toBe(true);
    }
    const fresh = `The boiler is fine${boundary} The gas hob needs servicing`;
    expect(regulatedMatch(fresh)).toBe('gas hob');
    expect(regulatedDenied(fresh)).toBe(false);
  });
  // A gas fire's surround, mantel or hearth is joinery (answer 169, ruling 286; the hold audit, 28 Oct 2026).
  it('is no gas work in a gas fire surround, mantel or hearth; the gas fire itself is', () => {
    expect(regulatedMatch('Can you fix my gas fire surround, the wooden mantel is loose')).toBeNull();
    expect(regulatedMatch('The gas fire hearth has cracked')).toBeNull();
    expect(regulatedMatch('Can you service the gas fire?')).toBe('gas fire');
    expect(regulatedMatch('Fix the gas fire surround and service the gas fire')).toBe('gas fire');
  });
  it('is not denied where no regulated word is said, or one is stated beside the denial', () => {
    expect(regulatedDenied('The radiator valve is dripping')).toBe(false);
    expect(regulatedDenied('Not the boiler, but the gas hob will not light either')).toBe(false);
  });
  it.each([
    ['There is no gas supply to the cooker. Can you fix it?', 'gas supply'],
    ['No gas coming through to the cooker.', 'gas'],
    ['There is not gas coming through to the cooker.', 'gas'],
    ['The cooker is without gas supply.', 'gas supply'],
    ["It's not gas coming through, the supply is faulty.", 'gas'],
    ['Not the radiator valve, the boiler is not lighting.', 'boiler'],
    ["I can't get the boiler to light", 'boiler'],
    ['No heating because the gas boiler has stopped', 'gas boiler'],
    ['Not sure, but the gas hob clicks and will not light', 'gas hob'],
    // A hedge ends only a denial: a stated job with one is still gas work.
    ['The boiler is leaking I think', 'boiler'],
    // "don't have a working boiler" is a broken one: only a bare denial of the word is left to the model.
    ["We don't have a working boiler", 'boiler'],
    // The denials scoreboard 3 added never reach a statement of gas work.
    ['My boiler is leaking', 'boiler'],
    ['I can smell gas in the kitchen', 'gas'],
    ['The gas hob needs fitting', 'gas hob'],
    ['is it gas related? the boiler is making a noise', 'gas'],
    ['Is the drip gas related at all?', 'gas'],
    ['The radiator is not the problem the boiler is', 'boiler'],
    ["It's not the boiler btw, the gas hob will not light", 'gas hob'],
    ['its not gas coming through, the meter is off', 'gas'],
    ['Whether or not the boiler is at fault, the valve drips', 'boiler'],
    ['Not the boiler engineer, a handyman please', 'boiler'],
    // A boiler fine but for something, or not working, is still the boiler's.
    ['The boiler is working intermittently and needs servicing', 'boiler'],
    ['The boiler works but keeps losing pressure', 'boiler'],
    ['The boiler is fine and needs servicing', 'boiler'],
    ['The boiler is working, it needs servicing', 'boiler'],
    ['The boiler is fine, can you service it?', 'boiler'],
    ['The boiler works except it is leaking', 'boiler'],
    ['The boiler is working sometimes', 'boiler'],
    ['The boiler is working mostly', 'boiler'],
    ['The boiler is working on and off', 'boiler'],
    ['The boiler is working not always', 'boiler'],
    ['The boiler is fine, please repair it', 'boiler'],
    ['The boiler is fine and keeps losing pressure', 'boiler'],
    ["The boiler's fine but keeps losing pressure", 'boiler'],
    ['The boiler is not working and the heating is off', 'boiler'],
    ["The boiler's no good, can you service it?", 'boiler'],
    ['I mean the gas hob, it needs disconnecting', 'gas hob'],
  ])('still states it: %s', (text, words) => {
    expect(regulatedMatch(text)).toBe(words);
    expect(regulatedDenied(text)).toBe(false);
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

describe('the unsure-stop reply', () => {
  it.each([
    [UNSURE_STOP_QUESTION, true],
    ['Thanks for explaining. ' + UNSURE_STOP_QUESTION, true],
    ['Is it a mixer tap. ' + UNSURE_STOP_QUESTION, false],
    [UNSURE_STOP_QUESTION + ' Is it a mixer tap.', false],
    ['Is it a mixer tap? ' + UNSURE_STOP_QUESTION, false],
    ['Is it a mixer tap.', false],
  ])('accepts only the confirmation question: %s', (reply, expected) => {
    expect(isUnsureStopReply(reply)).toBe(expected);
  });
});

// The batch-5 live re-play (30 Oct 2026), golden 157: a stop that asks us to delete what we hold is Ben's.
describe('an erasure request', () => {
  it.each([
    "Hi, I've moved away now. Please delete everything you hold about me.",
    'Can you remove all the information you have on me',
    'Please erase my personal data',
    'delete my details and stop messaging me',
    'Wipe everything you’ve got on file',
    'This is a GDPR request',
    'I am exercising my right to be forgotten',
  ])('reads %s', (said) => {
    expect(erasureMatch(said), said).not.toBeNull();
  });

  it.each([
    'Please stop messaging me',
    'delete my number',
    'Can you remove the old shelf and fix everything on the wall?',
    'Delete all the photos I sent, wrong house',
    'Can you get rid of everything in the shed?',
  ])('does not read %s', (said) => {
    expect(erasureMatch(said), said).toBeNull();
  });
});

// The batch-4 live re-play (29 Oct 2026), golden 187: whether a link or a call comes next is asked about, not a call asked for.
describe('a call asked for', () => {
  it('is not a question of whether the quote comes as a link or by a call', () => {
    expect(
      asksForCall(
        'No worries at all, thanks so much for your help! Will I get a quote link or will someone ring me to talk it through?',
      ),
    ).toBe(false);
    expect(asksForCall('Will it come as a link on here, or will someone call me?')).toBe(false);
  });
  it('is still a call asked for on its own', () => {
    expect(asksForCall('Can someone ring me to talk it through?')).toBe(true);
    expect(asksForCall('Will someone ring me?')).toBe(true);
    expect(asksForCall('Send me the link or just call me, whichever')).toBe(true);
    expect(asksForCall("Please don't call me")).toBe(false);
  });
});

// The batch-4 live re-play (29 Oct 2026), golden 120: the lead turned the gas down in its own words beside Ben's line.
describe('a sentence of ours turning gas work down', () => {
  it.each([
    "The gas hob disconnection isn't something we take on, so that one would need a Gas Safe engineer.",
    "We can't do the gas hob disconnection as it's gas work, so you'd need a Gas Safe engineer for that one.",
    "We don't do gas work.",
    'The gas hob needs a Gas Safe engineer.',
    'You will need a Gas Safe registered engineer for the boiler.',
  ])('turns it down: %s', (sentence) => expect(turnsDownGasWork(sentence)).toBe(true));
  it.each([
    "We can't do the gas hob, but we can sort the worktop and the shelf.",
    'The gas hob needs a Gas Safe engineer, and how long is the worktop?',
    'The gas hob needs a Gas Safe engineer, and we can sort the worktop',
    'The gas hob needs a Gas Safe engineer; how long is the worktop?',
    'The gas hob needs a Gas Safe engineer: tell me the worktop length',
    'The gas hob needs a Gas Safe engineer, so how long is the worktop?',
    'We can sort the worktop and the shelf.',
    'Do you already have the new worktop?',
    "The boiler's fine, so it's just the valve then.",
    "We can't do the radiator today.",
  ])('does not: %s', (sentence) => expect(turnsDownGasWork(sentence)).toBe(false));
});

// Intent: part 1 of the approved landlord-chat plan answers a landlord's questions about the papers on
// their homes; gas work stays out of scope (answers 169, 254).
describe('a question about a gas record already held', () => {
  it.each([
    'When does my gas safety record run out? Can I see it?',
    'Is the gas certificate for the flat still in date?',
    'Can you send me a copy of the CP12',
  ])('asks for no gas work: %s', (words) => {
    expect(regulatedMatch(withoutGasRecordAsk(words))).toBeNull();
  });

  it.each([
    'Can you book a gas safety certificate for my house?',
    'I need a new gas certificate, mine is due',
    'When can someone come and do the gas safety check?',
    'The gas certificate is due and the boiler is leaking',
  ])('still asks for gas work: %s', (words) => {
    expect(regulatedMatch(withoutGasRecordAsk(words))).not.toBeNull();
  });
});

// Intent: part 2 of the approved landlord-chat plan keeps where a thing is, what an item is, and files
// a paper a landlord sends; gas work stays out of scope (answers 169, 254).
describe('a landlord telling us about their home', () => {
  it.each([
    'The boiler is a Worcester 30i from 2019',
    'The gas meter is in the hall cupboard.',
    "Here's the new gas safety certificate",
  ])('asks for no gas work: %s', (words) => {
    expect(regulatedMatch(withoutGasRecordAsk(words))).toBeNull();
  });

  it.each([
    'The boiler is in the loft and it is leaking',
    'The boiler is a Worcester and it needs a service',
    'The gas meter is in the hall and I can smell gas',
    "Here's the gas certificate, can you renew it?",
  ])('still asks for gas work: %s', (words) => {
    expect(regulatedMatch(withoutGasRecordAsk(words))).not.toBeNull();
  });
});

// Rule K9 (captain, 25 Dec 2026, HAO-1716): tree work is the tree team's; garden work within reach is not.
describe('tree work in the customer’s words', () => {
  it.each([
    'Can you take down the large sycamore tree at the back of the house?',
    'I need a tree removed, it is dead',
    'An old conifer needs felling',
    'Two conifers need felling and the stumps grinding out',
    'Looking for a tree surgeon in West Bridgford',
    'The oak needs a crown reduction',
    'The hedge is about 4m high so we would need a ladder',
    'Our leylandii hedge is 12 ft tall',
    'Tree work: take down the ash by the fence',
    'Please cut back the branches of my oak',
    'Please remove the trunk of my oak',
    'The oak branches overhang the road and need cutting',
    'The hedge is 12 ft long and 12 ft high',
    'Tree work: trim the hedge, it needs a ladder',
    'Tree work: the hedge and the ash tree',
    'Tree work: the hedge is too tall for us to reach',
    'Tree work: the hedge is not within reach, it needs a trim',
    'Tree work: my hedge isn\u2019t within reach',
    'The back hedge is not within easy reach and needs cutting',
    'The hedge is too high for me to reach, can you cut it?',
    'Tree work: please call me about a quote',
  ])('reads %s as tree work', (words) => {
    expect(treeWorkAsked([words])).not.toBeNull();
  });

  it.each([
    'Please trim my front hedge',
    'Can you cut the privet hedge by the gate, it is waist high',
    'The leylandii hedge is waist high, can you trim it',
    'The hedge is over two feet tall, can you trim it',
    'Remove the fence by the tree',
    'Remove the trunk of the shed by the oak',
    'The hedge is 12 ft long and waist high, can you trim it',
    'The hedge runs 12 ft along our drive and is waist high',
    'Trim my 15 metre long hedge',
    'Replace the fence panels next to the tree',
    'Clear the garden path and put up a shelf',
    'Tree work: trim my waist-high privet hedge',
    'Tree work: trim the waist-high privet hedge beside the oak tree',
    'Trim the waist-high privet hedge beside the oak tree',
    'Tree work: cut the leylandii hedge by the gate, it is waist high',
    'Tree work: mow the lawn',
    'Tree work: trim the low hedge, no ladder needed',
    'Tree work: trim the hedge, there is no need for a cherry picker',
    'Tree work: the hedge is not out of reach, just needs a trim',
    'Tree work: trim the low hedge, a ladder is not needed',
    'Tree work: trim the low hedge, a ladder isn\u2019t needed',
    "Tree work: trim the hedge, a cherry picker isn't required",
    'Tree work: the hedge is within reach, please trim it',
    'Tree work: fix the shed door by the oak tree',
  ])('does not read %s as tree work', (words) => {
    expect(treeWorkAsked([words])).toBeNull();
  });

  it('knows the website’s marker only at the start of a message', () => {
    expect(treeMarked('Tree work: take down the ash')).toBe(true);
    expect(treeMarked('Hello, I need tree work: the ash')).toBe(false);
  });
});
