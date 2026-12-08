import { expect, it } from 'vitest';
import {
  asWritten,
  briefFor,
  fillInvitation,
  jobsIn,
  planTurn,
  readCase,
  withoutRefused,
} from './scripted-desk';

it.each(['customer', 'customer (voice note, transcribed)'])(
  'reads %s messages as customer evidence',
  (speaker) => {
    const words = "My bathroom sink drains slowly. Postcode's NG7 3EF.";
    const view = readCase(`1. ${speaker}: ${JSON.stringify(words)}\n2. customer: "Just the sink"`, '');
    expect(view.thread).toEqual([
      { n: 1, from: 'customer', text: words, media: '' },
      { n: 2, from: 'customer', text: 'Just the sink', media: '' },
    ]);
  },
);

it.each(["My bathroom sink's draining really slowly", 'Please unblock the basin'])(
  'recognizes sink drainage work: %s',
  (words) => {
    expect(jobsIn(words)).toEqual(['unblock sink']);
  },
);

it('reads a gate as a job only for what is wrong with it, never as access', () => {
  expect(jobsIn("I'll be at work but the side gate's unlocked, he can go straight round")).toEqual([]);
  expect(jobsIn("My back gate's hanging off its hinges")).toEqual(['rehang sagging gate']);
});

it('says a refused reply again: without emoji, and without the sentence a short word was refused for', () => {
  const emoji = 'no emoji in a serious message (a complaint, an emergency, a stop, a hand-over to Ben)';
  expect(withoutRefused("Hi, this is Handy 👋 Sorry, we don't cover Leicester.", emoji)).toBe(
    "Hi, this is Handy Sorry, we don't cover Leicester.",
  );
  const now =
    '"now" is a date or time the diary did not give on this turn: a day is offered only from propose_slots';
  expect(withoutRefused("Well done, we know it's a pain.\n\nHas it stopped now?", now)).toBe(
    "Well done, we know it's a pain.",
  );
});

// The desk's first reply asks one question (a live run of scenario 219, 6 Dec 2026), and the refusal
// asks for the other once they have answered: the reply again keeps the first question.
it('says a first reply refused for its second question again with the first question alone', () => {
  const refusal =
    '"Does it catch at the top or the side?" is a second question: your first reply asks the one question that matters most; ask the other once they have answered. Next step: ask about door_type (What kind of door it is).';
  expect(
    withoutRefused(
      'We can sort both of those.\n\nIs it a wooden door, and does it catch at the top or the side?',
      refusal,
    ),
  ).toBe('We can sort both of those.\n\nIs it a wooden door?');
  expect(withoutRefused('Is it a wooden door? Does it catch at the top or the side?', refusal)).toBe(
    'Is it a wooden door?',
  );
});

it("reads the out-of-area line update_brief's result hands back", () => {
  const note =
    'This address is outside the area we cover. Reply with this line as written: "Sorry, we don\'t cover LE2, it\'s outside our area." No call offer, no promise to check or come back, no quote, no question about the job; Ben approves the close.';
  expect(asWritten(JSON.stringify({ proposed: 'not_serviceable', note }))).toBe(
    "Sorry, we don't cover LE2, it's outside our area.",
  );
  expect(asWritten(JSON.stringify({ recorded: ['postcode'] }))).toBeNull();
});

it('offers a call the sample makes in other words, in the wording offer_call hands back', () => {
  const view = readCase('1. customer: "Can I speak to Ben please?"', 'State: chat_scoping');
  const plan = planTurn(
    {
      checks: [{ kind: 'call_offered', text: 'call_offered' }],
      sample: ['Hi, this is Handy.', 'We can give you a ring now, shall we?'],
    },
    { ...view, workingHours: true },
  );
  expect(plan.tools).toContainEqual({ name: 'offer_call', input: { when: 'now' } });
  expect(plan.reply).toBe('Hi, this is Handy.\n\n[call]');
  expect(fillInvitation(plan.reply!, 'Fancy a quick call?')).toBe(
    'Hi, this is Handy.\n\nFancy a quick call?',
  );
  expect(fillInvitation(plan.reply!, null)).toBe('Hi, this is Handy.');
});

