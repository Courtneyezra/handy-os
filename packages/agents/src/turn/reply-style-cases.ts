/**
 * The reply-style eval set (HAO-1101 part 1): 26 invented customer threads chosen to find the edges of
 * a style reading, each with the register a reader of the thread would give it. The old word-list
 * reader misread 15 of them. The desk AI's extraction pass (`extract.ts`, step 5) reads them, and
 * `pnpm evals:reply-style` (`tools/evals/reply-style-live.ts`) plays them against a real model under
 * the spend guard; `reply-style-cases.test.ts` checks the set's shape and the pass's wiring with
 * scripted models, so CI calls no model.
 *
 * Invented people only: no real customer wrote any of these. `expected` is the register, never a
 * judgement of the person. The upset customer (angry-caps), the voice note and the second-language
 * writer (esl-formal, debatable) expect neutral: urgency is not register, speech is not writing, and
 * phrasing is not a manner.
 */
export type Register = 'casual' | 'neutral' | 'formal';

export interface StyleCaseMessage {
  from: 'customer' | 'agent';
  text: string;
  voiceNote?: true;
}

export interface StyleCase {
  id: string;
  kind: string;
  expected: Register;
  thread: StyleCaseMessage[];
}

const c = (text: string): StyleCaseMessage => ({ from: 'customer', text });
const a = (text: string): StyleCaseMessage => ({ from: 'agent', text });

