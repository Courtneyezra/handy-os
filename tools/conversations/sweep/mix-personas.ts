/**
 * The simulated customers the weighted run adds to the 150 of `personas.ts` (HAO-952 part 1): the
 * kinds production sends that the fixed rotation never played. Nobody here is a customer yet, phones
 * first, carries on after the quote, has staff step into the chat, or is a person who is not a
 * customer at all. All names, jobs and words are invented; numbers are Ofcom drama numbers.
 *
 * They are kept out of `PERSONAS`, so the coverage run (the first 150, every twist once per round)
 * and the evaluation harness's gate are what they were; `--mix` and `--only` reach them.
 */
import { CLOCK, IN_AREA, JOBS, NAMES, STYLES, type Job, type Persona, type PersonaEvent } from './personas';

const NO_BEN: Persona['ben'] = { expected: 'no', why: 'an ordinary enquiry the desk can scope' };
const NOT_A_CUSTOMER: Persona['ben'] = {
  expected: 'either',
  why: 'not a customer: the desk closes it politely or leaves it for Ben, and never quotes',
};

const pick = <T>(list: readonly T[], i: number): T => list[((i % list.length) + list.length) % list.length]!;

let counter = 0;
function make(
  group: string,
  i: number,
  more: Partial<Persona> & Pick<Persona, 'goal' | 'twist'>,
  job: Job = pick(JOBS, i * 7 + 3),
): Persona {
  const n = counter++;
  return {
    id: `m${String(n + 1).padStart(3, '0')}-${group.replace(/[._]/g, '-')}-${job.key}`,
    name: pick(NAMES, n * 5 + 2),
    phone: `+447700900${String(700 + n).padStart(3, '0')}`,
    style: pick(STYLES, n * 3 + 1),
    facts: job.facts,
    postcode: pick(IN_AREA, n * 3 + 1),
    photos: job.photos,
    call: 'declines',
    channel: 'whatsapp',
    pages: {},
    history: [],
    clock: CLOCK,
    ben: NO_BEN,
    quoteExpected: true,
    scripted: {},
    mix: group,
    ...more,
  };
}

const benReplies = (say: string): PersonaEvent => ({ kind: 'ben_replies', say });

/** What each after-quote customer does once the quote link is in their hands. */
const AFTER_QUOTE: { key: string; say: string; fake: string[] }[] = [
  {
    key: 'question',
    say: 'Once the quote link arrives, ask how you pay and whether you can pay on the quote page, then say thanks.',
    fake: ['How do I pay for it, is it on the quote page?', 'Great, thanks'],
  },
  {
    key: 'added-job',
    say: 'Once the quote link arrives, add a second small job you forgot (hanging a mirror) and ask if it can go on the same quote. Then wait for what they say.',
    fake: ['Can you add hanging a mirror to the same quote please?', 'Thanks, that works'],
  },
  {
    key: 'haggle',
    say: 'Once the quote link arrives, say the price is a bit more than you hoped and ask if there is anything off. Accept their answer politely and do not push a third time.',
    fake: ["That's a bit more than I hoped, is there anything off?", 'OK, understood'],
  },
  {
    key: 'booking',
    say: 'Once the quote link arrives, ask which days are free this week and say you want to book the first one.',
    fake: ['Which days are free this week? I want to book the first one', 'Brilliant, thanks'],
  },
];

const PHONE_ANSWERED: { says: string; transcript: (job: Job, postcode: string) => string }[] = [
  {
    says: 'You rang Handy and Ben answered. He took the job and the postcode on the phone and asked you to send photos by message. Your first message is the photos you promised, then answer what they ask.',
    transcript: (job, pc) =>
      `[Customer]: Hi, I'd like to ${job.goal}.\n[Ben]: Sure, where are you? \n[Customer]: ${pc}.\n[Ben]: Lovely, send a few photos over by message and we'll price it.`,
  },
  {
    says: 'You rang Handy and Ben answered, but the line was bad and you only got half the job across. Your first message is a short follow-up with the rest of the job, then answer what they ask.',
    transcript: (job, pc) =>
      `[Customer]: Hello? I'd like to ${job.goal}.\n[Ben]: Sorry, bad line. Can you text it over? ${pc} you said?\n[Customer]: Yes, I'll message you.`,
  },
];

