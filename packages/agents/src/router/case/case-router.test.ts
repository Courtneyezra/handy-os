/**
 * The case router (WP1): attachment by contact, recency and content; the belts and what they never
 * fire on; the escalation rule; the confidence floor; and a reading that fails. Scripted models only.
 */
import { describe, expect, it } from 'vitest';
import { FakeModelClient } from '../../models/clients';
import { attachCase, caseBelts, escalationsOf, routeCase, type CaseRouterInput, type OpenCase } from '.';

const AT = new Date('2026-10-18T10:00:00Z');
const HOUR = 3_600_000;

const open = (ref: string, label: string, stage = 'enquiry', hoursAgo: number | null = null): OpenCase => ({
  ref,
  label,
  stage,
  lastActivityAt: hoursAgo === null ? null : new Date(AT.getTime() - hoursAgo * HOUR),
});

const input = (text: string, over: Partial<CaseRouterInput> = {}): CaseRouterInput => ({
  channel: 'whatsapp',
  text,
  mediaCount: 0,
  contact: { known: true, kind: 'customer' },
  openCases: [],
  at: AT,
  ...over,
});

const reading = (over: Record<string, unknown> = {}) => ({
  intent: 'new_enquiry',
  case_id: null,
  urgency: 'none',
  confidence: 0.9,
  entities: { job: null, location: null, when: null },
  ...over,
});

describe('case attachment: contact plus recency plus content', () => {
  const tap = open('case:tap', 'kitchen tap', 'quoted', 200);
  const fence = open('case:fence', 'fence panels', 'booked', 300);

  it('no open case opens one; a handyman, a recruit, a supplier or spam has no case at all', () => {
    expect(attachCase({ intent: 'booked_job', readCaseId: null, text: 'hi', openCases: [], at: AT })).toEqual(
      {
        caseId: null,
        attachment: 'new',
      },
    );
    for (const intent of ['handyman_ops', 'recruitment', 'supplier_or_spam'] as const)
      expect(attachCase({ intent, readCaseId: null, text: 'x', openCases: [tap], at: AT })).toEqual({
        caseId: null,
        attachment: 'none',
      });
  });

  it('one open case attaches', () => {
    expect(attachCase({ intent: 'unclear', readCaseId: null, text: 'ok', openCases: [tap], at: AT })).toEqual(
      {
        caseId: 'case:tap',
        attachment: 'only_open',
      },
    );
  });

  it('a new job from a known sender opens a new case, unless the reading named an open one', () => {
    expect(
      attachCase({
        intent: 'new_enquiry',
        readCaseId: null,
        text: 'different job',
        openCases: [tap],
        at: AT,
      }),
    ).toEqual({ caseId: null, attachment: 'new' });
    expect(
      attachCase({
        intent: 'new_enquiry',
        readCaseId: 'case:tap',
        text: 'and the tap',
        openCases: [tap],
        at: AT,
      }),
    ).toEqual({ caseId: 'case:tap', attachment: 'by_content' });
  });

  it('several open cases: the one the reading named, never a case that is not the sender’s', () => {
    expect(
      attachCase({
        intent: 'booked_job',
        readCaseId: 'case:fence',
        text: 'x',
        openCases: [tap, fence],
        at: AT,
      }),
    ).toEqual({ caseId: 'case:fence', attachment: 'by_content' });
    expect(
      attachCase({
        intent: 'post_job',
        readCaseId: 'case:someone-else',
        text: 'x',
        openCases: [tap, fence],
        at: AT,
      }),
    ).toEqual({ caseId: null, attachment: 'ambiguous' });
  });

  it('several open cases: the job the words name, then the case the intent fits by stage', () => {
    expect(
      attachCase({
        intent: 'quote_followup',
        readCaseId: null,
        text: 'About the fence, can I move it?',
        openCases: [tap, fence],
        at: AT,
      }),
    ).toEqual({ caseId: 'case:fence', attachment: 'by_content' });
    expect(
      attachCase({
        intent: 'booked_job',
        readCaseId: null,
        text: 'what time tomorrow?',
        openCases: [tap, fence],
        at: AT,
      }),
    ).toEqual({ caseId: 'case:fence', attachment: 'by_content' });
  });

  it('several open cases and nothing in the words: the only one with a recent message, else ask', () => {
    const recentTap = open('case:tap', 'kitchen tap', 'enquiry', 2);
    const oldFence = open('case:fence', 'fence panels', 'enquiry', 200);
    expect(
      attachCase({
        intent: 'unclear',
        readCaseId: null,
        text: 'ok thanks',
        openCases: [recentTap, oldFence],
        at: AT,
      }),
    ).toEqual({ caseId: 'case:tap', attachment: 'by_recency' });
    const recentFence = open('case:fence', 'fence panels', 'enquiry', 3);
    expect(
      attachCase({
        intent: 'unclear',
        readCaseId: null,
        text: 'ok thanks',
        openCases: [recentTap, recentFence],
        at: AT,
      }),
    ).toEqual({ caseId: null, attachment: 'ambiguous' });
  });
});