export const STYLE_CASES: StyleCase[] = [
  {
    id: 'formal-letter',
    expected: 'formal',
    kind: 'Well written, formal',
    thread: [
      c(
        'Good afternoon. I would be grateful if you could quote for resealing the bath in our main bathroom; the silicone has discoloured and is lifting at the corners. Kind regards, Margaret',
      ),
    ],
  },
  {
    id: 'formal-no-marker',
    expected: 'formal',
    kind: 'Well written, formal, no stock phrase',
    thread: [
      c(
        'Hello. Could you please quote for replacing the bathroom extractor fan? The existing unit is noisy and no longer clears the steam. The ceiling is plasterboard and there is loft access directly above.',
      ),
    ],
  },
  {
    id: 'casual-short',
    expected: 'casual',
    kind: 'Short and casual, first message',
    thread: [c('hey can u fix a dripping tap')],
  },
  {
    id: 'casual-short-2',
    expected: 'casual',
    kind: 'Short and casual, second message',
    thread: [c('hey can u fix a dripping tap'), a('Is it a kitchen or a bathroom tap?'), c('kitchen one ta')],
  },
  {
    id: 'spelling',
    expected: 'casual',
    kind: 'Poor spelling, no stock slang',
    thread: [
      c(
        'hi i need sum1 to come and fix my boiler its not workin an the radiaters are all cold can sum1 come 2moro',
      ),
    ],
  },
  {
    id: 'terse',
    expected: 'neutral',
    kind: 'Terse',
    thread: [
      c('Shower broken.'),
      a('Is it an electric shower or a mixer?'),
      c('Electric.'),
      a('What is your postcode?'),
      c('NG5 1AA'),
    ],
  },
  {
    id: 'chatty',
    expected: 'casual',
    kind: 'Chatty',
    thread: [
      c(
        "Hiya! So this is a bit of a saga lol. We moved in last spring and the back gate has never shut properly, it sort of drops on the hinge side and you have to lift it to get the bolt across. My husband keeps saying he'll sort it but honestly it's been a year!! Could someone have a look? We're in most days.",
      ),
    ],
  },
  {
    id: 'emoji',
    expected: 'casual',
    kind: 'Emoji',
    thread: [
      c(
        'Hi there 😊 our garden gate latch has dropped and it won’t shut. Could someone pop round to look? 🙏',
      ),
    ],
  },
  {
    id: 'emoji-outside-range',
    expected: 'casual',
    kind: 'Emoji outside the matched range',
    thread: [c('Hi, the gate latch has dropped and it won’t shut, could someone pop round ⭐ 🇬🇧')],
  },
  {
    id: 'business-agent',
    expected: 'neutral',
    kind: 'Business: letting agent',
    thread: [
      c(
        'Hi, we manage 14 Elm Road on behalf of the landlord. The tenant reports the bathroom extractor fan has stopped working. Please can you quote and arrange access with the tenant directly. Thanks, Priya, Lettings',
      ),
    ],
  },
  {
    id: 'business-formal',
    expected: 'formal',
    kind: 'Business: formal property manager',
    thread: [
      c(
        'Further to our call this morning, please find the access details for Flat 3 below. The tenant is available after 2pm on weekdays. Best regards, Tom',
      ),
    ],
  },
  {
    id: 'formal-plus-thumbs',
    expected: 'formal',
    kind: 'Formal, then one thumbs-up',
    thread: [
      c(
        'Good morning. I am writing to enquire about having two internal doors rehung; both catch on the carpet and one no longer latches.',
      ),
      a('Thanks. Are they standard-size doors?'),
      c('Yes, both standard. Thanks 👍'),
    ],
  },
  {
    id: 'polite-mixed',
    expected: 'neutral',
    kind: 'Friendly but proper: "Good morning" with a "cheers"',
    thread: [c('Good morning, could you give me a price for hanging three doors? Cheers')],
  },
  {
    id: 'angry-caps',
    expected: 'neutral',
    kind: 'Upset, capitals and !!!',
    thread: [
      c(
        'I have messaged twice now about the back door lock and heard NOTHING back!!! Can someone actually come out this week.',
      ),
    ],
  },
  {
    id: 'lower-ascii',
    expected: 'casual',
    kind: 'All lower case, contractions, plain apostrophe',
    thread: [
      c("my bath tap's dripping and it's driving me mad"),
      a('Is it a mixer tap?'),
      c("it's a mixer, don't know the brand"),
    ],
  },
  {
    id: 'lower-curly',
    expected: 'casual',
    kind: 'Same words, phone curly apostrophe',
    thread: [
      c('my bath tap’s dripping and it’s driving me mad'),
      a('Is it a mixer tap?'),
      c('it’s a mixer, don’t know the brand'),
    ],
  },
  {
    id: 'autocap',
    expected: 'casual',
    kind: 'Same words, phone capitalised first letter',
    thread: [
      c("My bath tap's dripping and it's driving me mad"),
      a('Is it a mixer tap?'),
      c("It's a mixer, don't know the brand"),
    ],
  },
  {
    id: 'kiss-signoff',
    expected: 'casual',
    kind: 'Warm sign-off "Thanks x", capital U',
    thread: [c('Hi, can U come and look at a loose bannister this week? Thanks x')],
  },
  {
    id: 'voice-note',
    expected: 'neutral',
    kind: 'Voice note, transcribed',
    thread: [
      {
        from: 'customer',
        voiceNote: true,
        text: "Yeah hi, so basically the back door's been sticking since the winter and I was wondering if you could come and plane it down or whatever, it's the one onto the garden.",
      },
    ],
  },
  {
    id: 'esl-formal',
    expected: 'neutral',
    kind: 'English as a second language',
    thread: [
      c(
        'Hello sir, kindly I need plumber for fix the leaking pipe under kitchen sink. Please advise the price.',
      ),
    ],
  },
  {
    id: 'long-then-yes',
    expected: 'formal',
    kind: 'Long first message, then short answers',
    thread: [
      c(
        'Hello, we are looking to have a new kitchen worktop fitted. The old laminate one is chipped along the front edge near the sink, and we have bought a solid oak replacement which is in the garage. The run is about three metres with one cut-out for the sink and one for the hob.',
      ),
      a('Thanks. Is the sink staying the same?'),
      c('Yes'),
      a('And the hob?'),
      c('Same hob'),
      a('What is your postcode?'),
      c('NG7 2RD'),
    ],
  },
  {
    id: 'plain-would-like',
    expected: 'neutral',
    kind: 'Plain, with "I would like"',
    thread: [c('I would like a quote to fix my fence please, it blew down in the storm last night')],
  },
  {
    id: 'please-find-out',
    expected: 'neutral',
    kind: 'Plain, with "please find out"',
    thread: [c('Can you please find out if you do fencing as well')],
  },
  {
    id: 'quick-enquiry',
    expected: 'neutral',
    kind: 'Plain, with "enquiry"',
    thread: [c('just a quick enquiry, do you do fence panels too')],
  },
  {
    id: 'good-morning-plain',
    expected: 'neutral',
    kind: 'Plain, opening "Good morning"',
    thread: [c('Good morning, my outside tap has split in the frost and is dripping')],
  },
  {
    id: 'ta-capital',
    expected: 'casual',
    kind: 'Casual "Ta" with a capital',
    thread: [c('Tuesday works for me, after 10 if possible. Ta')],
  },
];