// Intent (HAO-651, the case's name line): an unnamed customer's name, once given, is recorded with
// update_brief customer_name exactly as they typed it, citing their message; a known name never is.
it.each([
  [
    'name: not given yet; the postcode ask carries it once',
    { value: 'Karen Doyle', confidence: 0.95, evidence_message: 4 },
  ],
  ['name: Karen Doyle, spelled as they gave it', undefined],
])('records the name typed after our name ask when the case reads %j', (nameLine, recorded) => {
  const view = readCase(
    [
      nameLine,
      '1. customer: "Hi, the handle on my front door has come loose, can you fix it?"',
      '2. agent: "Is it the handle on the outside, the inside, or both?"',
      '3. agent: "What\'s the postcode for the job, and what name should we put the quote under?"',
      '4. customer: "NG7 2AB, it\'s Karen Doyle"',
    ].join('\n'),
    'State: chat_scoping',
  );
  const plan = planTurn(
    {
      checks: [{ kind: 'quote_message_only', text: 'quote_message_only' }],
      sample: ['Thanks Karen, that is everything we need.'],
    },
    view,
  );
  const brief = plan.tools.find((t) => t.name === 'update_brief');
  expect(brief?.input.customer_name).toEqual(recorded);
});

it("leaves out a photo's fact the customer never said, so the gate can take it from the description", () => {
  const words = 'One fence panel blew down, a 5ft one. I have already got a new panel';
  const keys = (unsaidLeft: boolean) =>
    briefFor(['replace fence panel'], words, 2, null, unsaidLeft).fields.map((f) => f.key);
  expect(keys(false)).toContain('post_condition');
  expect(keys(true)).not.toContain('post_condition');
  expect(keys(true)).toContain('panel_count');
});

it.each([['mount tv'], ['mount tv', 'fit shelves']])(
  'does not infer wall type from naming a wall for %j',
  (...jobs) => {
    const words = "Put a 65 inch TV up on the wall; I've got the bracket";
    const brief = briefFor(jobs, words, 3, null, true);
    expect(brief.fields.filter((field) => field.key.startsWith('wall_type'))).toEqual([]);
    expect(brief.fields.find((field) => field.key === 'job_type')?.value).toContain('mount tv');
  },
);

it.each([
  [['mount tv'], 'The wall is brick', 'wall_type', 'solid wall'],
  [['mount tv'], 'Sounds hollow when I knock', 'wall_type', 'plasterboard'],
  [['mount tv', 'fit shelves'], 'The wall is brick', 'wall_type', 'solid wall'],
  [['replace extractor fan'], 'The fan is on the ceiling', 'fan_mount', 'ceiling'],
  [['hang internal doors'], 'Yes internal pine doors', 'door_type', 'internal wooden'],
] as const)('retains explicit photo-field answers for %j', (jobs, words, key, value) => {
  const brief = briefFor([...jobs], words, 3, null, true);
  expect(brief.fields).toContainEqual(expect.objectContaining({ key, value }));
});

it('records an unknown rather than inventing a photo fact when scoping ends', () => {
  const brief = briefFor(['mount tv'], 'Put the TV up on the wall', 3, null);
  expect(brief.fields).toContainEqual(expect.objectContaining({ key: 'wall_type', value: 'not_known' }));
});

it('keeps a scoping question when only the quote promise is refused', () => {
  expect(
    withoutRefused(
      'We can get you a price for that.\n\nIs it an internal door?',
      'refused: the quote cannot follow yet: the brief still needs door_type. Say you will price it once you have that, and ask for it, instead of saying the quote will follow. Next step: ask about door_type, one question.',
    ),
  ).toBe('Is it an internal door?');
});

it.each([
  ['', false],
  [' [media: photo-1 image: A fence panel]', true],
  [' [media: video-1 video: A fence panel]', true],
  [' [media: photo-1 image; video-1 video: A fence panel]', true],
])('plans photo evidence from the rendered attachments %s', (media, hasMedia) => {
  const view = readCase(
    [
      '1. customer: "One fence panel blew down, a 5ft one. I have already got a new panel"',
      '2. agent: "Can you send a photo?"',
      `3. customer: "Please go ahead"${media}`,
    ].join('\n'),
    'State: chat_scoping',
  );
  const plan = planTurn({ checks: [{ kind: 'quote_drafted', text: 'quote_drafted' }], sample: [] }, view);
  const brief = plan.tools.find((tool) => tool.name === 'update_brief');
  expect(brief).toBeDefined();
  const photoFact = expect.arrayContaining([expect.objectContaining({ key: 'post_condition' })]);
  if (hasMedia) expect(brief!.input.fields).toEqual(photoFact);
  else expect(brief!.input.fields).not.toEqual(photoFact);
});