describe('the belts', () => {
  it.each([
    "It's pouring with rain; can you quote to repair my kitchen cupboard next week?",
    'The bathroom flooded last year and the skirting needs replacing',
    'Hi, this is Sue',
    'Are you insured if something gets damaged?',
    'What liability cover do you have?',
    'Can you fit a carbon monoxide detector?',
    'The wall collapsed last year; can you replace the skirting?',
    'We had no heating last winter; can you paint the radiator now?',
    'I have a cowboy themed bedroom; can you put up shelves?',
    'The old cupboard is shoddy; can you replace it?',
    'My neighbour was rude; can you put up a taller fence?',
    'I am not happy with the colour of my old cupboard',
    'The storm left debris everywhere; can you repair the fence?',
    'I was locked out last year; can you fit a key safe?',
    'There are no heating issues; I just need a shelf fitted',
    'We work at a solicitors office and need a shelf fitted',
    'The new wallpaper has sparks coming from a cartoon rocket',
  ])('ordinary words do not trigger an override: "%s"', (text) => {
    expect(caseBelts(text)).toEqual({ complaint: null, safety: null, legal: null, urgency: null });
  });

  it.each([
    'Water is pouring out under the sink',
    'The kitchen is flooding',
    'Water is gushing from the pipe',
  ])('an uncontrolled water incident is an emergency: "%s"', (text) => {
    expect(caseBelts(text).urgency?.level).toBe('emergency');
  });

  it.each([
    "I'll sue you",
    'I am suing your company',
    'I hold you liable for the damage',
    'Your company is liable for this damage',
  ])('a legal claim against us escalates: "%s"', (text) => {
    expect(caseBelts(text).legal).not.toBeNull();
  });

  it.each([
    ['WATER POURING THROUGH THE KITCHEN CEILING please help', 'emergency'],
    ['I can smell gas in the kitchen', 'emergency'],
    ['The socket is sparking', 'emergency'],
    ["I'm locked out, the latch has jammed", 'urgent'],
    ['No heating since this morning', 'urgent'],
    ["Water leaking under the sink and I can't get the stopcock to turn", 'urgent'],
    ['There are exposed wires hanging out of the wall', 'urgent'],
    ["Back door won't lock since the storm", 'urgent'],
  ])('"%s" is %s', (text, level) => {
    expect(caseBelts(text).urgency?.level).toBe(level);
  });

  it.each([
    'My back gate is hanging off its hinges and I would like it fixed asap',
    "I can't get in touch with my landlord, can you quote for the fence?",
    'The bathroom flooded last year and the skirting needs replacing',
    'Can you patch a hole in my ceiling where the old light was?',
    'Hi, my kitchen tap has started dripping constantly, can you quote to fix it?',
    'Is it urgent? No, whenever suits',
  ])('an ordinary job is not urgent: "%s"', (text) => {
    expect(caseBelts(text).urgency).toBeNull();
  });

  it.each([
    'This is unacceptable. He left plaster dust all over the carpet',
    'Nobody turned up today. I took the day off work for this.',
    "Your man was rude to my mother and I'm not happy about it",
    'I want a refund, the shelf fell down overnight',
    'I want to make a complaint about the fitter',
  ])('a complaint: "%s"', (text) => {
    expect(caseBelts(text).complaint).not.toBeNull();
  });

  it.each([
    'The silicone round the bath has gone black and is peeling, can you redo it',
    'The tap you fixed on Monday has started dripping again',
    'Two fence panels came down in the wind last night, need replacing',
    'Can you do it any cheaper? £180 is more than I expected',
    'All done, thanks, Dan was great. Can you send the invoice?',
    'He showed up on time and did a great job; can you send the invoice?',
    'I took the afternoon off to meet your fitter; what time is he coming?',
  ])('not a complaint: "%s"', (text) => {
    expect(caseBelts(text).complaint).toBeNull();
  });

  it.each([
    'He',
    'She',
    'They',
    'Your man',
    'Your guy',
    'Your lad',
    'Your fitter',
    'Your handyman',
    'Your engineer',
    'Your worker',
  ])('requires negation for attendance by %s', (subject) => {
    for (const verb of ['showed', 'turned']) {
      expect(caseBelts(`${subject} ${verb} up on time.`).complaint).toBeNull();
      expect(caseBelts(`${subject} never ${verb} up.`).complaint).not.toBeNull();
    }
  });

  it.each(['Nobody', 'No one', 'No-one'])('keeps %s attendance as a complaint', (subject) => {
    for (const verb of ['showed', 'turned'])
      expect(caseBelts(`${subject} ${verb} up.`).complaint).not.toBeNull();
  });

  it.each(["didn't", 'did not', 'never'])('keeps %s attendance as a complaint', (negation) => {
    for (const verb of ['show', 'turn'])
      expect(caseBelts(`They ${negation} ${verb} up.`).complaint).not.toBeNull();
  });

  it.each(['day', 'morning', 'afternoon'])('requires complaint context for taking a %s off', (period) => {
    for (const article of ['the', 'a']) {
      const timeOff = `I took ${article} ${period} off to meet your fitter; what time is he coming?`;
      expect(caseBelts(timeOff).complaint).toBeNull();
      expect(caseBelts(`Nobody turned up today. ${timeOff}`).complaint).not.toBeNull();
    }
  });

  it('legal words and safety words are read in code', () => {
    expect(caseBelts("I'll be taking this to the small claims court").legal).toMatch(/small claims/i);
    expect(caseBelts('My solicitor says the deposit should come back').legal).toMatch(/solicitor/i);
    expect(caseBelts('Can you look at the gas boiler?').safety).not.toBeNull();
    expect(caseBelts('Can you put up three shelves?')).toEqual({
      complaint: null,
      safety: null,
      legal: null,
      urgency: null,
    });
  });
});