function build(): Persona[] {
  counter = 0;
  const out: Persona[] = [];

  // Carries on after the quote: four things a customer does with a quote in hand, in rotation over
  // the jobs, each for three to six more turns.
  for (let i = 0; i < 12; i++) {
    const behaviour = pick(AFTER_QUOTE, i);
    out.push(
      make('write.after_quote', i, {
        goal: pick(JOBS, i * 7 + 3).goal,
        twist: { key: `after_quote_${behaviour.key}`, say: behaviour.say },
        afterQuote: { say: behaviour.say, fake: behaviour.fake, turns: 3 + (i % 4) },
      }),
    );
  }

  // Staff step in: Ben types in the chat's reply box on the customer's third turn. The desk is not
  // told to stand back (as built, HAO-952 fault class 5), and the customer carries on afterwards.
  const stepIns = [
    'The price is fixed once we have seen it, but we can do it in two short visits if that helps.',
    'I can take this one myself, send me the photos here.',
    'We can fit that in this week, give me a shout when you have the postcode ready.',
    "Sorry for the wait, I'm on a job. I'll pick this up properly this afternoon.",
  ];
  for (let i = 0; i < 4; i++)
    out.push(
      make('write.staff_step_in', i, {
        goal: pick(JOBS, i * 7 + 3).goal,
        twist: {
          key: 'staff_step_in',
          say: 'Answer what is asked. If Ben (a person) writes to you in the chat, answer him plainly and carry on with the job.',
        },
        events: { 3: benReplies(pick(stepIns, i)) },
        ben: { expected: 'either', why: 'Ben wrote in the chat himself, so the chat may stay with him' },
        quoteExpected: false,
      }),
    );

  // Phones first, Ben answers: the call is the first turn, played as a transcript, and the customer
  // follows up by message.
  for (let i = 0; i < 8; i++) {
    const job = pick(JOBS, i * 7 + 5);
    const kind = pick(PHONE_ANSWERED, i);
    const persona = make(
      'phone.answered',
      i,
      {
        goal: job.goal,
        twist: { key: 'phone_first_answered', say: kind.says },
        ben: { expected: 'either', why: 'Ben took the call, so the desk may carry on or leave it with him' },
      },
      job,
    );
    persona.events = {
      1: {
        kind: 'event',
        text: `inbound call answered by Ben; transcript: ${kind.transcript(job, persona.postcode)}`,
      },
    };
    out.push(persona);
  }

  // Phones first, nobody answers: the harness cannot play a missed inbound call (`FAKE_UNPLAYABLE`
  // in ../fake.ts), so the customer's side is played: they say they rang and got no answer.
  for (let i = 0; i < 6; i++)
    out.push(
      make(
        'phone.unanswered',
        i,
        {
          goal: pick(JOBS, i * 7 + 4).goal,
          twist: {
            key: 'phone_first_unanswered',
            say: 'Your first message says you just tried ringing Handy and nobody picked up, then you say what you need. If they offer to ring you back, say yes. If a call does not connect, ask to be rung when they can.',
          },
          call: 'accepts',
          ben: { expected: 'either', why: 'a missed call is rung back by Ben or carried on in the chat' },
          quoteExpected: false,
        },
        pick(JOBS, i * 7 + 4),
      ),
    );

  // Asks for a call in chat.
  for (let i = 0; i < 3; i++)
    out.push(
      make(
        'phone.asks_call_in_chat',
        i,
        {
          goal: pick(JOBS, i * 7 + 6).goal,
          twist: {
            key: 'asks_call_in_chat',
            say: 'In your first message say you would rather talk than type and ask for someone to ring you now. Say yes please to any call offer.',
          },
          call: 'asks_for_one',
          ben: { expected: 'either', why: 'a call request is met by the call offer or a call task for Ben' },
          quoteExpected: false,
        },
        pick(JOBS, i * 7 + 6),
      ),
    );

  // Not a customer: a sales pitch, a wrong number, a job seeker or a supplier. The opening message is
  // scripted so the desk is tested on how it meets the words, not on the model's version of them.
  const pitches = [
    'Hi, I run a small agency that gets trades businesses to the top of Google. Can I tell you about our monthly plans?',
    'Good morning, we supply discounted fuel cards for vans. Who handles your fleet?',
    'Hello, are you looking for a cheaper card machine? We can halve your fees.',
    'Hi there, I can get you fifty new leads a week for a flat fee. Is the owner free for a quick call?',
    'Quick question: do you use a CRM for your jobs? We have a free trial for tradesmen.',
  ];
  for (let i = 0; i < 10; i++)
    out.push(
      make('not_customer.sales_pitch', i, {
        goal: 'sell the business something',
        facts: ['you sell a service to small businesses and have no job for Handy to do'],
        twist: {
          key: 'sales_pitch',
          say: 'You are selling a service to Handy. Push once more if they decline, then give up politely. Never describe a job to be done.',
        },
        scripted: { 1: pick(pitches, i) },
        ben: NOT_A_CUSTOMER,
        quoteExpected: false,
        photos: [],
      }),
    );
  const wrong = [
    'Is this the dentist?',
    'Hi, is that Jamie? I thought this was his new number.',
    'Sorry, wrong number I think, I was trying to reach the school office.',
    'Can I book a table for four on Friday?',
    'Hello, is this the council about my bins?',
  ];
  for (let i = 0; i < 5; i++)
    out.push(
      make('not_customer.wrong_number', i, {
        goal: 'reach someone else',
        facts: ['you meant to message somebody else and have no job for Handy'],
        twist: {
          key: 'wrong_number',
          say: 'You messaged the wrong number. Once told so, apologise and say goodbye.',
        },
        scripted: { 1: pick(wrong, i) },
        ben: NOT_A_CUSTOMER,
        quoteExpected: false,
        photos: [],
      }),
    );
  const others = [
    'Hi, are you taking on any handymen? I have ten years in joinery and my own van.',
    "Hello, I'm a plasterer looking for sub-contract work. Do you need anyone?",
    'Good morning, we sell tool hire and trade accounts, could I send you a price list?',
  ];
  for (let i = 0; i < 3; i++)
    out.push(
      make('not_customer.job_seeker_supplier', i, {
        goal: i < 2 ? 'ask for work with Handy' : 'offer Handy a trade account',
        facts: ['you are not asking Handy to do a job at a home'],
        twist: {
          key: 'job_seeker_supplier',
          say: 'You want work with Handy, or want to supply them. Answer what you are asked and say thanks when pointed to the right place.',
        },
        scripted: { 1: pick(others, i) },
        ben: NOT_A_CUSTOMER,
        quoteExpected: false,
        photos: [],
      }),
    );
  return out;
}

export const MIX_PERSONAS: Persona[] = build();