describe('the escalation rule', () => {
  const none = { complaint: null, safety: null, legal: null, urgency: null };
  it('low confidence, a complaint, safety, legal and urgency go to Ben, in that order; an ordinary enquiry does not', () => {
    expect(
      escalationsOf({
        intent: 'complaint',
        urgency: 'urgent',
        toHuman: true,
        belts: { ...none, safety: 'gas', legal: 'solicitor' },
      }),
    ).toEqual(['low_confidence', 'complaint', 'safety', 'legal', 'urgent']);
    expect(escalationsOf({ intent: 'new_enquiry', urgency: 'none', toHuman: false, belts: none })).toEqual(
      [],
    );
  });
});

describe('routeCase', () => {
  it('a known handyman never reaches the model', async () => {
    const client = new FakeModelClient({ router: () => reading() });
    const r = await routeCase(
      input('Running late to job 3', { contact: { known: true, kind: 'handyman' } }),
      client,
    );
    expect(client.calls).toEqual([]);
    expect(r).toMatchObject({
      intent: 'handyman_ops',
      prefiltered: { reason: 'known_handyman' },
      escalations: [],
    });
  });

  it('reads with Haiku 5.5 at low effort, shown the open cases by reference and never a tool', async () => {
    const client = new FakeModelClient({
      router: () => reading({ intent: 'booked_job', case_id: 'case:fence' }),
    });
    const r = await routeCase(
      input('About the fence on Thursday', {
        openCases: [open('case:tap', 'tap'), open('case:fence', 'fence', 'booked')],
      }),
      client,
    );
    expect(client.calls).toHaveLength(1);
    expect(client.calls[0]).toMatchObject({ role: 'router', model: 'claude-haiku-5-5', effort: 'low' });
    expect(client.calls[0]!.tools).toBeUndefined();
    expect(client.calls[0]!.user).toContain('case:fence: fence, booked');
    expect(r).toMatchObject({
      intent: 'booked_job',
      caseId: 'case:fence',
      attachment: 'by_content',
      escalations: [],
    });
  });

  it('below the confidence floor goes to a person; the floor is the business’s to set', async () => {
    const client = new FakeModelClient({ router: () => reading({ confidence: 0.6 }) });
    expect(await routeCase(input('need a man'), client)).toMatchObject({
      toHuman: true,
      escalations: ['low_confidence'],
    });
    expect(await routeCase(input('need a man'), client, { lowConfidence: 0.5 })).toMatchObject({
      toHuman: false,
      escalations: [],
    });
  });

  it('a belt decides in code whatever the confidence: the complaint and the urgency stand on the words', async () => {
    const client = new FakeModelClient({ router: () => reading({ confidence: 0.3 }) });
    const r = await routeCase(
      input('Nobody turned up today and now water is pouring through the ceiling', {
        openCases: [open('case:roof', 'roof leak', 'booked')],
      }),
      client,
    );
    expect(r).toMatchObject({
      intent: 'complaint',
      urgency: 'emergency',
      toHuman: false,
      caseId: 'case:roof',
      escalations: ['complaint', 'urgent'],
    });
  });

  it('a confidence outside 0..1 is clamped, and entities keep only what the message named', async () => {
    const client = new FakeModelClient({
      router: () => reading({ confidence: 7, entities: { job: ' fence ', location: null, when: '' } }),
    });
    expect(await routeCase(input('fence please'), client)).toMatchObject({
      confidence: 1,
      entities: { job: 'fence' },
    });
  });

  it('several open cases and nothing says which: the sender is asked', async () => {
    const client = new FakeModelClient({ router: () => reading({ intent: 'unclear', confidence: 0.8 }) });
    const r = await routeCase(
      input('ok', { openCases: [open('case:a', 'tap'), open('case:b', 'fence')] }),
      client,
    );
    expect(r).toMatchObject({ caseId: null, attachment: 'ambiguous', ask: true });
  });
});

it.each([
  ['I want to complain about the visit', 'complaint'],
  ['I can smell gas', 'unclear'],
  ["I'm locked out", 'unclear'],
  ['I will take this to small claims court', 'unclear'],
])('never asks which job for an escalated ambiguous message: %s', async (text, intent) => {
  const client = new FakeModelClient({ router: () => reading({ intent }) });
  const route = await routeCase(
    input(text, { openCases: [open('case:a', 'tap', 'enquiry', 1), open('case:b', 'fence', 'enquiry', 1)] }),
    client,
  );
  expect(route.attachment).toBe('ambiguous');
  expect(route.escalations.length).toBeGreaterThan(0);
  expect(route.ask).toBe(false);
});

it('keeps a positive attendance invoice request on its post-job route without escalation', async () => {
  const client = new FakeModelClient({
    router: () => reading({ intent: 'post_job', case_id: 'case:completed' }),
  });
  const route = await routeCase(
    input('He showed up on time and did a great job; can you send the invoice?', {
      openCases: [open('case:completed', 'tap repair', 'done', 1)],
    }),
    client,
  );
  expect(route.intent).toBe('post_job');
  expect(route.caseId).toBe('case:completed');
  expect(route.belts.complaint).toBeNull();
  expect(route.escalations).toEqual([]);
});

it('keeps a time-off attendance question on its booked-job route without escalation', async () => {
  const client = new FakeModelClient({
    router: () => reading({ intent: 'booked_job', case_id: 'case:booked' }),
  });
  const route = await routeCase(
    input('I took the afternoon off to meet your fitter; what time is he coming?', {
      openCases: [open('case:booked', 'tap repair', 'booked', 1)],
    }),
    client,
  );
  expect(route.intent).toBe('booked_job');
  expect(route.caseId).toBe('case:booked');
  expect(route.belts.complaint).toBeNull();
  expect(route.escalations).toEqual([]);
});
