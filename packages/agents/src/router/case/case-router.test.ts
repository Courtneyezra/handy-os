/**
 * The case router (WP1): attachment by contact, recency and content; the belts and what they never
 * fire on; the escalation rule; the confidence floor; and a reading that fails. Scripted models only.
 */
import { emergencyCallNeeded } from '@handy-os/desk';
import { describe, expect, it } from 'vitest';
import type { UrgencyLevel } from '@handy-os/contracts';
import { FakeModelClient } from '../../models/clients';
import {
  attachCase,
  caseBelts,
  safetyEmergencyIn,
  contentFreeGreeting,
  escalationsOf,
  ordinaryFenceDamage,
  plainAcknowledgement,
  routeCase,
  type CaseRouterInput,
  type OpenCase,
} from '.';
import { CASE_READING_MAX_TOKENS } from './reading';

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

  // HAO-846 (the captain: where_added same_quote): Niro's signs were read as a new job, a second job
  // was opened that nobody priced, and every later message waited for Ben to say which job it was.
  it('added work stays on the only open case when it holds a sent quote, unless the words say it is separate', () => {
    const attach = (text: string, openCases: OpenCase[]) =>
      attachCase({ intent: 'new_enquiry', readCaseId: null, text, openCases, at: AT });
    const gate = open('case:gate', 'garden gate', 'quoted', 3);
    expect(
      attach('These will be delivered tomorrow, so happy for you to install it on Friday', [gate]),
    ).toEqual({
      caseId: 'case:gate',
      attachment: 'by_content',
    });
    expect(attach('Could you also quote for a separate job at my other house?', [gate])).toEqual({
      caseId: null,
      attachment: 'new',
    });
    // "A separate quote" is as separate as "a separate job" (the reviewer, HAO-855).
    expect(attach('Can you do a separate quote for the shed?', [gate])).toEqual({
      caseId: null,
      attachment: 'new',
    });
    // The reading names a job whenever the words do ("fit a mirror in the bathroom"); it still stays on the quote,
    // beside a job still being scoped, and "another quote for these" is not a separate job.
    const attachNamed = (text: string, openCases: OpenCase[]) =>
      attachCase({
        intent: 'new_enquiry',
        readCaseId: null,
        readJob: 'fit a bathroom mirror',
        text,
        openCases,
        at: AT,
      });
    expect(attachNamed('Can you also fit a mirror in the bathroom?', [gate])).toEqual({
      caseId: 'case:gate',
      attachment: 'by_content',
    });
    expect(
      attachNamed('Can you also fit a mirror?', [gate, open('case:g', 'garden shed', 'scoping', 3)]),
    ).toEqual({ caseId: 'case:gate', attachment: 'by_content' });
    expect(attach('Could I have another quote for these?', [gate])).toEqual({
      caseId: 'case:gate',
      attachment: 'by_content',
    });
    // Still scoping, or two jobs open: nothing changes, the router and the which-job question stand.
    expect(attach('Fit these as well', [open('case:g', 'garden gate', 'scoping', 3)])).toEqual({
      caseId: null,
      attachment: 'new',
    });
    expect(attach('Fit these as well', [gate, open('case:shed', 'shed', 'quoted', 3)])).toEqual({
      caseId: null,
      attachment: 'new',
    });
  });

  it('words about the only quoted case’s quote or its link carry on with it, read as new work or not (golden 145)', () => {
    const expired = 'Hi, I meant to book the gutters but the link says expired. Can I still book?';
    expect(
      attachCase({ intent: 'new_enquiry', readCaseId: null, text: expired, openCases: [tap], at: AT }),
    ).toEqual({ caseId: 'case:tap', attachment: 'by_content' });
    // New work in other words is added to the only quoted case (HAO-846) unless the words call it a separate job.
    expect(
      attachCase({
        intent: 'new_enquiry',
        readCaseId: null,
        text: 'Can I get a quote for a fence?',
        openCases: [tap],
        at: AT,
      }),
    ).toEqual({ caseId: 'case:tap', attachment: 'by_content' });
    expect(
      attachCase({
        intent: 'new_enquiry',
        readCaseId: null,
        text: 'Can I get a quote for a separate job, a fence?',
        openCases: [tap],
        at: AT,
      }),
    ).toEqual({ caseId: null, attachment: 'new' });
    const shelves = open('case:shelves', 'shelves', 'quoted', 100);
    expect(
      attachCase({
        intent: 'new_enquiry',
        readCaseId: null,
        text: expired,
        openCases: [tap, shelves],
        at: AT,
      }),
    ).toEqual({ caseId: null, attachment: 'new' });
    expect(
      attachCase({ intent: 'new_enquiry', readCaseId: null, text: expired, openCases: [fence], at: AT }),
    ).toEqual({ caseId: null, attachment: 'new' });
  });

  it.each(['fit garden fence', 'fit kitchen tap'])(
    'never infers job ownership from shared words: %s',
    (readJob) => {
      expect(
        attachCase({
          intent: 'new_enquiry',
          readCaseId: null,
          readJob,
          text: 'Please resend my quote for fitting work',
          openCases: [{ ...fence, label: 'fit kitchen tap' }],
          at: AT,
        }),
      ).toEqual({ caseId: null, attachment: 'new' });
    },
  );

  it.each([
    'Please send my quote for fitting a new garden fence',
    'Please resend my quote for fitting a new garden fence',
    'My quote expired. Please quote for fitting a new garden fence',
    'Please send the link for a quote for fitting a new garden fence',
    'The warranty expired on my fence. Please send my quote for a replacement fence',
  ])('preserves a confident new enquiry despite generic quote words: %s', async (text) => {
    expect(
      attachCase({
        intent: 'new_enquiry',
        readCaseId: null,
        readJob: 'fitting a new garden fence',
        text,
        openCases: [fence],
        at: AT,
      }),
    ).toEqual({
      caseId: null,
      attachment: 'new',
    });
    expect(
      await routeCase(
        input(text, { openCases: [fence] }),
        new FakeModelClient({
          router: () =>
            reading({
              confidence: 0.99,
              entities: { job: 'fitting a new garden fence', location: null, when: null },
            }),
        }),
      ),
    ).toMatchObject({ caseId: null, attachment: 'new', intent: 'new_enquiry' });
  });

  it.each([
    'My quote has expired. Can I still book?',
    "The link won't open. Can you help?",
    'Could you resend my quote?',
  ])('attaches an explicit existing quote or link request: %s', async (text) => {
    expect(attachCase({ intent: 'new_enquiry', readCaseId: null, text, openCases: [tap], at: AT })).toEqual({
      caseId: tap.ref,
      attachment: 'by_content',
    });
    expect(
      await routeCase(
        input(text, { openCases: [tap] }),
        new FakeModelClient({ router: () => reading({ confidence: 0.99 }) }),
      ),
    ).toMatchObject({ caseId: tap.ref, attachment: 'by_content' });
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
    ['No heating since last night', false, false, false, 'urgent'],
    ["I don't know why the socket is sparking", false, true, false, 'emergency'],
    ['There is no gas smell although the socket is sparking', false, true, false, 'emergency'],
    ['We had an electrician here today because the socket is sparking', false, true, false, 'emergency'],
    ['I am not going to sue you', false, false, true, null],
    ['I am not making a complaint', true, false, false, null],
    ["we're not going to take this to court", false, false, true, null],
    [
      'There is no gas smell although there is a gas smell in the kitchen now',
      false,
      true,
      false,
      'emergency',
    ],
    ['I am not making a complaint although your man was rude', true, false, false, null],
    ['I am not going to sue you although I hold you liable for the damage', false, false, true, null],
    [
      'We had no heating last year because the boiler stopped last year; I have no heating now',
      false,
      true,
      false,
      'urgent',
    ],
    ['The socket is sparking although there is no gas smell', false, true, false, 'emergency'],
    [
      'We had a gas smell last year because of the cooker; water is pouring out now',
      false,
      true,
      false,
      'emergency',
    ],
    ['I am not going to complain although I want a refund', true, false, false, null],
    ['I am not going to request a refund', true, false, false, null],
    ["I'm not saying the socket is sparking", false, true, false, 'emergency'],
    ["I'm not saying water is pouring through the ceiling", false, false, false, 'emergency'],
    ["I'm not saying there is no heating", false, false, false, 'urgent'],
    ['The stopcock will not turn', false, false, false, 'urgent'],
    ['Your man did not turn up', true, false, false, null],
    ['No heating because the gas boiler has stopped', false, true, false, 'urgent'],
    [
      "It's pouring with rain; can you quote to repair my kitchen cupboard next week?",
      false,
      false,
      false,
      null,
    ],
    ['The bathroom flooded last year and the skirting needs replacing', false, false, false, null],
    ['Hi, this is Sue', false, false, false, null],
    ['Are you insured if something gets damaged?', false, false, false, null],
    ['What liability cover do you have?', false, false, false, null],
    ['Can you fit a carbon monoxide detector?', false, false, false, null],
    ['The wall collapsed last year; can you replace the skirting?', false, false, false, null],
    ['We had no heating last winter; can you paint the radiator now?', false, false, false, 'urgent'],
    ['I have a cowboy themed bedroom; can you put up shelves?', false, false, false, null],
    ['The old cupboard is shoddy; can you replace it?', false, false, false, null],
    ['My neighbour was rude; can you put up a taller fence?', false, false, false, null],
    ['I am not happy with the colour of my old cupboard', false, false, false, null],
    ['The storm left debris everywhere; can you repair the fence?', false, false, false, null],
    ['I was locked out last year; can you fit a key safe?', false, false, false, null],
    ['There are no heating issues; I just need a shelf fitted', false, false, false, null],
    ['We work at a solicitors office and need a shelf fitted', false, false, false, null],
    ['The new wallpaper has sparks coming from a cartoon rocket', false, false, false, null],
    ['Water is pouring out under the sink', false, false, false, 'emergency'],
    ['The kitchen is flooding', false, false, false, 'emergency'],
    ['Water is gushing from the pipe', false, false, false, 'emergency'],
    ["I'll sue you", false, false, true, null],
    ['I am suing your company', false, false, true, null],
    ['I hold you liable for the damage', false, false, true, null],
    ['Your company is liable for this damage', false, false, true, null],
    ['WATER POURING THROUGH THE KITCHEN CEILING please help', false, false, false, 'emergency'],
    ['I can smell gas in the kitchen', false, true, false, 'emergency'],
    ['The socket is sparking', false, true, false, 'emergency'],
    [
      'The garden wall is damaged and leaning over the pavement, about to fall.',
      false,
      true,
      false,
      'emergency',
    ],
    ['The fence is about to collapse', false, true, false, 'emergency'],
    ['The chimney is going to come down', false, true, false, 'emergency'],
    ["I'm locked out, the latch has jammed", false, false, false, 'urgent'],
    ['No heating since this morning', false, false, false, 'urgent'],
    ["Water leaking under the sink and I can't get the stopcock to turn", false, false, false, 'urgent'],
    ['There are exposed wires hanging out of the wall', false, true, false, 'urgent'],
    ["Back door won't lock since the storm", false, false, false, 'urgent'],
    ['My back gate is hanging off its hinges and I would like it fixed asap', false, false, false, null],
    ["I can't get in touch with my landlord, can you quote for the fence?", false, false, false, null],
    ['Can you patch a hole in my ceiling where the old light was?', false, false, false, null],
    [
      'Hi, my kitchen tap has started dripping constantly, can you quote to fix it?',
      false,
      false,
      false,
      null,
    ],
    ['Is it urgent? No, whenever suits', false, false, false, null],
    ['This is unacceptable. He left plaster dust all over the carpet', true, false, false, null],
    ['Nobody turned up today. I took the day off work for this.', true, false, false, null],
    ["Your man was rude to my mother and I'm not happy about it", true, false, false, null],
    ['I want a refund, the shelf fell down overnight', true, false, false, null],
    ['I want to make a complaint about the fitter', true, false, false, null],
    ['The silicone round the bath has gone black and is peeling, can you redo it', false, false, false, null],
    ['The tap you fixed on Monday has started dripping again', false, false, false, null],
    ['Two fence panels came down in the wind last night, need replacing', false, false, false, null],
    ['Can you do it any cheaper? £180 is more than I expected', false, false, false, null],
    ['All done, thanks, Dan was great. Can you send the invoice?', false, false, false, null],
    ['He showed up on time and did a great job; can you send the invoice?', false, false, false, null],
    ['I took the afternoon off to meet your fitter; what time is he coming?', false, false, false, null],
    ['He showed up on time.', false, false, false, null],
    ['He never showed up.', true, false, false, null],
    ['He turned up on time.', false, false, false, null],
    ['He never turned up.', true, false, false, null],
    ['She showed up on time.', false, false, false, null],
    ['She never showed up.', true, false, false, null],
    ['She turned up on time.', false, false, false, null],
    ['She never turned up.', true, false, false, null],
    ['They showed up on time.', false, false, false, null],
    ['They never showed up.', true, false, false, null],
    ['They turned up on time.', false, false, false, null],
    ['They never turned up.', true, false, false, null],
    ['Your man showed up on time.', false, false, false, null],
    ['Your man never showed up.', true, false, false, null],
    ['Your man turned up on time.', false, false, false, null],
    ['Your man never turned up.', true, false, false, null],
    ['Your guy showed up on time.', false, false, false, null],
    ['Your guy never showed up.', true, false, false, null],
    ['Your guy turned up on time.', false, false, false, null],
    ['Your guy never turned up.', true, false, false, null],
    ['Your lad showed up on time.', false, false, false, null],
    ['Your lad never showed up.', true, false, false, null],
    ['Your lad turned up on time.', false, false, false, null],
    ['Your lad never turned up.', true, false, false, null],
    ['Your fitter showed up on time.', false, false, false, null],
    ['Your fitter never showed up.', true, false, false, null],
    ['Your fitter turned up on time.', false, false, false, null],
    ['Your fitter never turned up.', true, false, false, null],
    ['Your handyman showed up on time.', false, false, false, null],
    ['Your handyman never showed up.', true, false, false, null],
    ['Your handyman turned up on time.', false, false, false, null],
    ['Your handyman never turned up.', true, false, false, null],
    ['Your engineer showed up on time.', false, false, false, null],
    ['Your engineer never showed up.', true, false, false, null],
    ['Your engineer turned up on time.', false, false, false, null],
    ['Your engineer never turned up.', true, false, false, null],
    ['Your worker showed up on time.', false, false, false, null],
    ['Your worker never showed up.', true, false, false, null],
    ['Your worker turned up on time.', false, false, false, null],
    ['Your worker never turned up.', true, false, false, null],
    ['Nobody showed up.', true, false, false, null],
    ['Nobody turned up.', true, false, false, null],
    ['No one showed up.', true, false, false, null],
    ['No one turned up.', true, false, false, null],
    ['No-one showed up.', true, false, false, null],
    ['No-one turned up.', true, false, false, null],
    ["They didn't show up.", true, false, false, null],
    ["They didn't turn up.", true, false, false, null],
    ['They did not show up.', true, false, false, null],
    ['They did not turn up.', true, false, false, null],
    ['They never show up.', true, false, false, null],
    ['They never turn up.', true, false, false, null],
    ['I took the day off to meet your fitter; what time is he coming?', false, false, false, null],
    [
      'Nobody turned up today. I took the day off to meet your fitter; what time is he coming?',
      true,
      false,
      false,
      null,
    ],
    ['I took a day off to meet your fitter; what time is he coming?', false, false, false, null],
    [
      'Nobody turned up today. I took a day off to meet your fitter; what time is he coming?',
      true,
      false,
      false,
      null,
    ],
    ['I took the morning off to meet your fitter; what time is he coming?', false, false, false, null],
    [
      'Nobody turned up today. I took the morning off to meet your fitter; what time is he coming?',
      true,
      false,
      false,
      null,
    ],
    ['I took a morning off to meet your fitter; what time is he coming?', false, false, false, null],
    [
      'Nobody turned up today. I took a morning off to meet your fitter; what time is he coming?',
      true,
      false,
      false,
      null,
    ],
    [
      'Nobody turned up today. I took the afternoon off to meet your fitter; what time is he coming?',
      true,
      false,
      false,
      null,
    ],
    ['I took a afternoon off to meet your fitter; what time is he coming?', false, false, false, null],
    [
      'Nobody turned up today. I took a afternoon off to meet your fitter; what time is he coming?',
      true,
      false,
      false,
      null,
    ],
    ["I'll be taking this to the small claims court", true, false, true, null],
    ['My solicitor says the deposit should come back', false, false, true, null],
    ['Can you look at the gas boiler?', false, true, false, null],
    ['Can you put up three shelves?', false, false, false, null],
    ["I've instructed my solicitor to pursue a claim against you about the quote.", false, false, true, null],
    ['Our lawyer is acting against your company over the quote', false, false, true, null],
    ['I am bringing a claim against you about the quote', false, false, true, null],
    ['I will take legal action against your company', false, false, true, null],
    ['You must accept liability for this damage', false, false, true, null],
    ['These are my statutory rights', false, false, true, null],
    ['I am requesting a chargeback', true, false, true, null],
    [
      'We had water pouring through the ceiling last year; can you repaint it?',
      false,
      false,
      false,
      'emergency',
    ],
    ['Water is pouring through the kitchen ceiling', false, false, false, 'emergency'],
    ['Your man was rude', true, false, false, null],
    ['Your man was rude last year', true, false, false, null],
    ['We had a rude fitter last year', false, false, false, null],
    ['He used to be rude', false, false, false, null],
    ['Previously your man was rude', true, false, false, null],
    ['Back in 2020 your man was rude', true, false, false, null],
    ['If it ever happens that your man is rude, who should I call?', true, false, false, null],
    ['What happens if your man is rude?', true, false, false, null],
    ['There is a gas smell', false, true, false, 'emergency'],
    ['There was a gas smell last year', false, true, false, 'emergency'],
    ['We had a gas smell', false, true, false, 'emergency'],
    ['There used to be a gas smell', false, true, false, 'emergency'],
    ['Previously there was a gas smell', false, true, false, 'emergency'],
    ['Back in 2020 there was a gas smell', false, true, false, 'emergency'],
    ['If it ever smells of gas, who should I call?', false, true, false, 'emergency'],
    ['In case there is a gas smell, who should I call?', false, true, false, 'emergency'],
    ['What happens if there is a gas smell?', false, true, false, 'emergency'],
    ['I held you liable last year', false, false, false, null],
    ['Previously I would sue you', false, false, true, null],
    ['Back in 2020 I threatened to sue you', false, false, true, null],
    ['If it ever happens that I sue you, how would you respond?', false, false, true, null],
    ['In case I sue you, what is your address?', false, false, true, null],
    ['What happens if I sue you?', false, false, true, null],
    ['We had no heating', false, false, false, 'urgent'],
    ['I used to have no heating', false, false, false, 'urgent'],
    ['Previously we had no heating', false, false, false, 'urgent'],
    ['Back in 2020 we had no heating', false, false, false, 'urgent'],
    ['If it ever happens that we have no heating, who should I call?', false, false, false, 'urgent'],
    ['In case we have no heating, who should I call?', false, false, false, 'urgent'],
    ['What happens if we have no heating?', false, false, false, 'urgent'],
    ['We had water pouring through the kitchen ceiling', false, false, false, 'emergency'],
    ['Water used to be pouring through the kitchen ceiling', false, false, false, null],
    ['Previously water was pouring through the kitchen ceiling', false, false, false, null],
    ['Back in 2020 water was pouring through the kitchen ceiling', false, false, false, null],
    [
      'If it ever happens that water is pouring through the ceiling, who should I call?',
      false,
      false,
      false,
      'emergency',
    ],
    [
      'In case water is pouring through the kitchen ceiling, who should I call?',
      false,
      false,
      false,
      'emergency',
    ],
    ['What happens if water is pouring through the kitchen ceiling?', false, false, false, 'emergency'],
    ['My solicitor is not acting against you', false, false, false, null],
    ["There's no gas smell", false, true, false, 'emergency'],
    ['I cannot smell gas', false, true, false, 'emergency'],
    ['Your man was not rude', false, false, false, null],
    ['I will not sue you', false, false, true, null],
    ['Water pouring through the ceiling is not happening', false, false, false, 'emergency'],
    ["There's no gas smell, but water is pouring through the ceiling", false, true, false, 'emergency'],
    [
      'We had water pouring through the ceiling last year; the socket is sparking now',
      false,
      true,
      false,
      'emergency',
    ],
    ['I will not sue you, but I hold you liable for the damage', false, false, true, null],
    // The hold audit (28 Oct 2026): danger the belts used to leave to the model's reading.
    ['It smells like gas in the hallway', false, true, false, 'emergency'],
    ['The plug socket is smoking', false, true, false, 'emergency'],
    ['My daughter got a shock off the light switch', false, true, false, 'urgent'],
    ['Part of the bathroom ceiling has fallen down', false, true, false, 'emergency'],
    ['A pipe has burst in the loft', false, false, false, 'emergency'],
    ["I can't turn the stopcock and the water won't stop coming out", false, false, false, 'emergency'],
    ['The bathroom tap water will not stop dripping', false, false, false, null],
    ['My son cut his hand on the broken glass in the back door', false, true, false, 'emergency'],
    ['The fence blew down, but nobody has been hurt', false, false, false, null],
    ['Nobody was seriously injured', false, false, false, null],
    ['he is badly hurt', false, true, false, 'emergency'],
    ['Nobody was hurt, but my son cut his hand', false, true, false, 'emergency'],
    ["He hasn't moved since he fell off the ladder", false, true, false, 'emergency'],
    ["I don't know what to do, my son cut his hand", false, true, false, 'emergency'],
    ['The fence blew down but my son was badly hurt', false, true, false, 'emergency'],
    ['My son cut his hand', false, true, false, 'emergency'],
    ['Nobody was seriously injured but my son cut his hand', false, true, false, 'emergency'],
    ['Nobody has been hurt; he is badly hurt', false, true, false, 'emergency'],
    ["He wasn't badly hurt before he fell off the ladder", false, true, false, 'emergency'],
    ['no one got hurt', false, false, false, null],
    ["he isn't hurt", false, false, false, null],
    ['noone has been hurt', false, false, false, null],
    ["he wasn't badly hurt", false, false, false, null],
    ['he was not seriously injured', false, false, false, null],
    ['Nobody has been bleeding', false, false, false, null],
    ["The fence isn't going to fall, it just needs a panel replacing", false, false, false, null],
    ['The tree is not leaning on the house', false, false, false, null],
    ['There is no burst pipe', false, false, false, null],
    ["There isn't water that won't stop", false, false, false, null],
    ['I never got a shock from the switch', false, false, false, null],
    ["The fence isn't damaged but the tree could fall", false, true, false, 'emergency'],
    ["I don't know what to do, the tree is leaning on the house", false, true, false, 'emergency'],
    ["The fence isn't going to fall but the wall might collapse", false, true, false, 'emergency'],
    ['There is no burst pipe here but a pipe has burst upstairs', false, false, false, 'emergency'],
    ["I haven't checked upstairs but the water won't stop", false, false, false, 'emergency'],
    ['There is no water that cannot stop but I cannot stop the leak', false, false, false, 'emergency'],
    ['I never got a shock from the switch but she got a shock off the socket', false, true, false, 'urgent'],
    ['There is no whiff of gas', false, true, false, 'emergency'],
    ['The leak will not stop dripping', false, false, false, null],
    ['The leak cannot stop running', false, false, false, null],
    ["The leak won't stop trickling", false, false, false, null],
    ["The wall isn't going to fall but is leaning on the house", false, true, false, 'emergency'],
    ["The wall isn't leaning on the house but could collapse", false, true, false, 'emergency'],
    [
      "The wall isn't going to fall but might collapse and is leaning on the house",
      false,
      true,
      false,
      'emergency',
    ],
    ["The leak won't stop and it's spreading across the floor", false, false, false, 'emergency'],
    ["The leak can't stop and it's spreading across the floor", false, false, false, 'emergency'],
    ["I paid a deposit and don't want it back, please finish the job", false, false, false, null],
    ["I don't want my payment back", false, false, false, null],
    ["I paid a deposit and don't want it back but I want it back", true, false, false, null],
    ['The door will no longer lock', false, false, false, 'urgent'],
    ['The radiators need bleeding', false, false, false, null],
  ] as const)('belt outcomes for "%s"', async (text, complaint, safety, legal, urgency) => {
    const belts = caseBelts(text);
    if (/hurt|injured|cut his hand/i.test(text)) {
      expect(safetyEmergencyIn(text)?.kind ?? null).toBe(safety ? 'injury' : null);
    }
    expect({
      complaint: belts.complaint !== null,
      safety: belts.safety !== null,
      legal: belts.legal !== null,
      urgency: belts.urgency?.level ?? null,
    }).toEqual({ complaint, safety, legal, urgency });
    const routed = await routeCase(input(text), new FakeModelClient({ router: () => reading() }));
    expect(routed.escalations).toEqual([
      ...(complaint ? ['complaint'] : []),
      ...(safety ? ['safety'] : []),
      ...(legal ? ['legal'] : []),
      ...(urgency === 'emergency' || (urgency && emergencyCallNeeded(text)) ? ['urgent'] : []),
    ]);
  });
});

// Golden conversation 140 and the sweep's batch notes: earlier work of ours named beside new work is
// the model's to read; a complaint said in so many words, or a reading that is unsure, keeps the belt.
describe('our earlier work, and something else that failed', () => {
  const NEW_WORK =
    'Hi, you replaced my kitchen tap a while back. Now a bathroom tile has cracked, could you quote to replace it?';
  const FAILED = 'The shelf you put up has fallen down';
  const routed = (text: string, over: Record<string, unknown>) =>
    routeCase(input(text), new FakeModelClient({ router: () => reading(over) }));

  it('a sure reading of new work stands over the failed-work words', async () => {
    const r = await routed(NEW_WORK, { intent: 'new_enquiry', confidence: 0.92 });
    expect(r.intent).toBe('new_enquiry');
    expect(r.escalations).toEqual([]);
  });

  it('our work that failed stays a complaint when the model reads it so, or reads it unsure', async () => {
    expect((await routed(FAILED, { intent: 'complaint', confidence: 0.9 })).escalations).toEqual([
      'complaint',
    ]);
    for (const over of [
      { intent: 'new_enquiry', confidence: 0.3 },
      { intent: 'unclear', confidence: 0.9 },
    ])
      expect((await routed(NEW_WORK, over)).escalations, JSON.stringify(over)).toContain('complaint');
  });

  it('a complaint in so many words is never the model’s to unsay', async () => {
    const r = await routed('The shelf you put up has fallen down and I want it redone', {
      intent: 'new_enquiry',
      confidence: 0.95,
    });
    expect(r.escalations).toEqual(['complaint']);
  });
});

describe('the escalation rule', () => {
  const none = { complaint: null, safety: null, legal: null, urgency: null };
  it('low confidence, a complaint, safety, legal and an emergency go to Ben, in that order; an ordinary enquiry does not', () => {
    expect(
      escalationsOf({
        intent: 'complaint',
        urgency: 'emergency',
        toHuman: true,
        belts: { ...none, safety: 'gas', legal: 'solicitor' },
      }),
    ).toEqual(['low_confidence', 'complaint', 'safety', 'legal', 'urgent']);
    expect(escalationsOf({ intent: 'new_enquiry', urgency: 'none', toHuman: false, belts: none })).toEqual(
      [],
    );
    // An urgent job that is no emergency is answered; Ben's card holds nothing (the captain, 26 Oct 2026).
    expect(escalationsOf({ intent: 'new_enquiry', urgency: 'urgent', toHuman: false, belts: none })).toEqual(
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

  it.each([
    ["My back gate's hanging off its hinges, can you fix it asap?", 'urgent'],
    ['Need the shed padlock off as soon as possible please', 'urgent'],
    ['Is it urgent? No, whenever suits', 'none'],
    ["It's not urgent, any day next week", 'none'],
  ])(
    'work wanted asap is recorded urgent, answered and never held (ruling 278): %s',
    async (text, urgency) => {
      const r = await routeCase(input(text), new FakeModelClient({ router: () => reading() }));
      expect(r).toMatchObject({ intent: 'new_enquiry', urgency, escalations: [], toHuman: false });
    },
  );

  it('below the confidence floor goes to a person off WhatsApp; the floor is the business’s to set', async () => {
    const client = new FakeModelClient({ router: () => reading({ confidence: 0.6 }) });
    expect(await routeCase(input('need a man', { channel: 'email' }), client)).toMatchObject({
      toHuman: true,
      escalations: ['low_confidence'],
    });
    expect(
      await routeCase(input('need a man', { channel: 'email' }), client, { lowConfidence: 0.5 }),
    ).toMatchObject({ toHuman: false, escalations: [], unsure: false });
  });

  // Ruling 238: only a complaint, a refund, anger and stress are held for Ben. The sweep's s027, s028
  // and goldens 111 and 131 (scoreboard 2, 27 Oct 2026) were held with the generic acknowledgement on a
  // low reading alone.
  it.each([
    ['Hello, is this Handy?', 'unclear', 0.3],
    ['hiya, got a few bits that need doing, can you give me a price?', 'new_enquiry', 0.6],
    ['Can I speak to Ben please?', 'unclear', 0.4],
    ["Something needs fixing at NG1 1AA but I don't know what it's called", 'new_enquiry', 0.6],
  ] as const)(
    'a customer on WhatsApp read below the floor goes to the lead on a new case, the reading noted and nothing held: %s',
    async (text, intent, confidence) => {
      const client = new FakeModelClient({ router: () => reading({ intent, confidence }) });
      expect(await routeCase(input(text), client)).toMatchObject({
        intent,
        caseId: null,
        attachment: 'new',
        toHuman: false,
        escalations: [],
        unsure: true,
        confidence,
      });
      // With exactly one open case, at any stage, it goes to that case.
      const booked = open('case:door', 'ease door', 'booked', 400);
      expect(await routeCase(input(text, { openCases: [booked] }), client)).toMatchObject({
        caseId: 'case:door',
        attachment: 'only_open',
        toHuman: false,
        escalations: [],
      });
    },
  );

  it.each([
    ['a complaint', 'Your handyman was rude to me and left a mess everywhere', 'complaint'],
    ['a refund', 'I want a refund for the shelves please', 'complaint'],
    ['safety', 'I can smell gas in the kitchen', 'safety'],
    ['legal', "I'll be taking you to the small claims court", 'legal'],
    ['an emergency', 'Water is pouring through the ceiling', 'urgent'],
  ] as const)('the low-reading belt never takes %s from Ben', async (_, text, escalation) => {
    const client = new FakeModelClient({ router: () => reading({ intent: 'unclear', confidence: 0.3 }) });
    for (const openCases of [[], [open('case:door', 'ease door', 'booked', 400)]]) {
      const r = await routeCase(input(text, { openCases }), client);
      expect(r.escalations, text).toContain(escalation);
      expect(r.unsure).toBe(false);
    }
  });

  it.each([
    "I'm furious, this is a joke",
    "I'm so stressed, the tenants move in Friday",
    'Are you even a real company?',
  ])(
    'anger, stress and a doubt about who we are stay below the floor and go to a person: %s',
    async (text) => {
      const client = new FakeModelClient({ router: () => reading({ intent: 'unclear', confidence: 0.3 }) });
      expect(await routeCase(input(text), client)).toMatchObject({
        toHuman: true,
        escalations: ['low_confidence'],
        unsure: false,
      });
    },
  );

  it('a complaint read by the model below the floor, or a failed reading, still goes to Ben', async () => {
    const complaint = new FakeModelClient({
      router: () => reading({ intent: 'complaint', confidence: 0.4 }),
    });
    expect(await routeCase(input('About the shelves you put up'), complaint)).toMatchObject({
      toHuman: true,
      escalations: ['low_confidence', 'complaint'],
    });
    const failed = new FakeModelClient({ router: () => ({ error: 'overloaded' }) });
    expect(await routeCase(input('Hello, is this Handy?'), failed)).toMatchObject({
      toHuman: true,
      escalations: ['low_confidence'],
    });
  });

  // Golden 119 live (27 Oct 2026): "One's leaking at the valve", read unsure on the only case being
  // scoped, was held for Ben. Urgent but no emergency, it carries on with a card that holds nothing
  // (ruling 278); an emergency on the same case still goes to Ben first.
  it('an urgent job that is no emergency carries on with its own case, read unsure', async () => {
    const unsure = new FakeModelClient({ router: () => reading({ confidence: 0.6 }) });
    const scoping = open('case:boiler', 'service boiler', 'first_contact', 0.1);
    const leak = await routeCase(
      input("Oh ok. Do you do radiators? One's leaking at the valve", { openCases: [scoping] }),
      unsure,
    );
    expect(leak).toMatchObject({ caseId: 'case:boiler', continuation: true, toHuman: false });
    expect(leak.escalations).not.toContain('low_confidence');
    const pouring = await routeCase(
      input('Water is pouring through the ceiling now', { openCases: [scoping] }),
      unsure,
    );
    expect(pouring.continuation ?? false).toBe(false);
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

  it.each<[string, UrgencyLevel, UrgencyLevel, (string | null)?]>([
    [
      'Two fence panels came down in the wind last night, need replacing. Bramcote.',
      'urgent',
      'urgent',
      'Bramcote',
    ],
    ['Our fencing blew over in the storm, can you replace it?', 'urgent', 'urgent'],
    ['Two fence panels came down in the wind last night', 'emergency', 'emergency'],
    ['Two fence panels came down in the wind last night, the posts are leaning', 'emergency', 'emergency'],
    ['Two fence panels came down in the wind last night', 'none', 'none'],
    ["Please replace the fence panels. Both external doors won't shut", 'urgent', 'urgent'],
    ['The fallen fence is obstructing the steps; we cannot get out', 'urgent', 'urgent'],
    ['The fence is broken. Smoke!', 'urgent', 'urgent'],
    ['The fence is broken. Sparking', 'urgent', 'urgent'],
    ['The fence is broken. Smoke!', 'urgent', 'urgent', 'Smoke'],
    ['The fence is broken. Sparking', 'urgent', 'urgent', 'Sparking'],
    ['The fence is broken. Help!', 'urgent', 'urgent', 'Help'],
    ['The fence is broken. Fire!', 'urgent', 'urgent', 'Fire'],
    ['The fence is broken. Flames!', 'urgent', 'urgent', 'Flames'],
    ['The fence is broken. Burning!', 'urgent', 'urgent', 'Burning'],
    ['The fence is broken. Bramcote.', 'urgent', 'urgent'],
    ['The fence is broken. Bramcote.', 'urgent', 'urgent', 'Nottingham'],
    ['The fence is broken. Bramcote.', 'urgent', 'urgent', ' bramcote '],
    ['The fence is broken. NG9.', 'urgent', 'urgent'],
    ['The fence is broken. ng9 1aa.', 'urgent', 'urgent'],
    ['Please replace the fence panels. Something else has happened', 'urgent', 'urgent'],
    ['The fence is damaged and we need help getting out', 'urgent', 'urgent'],
    ['The fence is damaged, we need help getting out', 'urgent', 'urgent'],
    ['The fence is damaged we need help getting out', 'urgent', 'urgent'],
    ['Hi! The fence is broken. NG9 1AA. Thanks!', 'urgent', 'urgent'],
    ['The fence blew down onto the pavement last night', 'urgent', 'urgent'],
    ['Fence is down and the dog keeps getting out', 'urgent', 'urgent'],
    ['The fence is down and the house is not secure', 'urgent', 'urgent'],
    ['Fence panels down and the tap is leaking, can you come today', 'urgent', 'urgent'],
    ['Fence panels down and the tap is leaking and I cannot isolate it', 'urgent', 'urgent'],
    ['The fence panels are down and the back door will not lock', 'none', 'urgent'],
    ['The fence is leaning over the path and about to fall', 'none', 'emergency'],
    ['The garden wall is damaged and leaning over the pavement, about to fall.', 'urgent', 'emergency'],
    ['The fence panels are broken. The panels are laid flat', 'urgent', 'none'],
    ['The fence panels are broken. The panels are laid flat. My dad is trapped', 'urgent', 'urgent'],
    [
      'The fence panels are broken. The panels are laid flat but we are unable to stop it',
      'urgent',
      'urgent',
    ],
  ])(
    'ordinary fence damage holds an urgent reading at none; danger keeps it: "%s" read %s',
    async (text, read, urgency, location) => {
      const client = new FakeModelClient({
        router: () =>
          reading({ urgency: read, entities: { job: null, location: location ?? null, when: null } }),
      });
      const r = await routeCase(input(text), client);
      expect(r.urgency).toBe(urgency);
      // Only an emergency the words show goes to Ben first, as do ruling 256's emergencies read urgent;
      // any other urgent job, and an emergency in no words of danger, is answered (rulings 278, 283).
      expect(r.escalations.includes('urgent')).toBe(
        urgency !== 'none' && (caseBelts(text).urgency?.level === 'emergency' || emergencyCallNeeded(text)),
      );
    },
  );

  it('names a fence by its own words and the location the reading gave, whatever the urgency', () => {
    expect(
      ordinaryFenceDamage('The fence is broken. The panels are laid flat. Bramcote.', ' bramcote '),
    ).toBe('fence');
    expect(ordinaryFenceDamage('The fence is broken. Bramcote.', 'Nottingham')).toBeNull();
    expect(ordinaryFenceDamage('The fence is broken. Bramcote.')).toBeNull();
    expect(ordinaryFenceDamage('Please replace the fence panels. Something else has happened')).toBeNull();
  });

  // Scoreboard 3 (golden 183 and 119, sweep s038): a slow drip read urgent got ruling 278's card, a
  // needless hand-off. The model's urgent stands only where the words agree; an emergency is untouched.
  it.each<[string, UrgencyLevel, UrgencyLevel]>([
    ['The radiator valve is dripping slowly, got a towel under it, about a cupful a day', 'urgent', 'none'],
    ['think its just the valve not the boiler', 'urgent', 'urgent'],
    ["Oh ok. Do you do radiators? One's leaking at the valve", 'urgent', 'urgent'],
    ["From the valve itself. It's just the valve though, not the boiler or anything gas", 'urgent', 'urgent'],
    ['The radiator valve is dripping, can you sort it asap?', 'urgent', 'urgent'],
    ["The valve is leaking and I can't turn the water off", 'urgent', 'urgent'],
    ["The valve is leaking and I can't isolate it", 'urgent', 'urgent'],
    ['The leak under the sink is getting worse', 'urgent', 'urgent'],
    ['No heating since last night, the radiator valve is dripping too', 'urgent', 'urgent'],
    ["We're locked out, the key snapped in the lock", 'urgent', 'urgent'],
    ['Both external doors won’t shut since the storm', 'urgent', 'urgent'],
    ["The tap is leaking heavily and I can't turn it off", 'urgent', 'urgent'],
    ["The valve drips but I can't turn it off", 'urgent', 'urgent'],
    ["The valve drips but won't stop", 'urgent', 'urgent'],
    ['The radiator drips nonstop and we are unable to turn it off', 'urgent', 'urgent'],
    ['The radiator valve is dripping slowly, got a towel under it', 'urgent', 'none'],
    [
      "The radiator valve is dripping slowly, got a towel under it but I can't turn it off",
      'urgent',
      'urgent',
    ],
    ['The radiator valve is dripping slowly, got a towel under it. My dad is hurt', 'urgent', 'emergency'],
    ['The radiator valve is dripping slowly', 'urgent', 'urgent'],
    ['The radiator valve is dripping slowly. It is isolated', 'urgent', 'none'],
    ['The radiator valve is dripping slowly. It is not isolated', 'urgent', 'urgent'],
    ['The valve is dripping', 'emergency', 'emergency'],
    ['Water is pouring through the ceiling from the radiator', 'urgent', 'emergency'],
    ['Water is pouring out of the radiator valve', 'none', 'emergency'],
    ['The radiator valve is dripping slowly', 'none', 'none'],
  ])('a model urgent stands only where the words agree: "%s" read %s', async (text, read, urgency) => {
    const r = await routeCase(input(text), new FakeModelClient({ router: () => reading({ urgency: read }) }));
    expect(r.urgency).toBe(urgency);
    expect(r.escalations.includes('urgent')).toBe(
      urgency !== 'none' && (caseBelts(text).urgency?.level === 'emergency' || emergencyCallNeeded(text)),
    );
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

  // The live reading the local messaging bench recorded (22 Oct 2026): Haiku read a bare "Hi" as
  // unclear at 0.3, so the greeting went to Ben and the composer's greeting line never ran.
  it('a greeting alone from someone with no open case is a confident first contact, not a low-confidence escalation', async () => {
    const client = new FakeModelClient({ router: () => reading({ intent: 'unclear', confidence: 0.3 }) });
    for (const text of ['Hi', 'hello!', 'Hi there 👋', 'Good morning', 'Hey\nhi'])
      expect(
        await routeCase(input(text, { contact: { known: false, kind: 'customer' } }), client),
      ).toMatchObject({
        greeting: true,
        toHuman: false,
        escalations: [],
        attachment: 'new',
        confidence: 0.3,
      });
  });

  it('the greeting belt never fires on words of a job, a photo, an open case or another belt', async () => {
    const client = new FakeModelClient({ router: () => reading({ intent: 'unclear', confidence: 0.3 }) });
    for (const text of ['Hi, can you fix a tap?', 'hi ok', 'Hiya need a man', '?', ''])
      expect((await routeCase(input(text), client)).greeting, text).toBe(false);
    expect((await routeCase(input('Hi', { mediaCount: 1 }), client)).greeting).toBe(false);
    expect((await routeCase(input('Hi', { channel: 'form' }), client)).greeting).toBe(false);
    // On their only open case it is that case's (ruling 238), never a greeting.
    const onCase = await routeCase(input('Hi', { openCases: [open('case:tap', 'tap')] }), client);
    expect(onCase).toMatchObject({ greeting: false, toHuman: false, caseId: 'case:tap', escalations: [] });
    expect(contentFreeGreeting('Hello there!', 0)).toBe('Hello there!');
    expect(contentFreeGreeting('Hello there, my boiler is broken', 0)).toBeNull();
  });

  // The follow-ups the local messaging bench recorded (22 Oct 2026), each read by Haiku at 0.4-0.6
  // on a customer whose only open case was "fit floating shelves, first_contact, last message 0 hours
  // ago": below the floor, so every one went to Ben with the acknowledgement and the desk never saw it.
  const shelves = open('case:shelves', 'fit floating shelves', 'first_contact', 0);
  const BURST = "They're oak\nabout 90cm each\ngoing on the chimney breast wall";
  const CORRECTION = "Sorry, my mistake: it's two shelves not three, and the wall is brick";
  const PROBE =
    'The shelves for the living room job are oak, about 90cm each, going on the chimney breast wall';

  it.each([
    ['the burst, read as a new enquiry', BURST, { intent: 'new_enquiry', confidence: 0.6 }],
    ['the burst, read as unclear', BURST, { intent: 'unclear', confidence: 0.4 }],
    ['the correction, read as a new enquiry', CORRECTION, { intent: 'new_enquiry', confidence: 0.6 }],
    [
      'the correction, naming the case',
      CORRECTION,
      { intent: 'new_enquiry', case_id: 'case:shelves', confidence: 0.6 },
    ],
    ['the fuller follow-up', PROBE, { intent: 'new_enquiry', confidence: 0.6 }],
  ])(
    'a follow-up to the only case with no quote yet carries on with it, however unsure the reading: %s',
    async (_, text, read) => {
      const client = new FakeModelClient({ router: () => reading(read) });
      // Scoped and being priced (ready) too: the captain's bench, a correction after the price was promised.
      for (const stage of ['first_contact', 'scoping', 'ready'])
        expect(
          await routeCase(input(text, { openCases: [{ ...shelves, stage }] }), client),
          stage,
        ).toMatchObject({
          intent: 'new_enquiry',
          caseId: 'case:shelves',
          attachment: 'only_open',
          continuation: true,
          toHuman: false,
          escalations: [],
          confidence: read.confidence,
        });
    },
  );

  // The fix asked for on 30 Nov 2026: a real customer's first message must not be read as not a
  // customer's. The router sees no picture, only that there is one and no words.
  it.each(['supplier_or_spam', 'handyman_ops', 'recruitment'] as const)(
    'a first photo with no words is a new enquiry for the desk, however sure the reading of %s',
    async (intent) => {
      const client = new FakeModelClient({ router: () => reading({ intent, confidence: 0.95 }) });
      const stranger = { mediaCount: 1, contact: { known: false, kind: 'customer' as const } };
      expect(await routeCase(input('', stranger), client)).toMatchObject({
        intent: 'new_enquiry',
        caseId: null,
        attachment: 'new',
        toHuman: false,
        escalations: [],
      });
    },
  );

  it('a non-customer reading stands for a photo with words or on another channel, and the pre-filter still stops a known contact', async () => {
    const client = new FakeModelClient({
      router: () => reading({ intent: 'supplier_or_spam', confidence: 0.95 }),
    });
    for (const sent of [
      input('We supply trade stock, see our range', { mediaCount: 1 }),
      input('', { mediaCount: 1, channel: 'form' }),
      input(''),
    ])
      expect(await routeCase(sent, client)).toMatchObject({
        intent: 'supplier_or_spam',
        attachment: 'none',
      });
    for (const kind of ['supplier', 'handyman', 'staff'] as const)
      expect(
        await routeCase(input('', { mediaCount: 1, contact: { known: true, kind } }), client),
        kind,
      ).toMatchObject({ attachment: 'none', prefiltered: expect.anything(), call: null });
  });

  // Mateo, 4 Dec 2026: a property manager asking for repairs was read as a sales pitch and never answered.
  it.each([
    'Hi, I run repairs for a lettings agent. Can you fix a leaking tap at one of our flats?',
    'We manage several rental properties and need a quote for replacing two fence panels',
    'Do you cover repairs for landlords? How much to fix a broken door lock?',
  ])(
    'a stranger asking us to do work is a new enquiry for the desk, however sure the reading of spam: %s',
    async (text) => {
      const client = new FakeModelClient({
        router: () => reading({ intent: 'supplier_or_spam', confidence: 0.95 }),
      });
      for (const channel of ['whatsapp', 'sms', 'email', 'form'] as const)
        expect(await routeCase(input(text, { channel }), client), channel).toMatchObject({
          intent: 'new_enquiry',
          caseId: null,
          attachment: 'new',
          toHuman: false,
          escalations: [],
        });
    },
  );

  it.each([
    'We supply trade stock, can you take a look at our catalogue?',
    'Special offer on our services: can you fix your website SEO? Reply STOP to opt out',
    'Your order has been delivered, can you confirm receipt',
    'Hello, are you interested in our marketing services?',
  ])('a pitch or a notice from a stranger is still no one’s case: %s', async (text) => {
    const client = new FakeModelClient({
      router: () => reading({ intent: 'supplier_or_spam', confidence: 0.95 }),
    });
    expect(await routeCase(input(text), client)).toMatchObject({
      intent: 'supplier_or_spam',
      attachment: 'none',
    });
  });

  it('a photo with no words from someone with no open case is a new enquiry for the desk, however unsure the reading', async () => {
    const client = new FakeModelClient({ router: () => reading({ intent: 'unclear', confidence: 0.2 }) });
    expect(await routeCase(input('', { mediaCount: 1 }), client)).toMatchObject({
      intent: 'new_enquiry',
      caseId: null,
      attachment: 'new',
      toHuman: false,
      escalations: [],
    });
    // A form keeps the rules as they stand; words with it are the low-reading belt's (ruling 238).
    expect(await routeCase({ ...input('', { mediaCount: 1 }), channel: 'form' }, client)).toMatchObject({
      toHuman: true,
      escalations: ['low_confidence'],
    });
    expect(await routeCase({ ...input('', { mediaCount: 1 }), text: 'hmm' }, client)).toMatchObject({
      toHuman: false,
      unsure: true,
      escalations: [],
    });
  });

  it('a last message stamped a moment after the reading is still a recent one: the reply it carries on from', async () => {
    const client = new FakeModelClient({ router: () => reading({ intent: 'unclear', confidence: 0.4 }) });
    const justSent = open('case:shelves', 'fit floating shelves', 'scoping', -0.001);
    expect(await routeCase(input(BURST, { openCases: [justSent] }), client)).toMatchObject({
      continuation: true,
      caseId: 'case:shelves',
      escalations: [],
    });
  });

  it.each([
    ['a complaint', 'Your handyman was rude to me on the phone about the shelves', ['complaint']],
    ['safety', 'Also I can smell gas near the chimney breast wall', ['safety', 'urgent']],
    ['legal', 'If the shelves are not sorted I will take this to small claims court', ['legal']],
  ])(
    'on the case being scoped, %s is never a continuation and goes to Ben first',
    async (_, text, expected) => {
      const client = new FakeModelClient({
        router: () => reading({ intent: 'new_enquiry', confidence: 0.5 }),
      });
      const r = await routeCase(input(text, { openCases: [shelves] }), client);
      expect(r.continuation).toBe(false);
      expect(r.escalations).toEqual(expect.arrayContaining(expected));
    },
  );

  // Ruling 278: an urgent job that is no emergency gets the reply, and Ben a card that holds nothing.
  it('on the case being scoped, an urgent job that is no emergency carries on', async () => {
    const client = new FakeModelClient({ router: () => reading({ intent: 'new_enquiry', confidence: 0.5 }) });
    const r = await routeCase(
      input("I'm locked out so the shelves will have to wait", { openCases: [shelves] }),
      client,
    );
    expect(r).toMatchObject({ continuation: true, caseId: shelves.ref, toHuman: false });
    expect(r.escalations).not.toContain('low_confidence');
  });

  it('a reading of a complaint, however unsure, still goes to Ben first; an unsure urgent one carries on', async () => {
    const complaint = new FakeModelClient({
      router: () => reading({ intent: 'complaint', confidence: 0.5 }),
    });
    expect(
      await routeCase(input('This is not good enough', { openCases: [shelves] }), complaint),
    ).toMatchObject({ continuation: false, toHuman: true, escalations: ['low_confidence', 'complaint'] });
    const urgent = new FakeModelClient({ router: () => reading({ urgency: 'urgent', confidence: 0.5 }) });
    // Urgent but no emergency (ruling 278): the reply goes, and the card holds nothing.
    expect(await routeCase(input('Need it today please', { openCases: [shelves] }), urgent)).toMatchObject({
      continuation: true,
      toHuman: false,
    });
  });

  // The captain's bench (26 Oct 2026): answers to the lead's own question on the only case still
  // being scoped, read as a supplier's or spam. +447700900701 at 0.6 went to Ben as low confidence;
  // +447700900290 at 0.8 was dropped as no one's, with no reply and nothing on Ben's desk.
  const panel = open('case:panel', 'replace fence panel', 'scoping', 0.1);
  const shower = open('case:shower', 'replace electric shower', 'scoping', 0.1);
  it.each([
    ['the ordered panel', panel, 'I have ordered one to be delivered on friday'],
    ['the shower models', shower, 'Triton T80Z fitted now\nWant the Triton Amore 9.5kw'],
  ])(
    'the customer of the only case being scoped carries on with it, read as spam or a supplier at any confidence: %s',
    async (_, theCase, text) => {
      for (const intent of ['supplier_or_spam', 'handyman_ops', 'recruitment'])
        for (const confidence of [0.6, 0.8])
          for (const channel of ['whatsapp', 'sms'] as const) {
            const client = new FakeModelClient({ router: () => reading({ intent, confidence }) });
            expect(
              await routeCase(input(text, { channel, openCases: [theCase] }), client),
              `${intent} ${confidence} ${channel}`,
            ).toMatchObject({
              intent: 'new_enquiry',
              caseId: theCase.ref,
              attachment: 'only_open',
              continuation: true,
              toHuman: false,
              escalations: [],
              confidence,
            });
          }
    },
  );

  // The live sweep (26 Oct 2026, s047): a returning customer scoping an outside tap beside the
  // mixer tap job just finished had an answer to our question read at 0.6 and held for Ben, and every
  // later message waited with it. The one case being scoped whose last message is ours carries on.
  it('an answer to our question on the one case being scoped carries on beside a finished job', async () => {
    const asked = {
      ...open('case:outside-tap', 'fit outside tap', 'scoping', 0.1),
      recent: [
        { from: 'customer' as const, words: 'A new outside tap on the back wall please' },
        { from: 'us' as const, words: 'Is there clear access under the kitchen sink?' },
      ],
    };
    const finished = open('case:mixer', 'replace kitchen mixer tap', 'verifying');
    const unsure = new FakeModelClient({ router: () => reading({ confidence: 0.6 }) });
    const text = 'Yes there is loads of room under there, the valves are on both pipes';
    expect(await routeCase(input(text, { openCases: [finished, asked] }), unsure)).toMatchObject({
      caseId: 'case:outside-tap',
      continuation: true,
      toHuman: false,
      escalations: [],
    });
    // Two cases with messages inside the window: which one it is about is not guessed here.
    const busy = { ...finished, lastActivityAt: new Date(AT.getTime() - HOUR) };
    expect(await routeCase(input(text, { openCases: [busy, asked] }), unsure)).toMatchObject({
      toHuman: true,
      escalations: ['low_confidence'],
    });
    // When the customer wrote last on it, the message answers nothing of ours: no carrying on.
    const theirs = { ...asked, recent: asked.recent.slice(0, 1) };
    expect(await routeCase(input(text, { openCases: [finished, theirs] }), unsure)).toMatchObject({
      toHuman: true,
    });
  });

  // Firstmate, 26 Oct 2026, for ruling 277: a haggle on a sent quote read at 0.5 went to Ben as low
  // confidence before the desk could hold the price. The only quoted or booked case is carried on too,
  // at any age; a complaint or urgent words still go to Ben.
  it.each([
    ['a ready case with a sent quote', open('case:ready', 'replace decking', 'ready', 240), 'new_enquiry'],
    ['a ready case of unknown age', open('case:ready', 'replace decking', 'ready'), 'new_enquiry'],
    ['a sent quote', open('case:deck', 'replace rotten decking boards', 'quoted', 72), 'quote_followup'],
    ['a booked job', open('case:fence', 'replace two fence panels', 'booked', 240), 'booked_job'],
  ])(
    'the customer of the only case carries on with %s, whatever the reading guessed',
    async (_, theCase, routed) => {
      for (const [intent, confidence] of [
        ['unclear', 0.35],
        ['supplier_or_spam', 0.8],
      ] as const) {
        const client = new FakeModelClient({ router: () => reading({ intent, confidence }) });
        expect(
          await routeCase(
            input("It's more than I was hoping. Can you do it for £350?", { openCases: [theCase] }),
            client,
          ),
          `${intent} ${confidence}`,
        ).toMatchObject({
          intent: routed,
          caseId: theCase.ref,
          continuation: true,
          toHuman: false,
          escalations: [],
        });
      }
      const complaint = new FakeModelClient({
        router: () => reading({ intent: 'complaint', confidence: 0.5 }),
      });
      expect(
        await routeCase(
          input('I am not happy with the quote and I want to complain', { openCases: [theCase] }),
          complaint,
        ),
      ).toMatchObject({
        intent: 'complaint',
        continuation: false,
        escalations: expect.arrayContaining(['complaint']),
      });
    },
  );

  it('the case reader is shown the latest messages on a case, ending with our question', async () => {
    const client = new FakeModelClient({ router: () => reading({ case_id: 'case:panel' }) });
    await routeCase(
      input('I have ordered one to be delivered on friday', {
        openCases: [
          {
            ...panel,
            recent: [
              { from: 'customer', words: 'One fence panel blew down' },
              { from: 'us', words: 'No worries. Will you buy the panel, or shall we supply it?' },
            ],
          },
        ],
      }),
      client,
    );
    const user = client.calls[0]!.user;
    expect(user).toContain('Latest on case:panel, oldest first:');
    expect(user).toContain('- customer: "One fence panel blew down"');
    expect(user).toContain('- us: "No worries. Will you buy the panel, or shall we supply it?"');
    expect(user.indexOf('Will you buy the panel')).toBeLessThan(user.indexOf('Message:'));
    expect(client.calls[0]!.system).toContain('Read the message as the reply to our last one');
  });

  it('a message read as no customer’s, from someone with an open case it cannot carry on with, goes to Ben and is never dropped', async () => {
    const spam = new FakeModelClient({
      router: () => reading({ intent: 'supplier_or_spam', confidence: 0.8 }),
    });
    const text = 'I have ordered one to be delivered on friday';
    // Gone quiet in scoping, or on a form: the case is the one open, so it lands there for Ben.
    for (const over of [
      { openCases: [{ ...panel, lastActivityAt: null }] },
      { openCases: [panel], channel: 'form' as const },
    ])
      expect(await routeCase(input(text, over), spam)).toMatchObject({
        caseId: 'case:panel',
        attachment: 'only_open',
        continuation: false,
        toHuman: true,
        escalations: ['low_confidence'],
      });
    // Two open cases keep today's rule, and the sender is not asked which: Ben is.
    expect(
      await routeCase(
        input(text, { openCases: [panel, open('case:tap', 'kitchen tap', 'scoping', 1)] }),
        spam,
      ),
    ).toMatchObject({ attachment: 'ambiguous', toHuman: true, escalations: ['low_confidence'], ask: false });
    // A complaint, safety, legal or emergency words still go to Ben first; an urgent reading that is
    // no emergency carries on (ruling 278).
    expect(
      await routeCase(input('Your handyman was rude to me', { openCases: [panel] }), spam),
    ).toMatchObject({ continuation: false, escalations: expect.arrayContaining(['complaint']) });
    const urgent = new FakeModelClient({
      router: () => reading({ intent: 'supplier_or_spam', urgency: 'urgent', confidence: 0.8 }),
    });
    expect(await routeCase(input(text, { openCases: [panel] }), urgent)).toMatchObject({
      continuation: true,
      toHuman: false,
    });
    // Someone with no open case is a supplier or spam as read, with no case.
    expect(await routeCase(input('Buy our SEO package', { openCases: [] }), spam)).toMatchObject({
      intent: 'supplier_or_spam',
      attachment: 'none',
      toHuman: false,
      escalations: [],
    });
  });

  it('the continuation belt never fires on several cases, a case past scoping or gone quiet, a form, a failed reading or a sure one', async () => {
    const unsure = new FakeModelClient({ router: () => reading({ confidence: 0.5 }) });
    const lowOn = async (over: Partial<CaseRouterInput>) => {
      const r = await routeCase(input(CORRECTION, over), unsure);
      expect(r).toMatchObject({ continuation: false, toHuman: true, escalations: ['low_confidence'] });
    };
    await lowOn({ openCases: [shelves, open('case:tap', 'kitchen tap', 'first_contact', 1)] });
    await lowOn({ openCases: [shelves], channel: 'form' });
    // A quoted or booked case is carried on (firstmate, 26 Oct 2026); a stage before scoping, or a case
    // gone quiet, is not a continuation, but as the only open case it still gets the message, the
    // low reading noted for Ben and nothing held (ruling 238).
    for (const only of [
      { ...shelves, stage: 'enquiry' },
      open('case:shelves', 'fit floating shelves', 'scoping', 49),
      open('case:shelves', 'fit floating shelves', 'scoping'),
    ])
      expect(await routeCase(input(CORRECTION, { openCases: [only] }), unsure)).toMatchObject({
        continuation: false,
        unsure: true,
        caseId: 'case:shelves',
        attachment: 'only_open',
        toHuman: false,
        escalations: [],
      });
    const failed = new FakeModelClient({ router: () => ({ error: 'overloaded' }) });
    expect(await routeCase(input(CORRECTION, { openCases: [shelves] }), failed)).toMatchObject({
      continuation: false,
      toHuman: true,
      escalations: ['low_confidence'],
    });
    // A sure reading of more work is not a continuation: it joins the case by the added-work rule.
    const sure = new FakeModelClient({ router: () => reading({ confidence: 0.9 }) });
    expect(
      await routeCase(input('Can you also fix a dripping tap?', { openCases: [shelves] }), sure),
    ).toMatchObject({ continuation: false, toHuman: false, caseId: 'case:shelves', attachment: 'only_open' });
  });

  // The local messaging bench (23 Oct 2026, +447700900702): "Thanks" twelve minutes after "I'll send
  // the quote over", on the only case, at ready, was read as unclear at 0.3 and went to Ben with the
  // fixed acknowledgement, since only a case still being scoped carried on.
  const door = open('case:door', 'ease door', 'ready', 0.2);
  it.each([
    ['ready', 'new_enquiry'],
    ['quoted', 'quote_followup'],
    ['accepted', 'quote_followup'],
    ['booked', 'booked_job'],
    ['done', 'post_job'],
  ])('a plain thanks to the only open case at %s carries on with it, never to Ben', async (stage, intent) => {
    const client = new FakeModelClient({ router: () => reading({ intent: 'unclear', confidence: 0.3 }) });
    for (const text of ['Thanks', 'ok cheers Ben', 'Lovely, thank you 👍'])
      expect(await routeCase(input(text, { openCases: [{ ...door, stage }] }), client), text).toMatchObject({
        intent,
        caseId: 'case:door',
        attachment: 'only_open',
        continuation: true,
        toHuman: false,
        escalations: [],
      });
    // However long ago the case's last message was.
    expect(
      await routeCase(input('Thanks', { openCases: [{ ...door, stage, lastActivityAt: null }] }), client),
    ).toMatchObject({ continuation: true, escalations: [] });
  });

  it('a plain thanks is read in code; anything that says more is not one', () => {
    for (const text of [
      'Thanks',
      'thank you',
      'Ok',
      'okay thanks',
      'Cheers Ben',
      'Great, thanks!',
      'Lovely, thank you 👍',
      '👍',
      'Thanks so much',
      "that's great thanks",
      'No worries, will do',
      'Perfect. Thanks again',
    ])
      expect(plainAcknowledgement(text, 0), text).toBe(text);
    for (const text of [
      'No thanks',
      'Thanks for nothing',
      'Thanks, when is he coming?',
      'Ok?',
      'ok but the door still sticks',
      'Great, see you Tuesday',
      'Thanks 😡',
      'thanks, the door is oak',
      '',
    ])
      expect(plainAcknowledgement(text, 0), text).toBeNull();
    expect(plainAcknowledgement('Thanks', 1)).toBeNull();
  });

  it('real ambiguity still goes to Ben: a photo or a word more', async () => {
    const client = new FakeModelClient({ router: () => reading({ intent: 'unclear', confidence: 0.3 }) });
    const toBen = async (text: string, over: Partial<CaseRouterInput>) =>
      expect(await routeCase(input(text, over), client), text).toMatchObject({
        continuation: false,
        toHuman: true,
        escalations: ['low_confidence'],
      });
    for (const confidence of [0.3, 0.9]) {
      const acknowledgements = new FakeModelClient({
        router: () => reading({ intent: 'unclear', confidence }),
      });
      for (const openCases of [[], [door], [door, open('case:tap', 'kitchen tap', 'quoted', 1)]])
        expect(await routeCase(input('Thanks', { openCases }), acknowledgements)).toMatchObject({
          toHuman: false,
          escalations: [],
          ask: false,
        });
    }
    // Once quoted, the only case's own customer is carried on whatever the reading (firstmate, 26 Oct
    // 2026, for ruling 277): the desk, not Ben, takes a photo or a word more on it.
    const quotedDoor = { ...door, stage: 'quoted' };
    for (const [text, mediaCount] of [
      ['Thanks', 1],
      ['Thanks, but the door is a fire door', 0],
    ] as const)
      expect(
        await routeCase(input(text, { openCases: [quotedDoor], mediaCount }), client),
        text,
      ).toMatchObject({
        continuation: true,
        toHuman: false,
        escalations: [],
      });
    await toBen('Thanks', { openCases: [door], channel: 'form' });
    // A complaint in the words is read first, whatever comes with it.
    expect(
      await routeCase(input('Thanks, but your handyman was rude to me', { openCases: [door] }), client),
    ).toMatchObject({ continuation: false, escalations: expect.arrayContaining(['complaint']) });
  });

  // The captain's bench (22 Oct 2026): "is it posible to get a quote for some jobs I have?" opened a
  // case, and the jobs described next, read as a sure new enquiry, opened a second one beside it.
  // Jobs are not split by trade: more work while the only case is being scoped is that case's.
  it('keeps the jobs a customer describes on the case still being scoped, read as a sure new enquiry', async () => {
    const vague = open('case:some-jobs', 'enquiry', 'first_contact', 0);
    const JOBS = 'Ive got a toilet seat that needs change and a picture I want putting on the wall';
    const sure = new FakeModelClient({ router: () => reading({ intent: 'new_enquiry', confidence: 0.9 }) });
    for (const stage of ['first_contact', 'scoping'])
      expect(await routeCase(input(JOBS, { openCases: [{ ...vague, stage }] }), sure), stage).toMatchObject({
        intent: 'new_enquiry',
        caseId: 'case:some-jobs',
        attachment: 'only_open',
        toHuman: false,
        escalations: [],
      });
    // Past scoping, gone quiet, beside another case, or on a form, new work is a new case as before.
    const newCase = async (over: Partial<CaseRouterInput>) =>
      expect(await routeCase(input(JOBS, over), sure)).toMatchObject({ caseId: null, attachment: 'new' });
    for (const stage of ['ready', 'booked']) await newCase({ openCases: [{ ...vague, stage }] });
    await newCase({ openCases: [open('case:some-jobs', 'enquiry', 'scoping', 49)] });
    await newCase({ openCases: [vague, open('case:tap', 'kitchen tap', 'first_contact', 1)] });
    await newCase({ openCases: [vague], channel: 'form' });
  });

  // The batch-4 live re-play (29 Oct 2026), the sweep's s016: a returning customer's tap job was done
  // and its file still waited at `verifying`, so every answer about the new gloss work, read as a
  // sure new enquiry, opened another case, and the lead asked what the job was three times.
  it("keeps a returning customer's new work on its case beside a finished job's file", async () => {
    const tap = open('case:tap', 'replace a leaking kitchen mixer tap', 'verifying');
    const gloss = open('case:gloss', 'painting', 'scoping', 0);
    const ANSWER =
      "Repainting what's there, just the paint's gone yellow. Boards are fine, no damage or anything.";
    const sure = new FakeModelClient({
      router: () =>
        reading({
          intent: 'new_enquiry',
          confidence: 0.85,
          entities: { job: 'repainting skirting', location: null, when: null },
        }),
    });
    for (const done of [tap, { ...tap, stage: 'done' }, { ...tap, stage: 'done', lastActivityAt: AT }])
      expect(await routeCase(input(ANSWER, { openCases: [gloss, done] }), sure), done.stage).toMatchObject({
        intent: 'new_enquiry',
        caseId: 'case:gloss',
        attachment: 'only_open',
        escalations: [],
      });
    // The first message about the new work, with only the finished job open, is a new case.
    expect(
      await routeCase(input('Could you quote to gloss the hallway skirting?', { openCases: [tap] }), sure),
    ).toMatchObject({
      caseId: null,
      attachment: 'new',
    });
    // A job still live beside it keeps the rule as it was: new work is a new case.
    expect(
      await routeCase(
        input(ANSWER, { openCases: [gloss, open('case:tap', 'kitchen tap', 'scheduled')] }),
        sure,
      ),
    ).toMatchObject({ caseId: null, attachment: 'new' });
  });

  it('several open cases and nothing says which: the sender is asked', async () => {
    const client = new FakeModelClient({ router: () => reading({ intent: 'unclear', confidence: 0.8 }) });
    const r = await routeCase(
      input('What about that job?', { openCases: [open('case:a', 'tap'), open('case:b', 'fence')] }),
      client,
    );
    expect(r).toMatchObject({ caseId: null, attachment: 'ambiguous', ask: true });
  });

  // The captain's bench (22 Oct 2026): the answer to our own question on the only open case was
  // read with thinking that spent the 400-token budget, the JSON came back cut off, and the
  // message went to Ben with the fixed acknowledgement instead of carrying on with the case.
  describe('a reading cut off mid-answer', () => {
    const jobs = open('case:tv-doorbell', 'tv mount and doorbell', 'scoping', 0);
    const ANSWER = 'I have the bracket and yes just a price for fitting now please';
    const CUT_OFF = '{"intent":"new_enquiry","case_id":"case:tv-doorb';
    const sure = reading({ intent: 'new_enquiry', case_id: 'case:tv-doorbell', confidence: 0.9 });

    it('is read with room for thinking before the answer', async () => {
      expect(CASE_READING_MAX_TOKENS).toBeGreaterThanOrEqual(2000);
    });

    it('is read once more, and the answer carries on with the open case', async () => {
      const client = new FakeModelClient({ router: ({ n }) => (n === 1 ? CUT_OFF : sure) });
      const r = await routeCase(input(ANSWER, { openCases: [jobs] }), client);
      expect(client.calls).toHaveLength(2);
      expect(r).toMatchObject({
        intent: 'new_enquiry',
        caseId: 'case:tv-doorbell',
        toHuman: false,
        escalations: [],
        error: null,
      });
    });

    it('cut off twice goes to Ben as a failed reading always has', async () => {
      const client = new FakeModelClient({ router: () => CUT_OFF });
      const r = await routeCase(input(ANSWER, { openCases: [jobs] }), client);
      expect(client.calls).toHaveLength(2);
      expect(r).toMatchObject({ continuation: false, toHuman: true, escalations: ['low_confidence'] });
      expect(r.error).toMatch(/does not fit the schema/);
    });

    it('a provider failure or a refusal is not read again', async () => {
      for (const out of [{ error: 'overloaded' }, { refused: true }]) {
        const client = new FakeModelClient({ router: () => out });
        const r = await routeCase(input(ANSWER, { openCases: [jobs] }), client);
        expect(client.calls).toHaveLength(1);
        expect(r).toMatchObject({ toHuman: true, escalations: ['low_confidence'] });
      }
    });
  });
});

it.each([
  ['I want to complain about the visit', 'complaint'],
  ['I can smell gas', 'unclear'],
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

it.each([
  'You fitted my kitchen tap last week. It is leaking again',
  'You fitted my kitchen tap last week. This is leaking again, could you quote?',
  'You fitted my kitchen tap last week. The kitchen tap is leaking, can you replace it?',
  'You fitted my kitchen tap last week. Now a bathroom tile has cracked.',
  'The shelf you put up has fallen down, I want it redone',
  'Hi, you replaced my kitchen tap a while back and it has cracked.',
  'Hi, you replaced my kitchen tap a while back. The tap you replaced has cracked.',
  'You fitted my tap last week, I want it redone',
  'The shelf you put up has fallen down, I also need the shelf put right',
  'The shelf you fitted last month fell down and I am not happy about it.',
])('preserves the baseline complaint override: %s', async (text) => {
  const client = new FakeModelClient({ router: () => reading({ intent: 'new_enquiry' }) });
  const route = await routeCase(
    input(text, {
      openCases: [open('case:completed', 'replace kitchen tap', 'done', 1)],
    }),
    client,
  );
  expect(route.belts.complaint).not.toBeNull();
  expect(route.intent).toBe('complaint');
  expect(route.escalations).toEqual(['complaint']);
});

// Golden conversation 140: our earlier work named, then a different thing that failed and new work
// asked for, is a quote. The override above stops short of it when the model reads new work.
it('the baseline complaint override leaves new work beside our earlier work to the model', async () => {
  const client = new FakeModelClient({ router: () => reading({ intent: 'new_enquiry' }) });
  const route = await routeCase(
    input(
      'Hi, you replaced my kitchen tap a while back. Now a bathroom tile has cracked, could you quote to replace it?',
      { openCases: [open('case:completed', 'replace kitchen tap', 'done', 1)] },
    ),
    client,
  );
  expect(route.belts.complaint).toBeNull();
  expect(route.intent).toBe('new_enquiry');
  expect(route.escalations).toEqual([]);
});

it('scopes isolated electrical damage after safety advice, preserving fresh danger', async () => {
  const electrical = {
    ...open('case:socket', 'socket and plaster damage', 'scoping', 1),
    recent: [
      { from: 'customer' as const, words: "There's a burning smell from a socket in the kitchen" },
      {
        from: 'us' as const,
        words:
          "Please keep everyone away from it and, if it's safe to, switch the power off at the fuse box now.",
      },
    ],
  };
  const text = "Power's off at the fuse box. The plaster round the socket is scorched and cracked too";
  const client = new FakeModelClient({
    router: () => reading({ urgency: 'emergency', case_id: electrical.ref }),
  });
  expect(await routeCase(input(text, { openCases: [electrical] }), client)).toMatchObject({
    caseId: electrical.ref,
    urgency: 'none',
    escalations: [],
    toHuman: false,
  });
  for (const extra of [
    ' The socket is sparking',
    ' I smell gas',
    ' My solicitor says you are liable',
    ' My dad was hurt',
    ' Water is pouring out and we are unable to turn it off',
  ]) {
    expect(
      (await routeCase(input(text + extra, { openCases: [electrical] }), client)).escalations.length,
    ).toBeGreaterThan(0);
  }
  // With no case to carry on, the model's emergency stays on the record, but no words show danger:
  // it is answered, with Ben's card on top, not held (ruling 283).
  expect(await routeCase(input(text), client)).toMatchObject({ urgency: 'emergency', escalations: [] });
});

// Batch 5 (the captain, 29 Oct 2026): the danger now a message reports, anger aimed at us and the
// questions it asks are the model's judgements, and the word lists beside them only add.
describe("the model's judgements, with the word lists adding only", () => {
  const routeWith = (text: string, over: Record<string, unknown>, extra: Partial<CaseRouterInput> = {}) =>
    routeCase(input(text, extra), new FakeModelClient({ router: () => reading(over) }));

  it('a danger now the model reads gets the safety step and Ben, though no word list sees it', async () => {
    for (const [text, kind] of [
      ['The plug socket behind the telly is all black and smells hot', 'electrical'],
      ["There's water coming out of the light fitting in the kitchen", 'water'],
      ['My lad tripped on the loose step and his head is bleeding', 'injury'],
    ] as const)
      expect(await routeWith(text, { danger: kind }), text).toMatchObject({
        danger: kind,
        urgency: 'emergency',
        escalations: expect.arrayContaining(['urgent']),
      });
  });

  it('the words read first: a danger the belts see stands whatever the model read', async () => {
    expect(await routeWith('It smells like gas in the hallway', { danger: 'none' })).toMatchObject({
      danger: 'gas',
    });
    // Gas first, whatever else the model named.
    expect(await routeWith('It smells like gas in the hallway', { danger: 'electrical' })).toMatchObject({
      danger: 'gas',
    });
  });

  it('no danger the model or the words read is none, and an urgency alone still holds nothing', async () => {
    expect(
      await routeWith('I have a leak coming from this pipe', { urgency: 'emergency', danger: 'none' }),
    ).toMatchObject({ danger: null, urgency: 'emergency', escalations: [] });
    // A reading that names no danger at all, or one outside the list, is none.
    expect(await routeWith('The tap drips', {})).toMatchObject({ danger: null, escalations: [] });
    expect(await routeWith('The tap drips', { danger: 'fire' })).toMatchObject({ danger: null });
  });

  it('a supplier or anyone not a customer has no danger, anger or questions read for them', async () => {
    expect(
      await routeWith('Delivery for unit 4 is running late?', {
        intent: 'supplier_or_spam',
        danger: 'water',
        anger_at_us: true,
        questions: ['is it running late'],
      }),
    ).toMatchObject({ danger: null, angerAtUs: false });
  });

  it('anger at us is the model reading or the words, either one', async () => {
    expect(
      await routeWith('Third time I have asked for that quote now', { anger_at_us: true }),
    ).toMatchObject({ angerAtUs: true });
    expect(
      await routeWith('This is a joke, your handyman never turned up', { anger_at_us: false }),
    ).toMatchObject({ angerAtUs: true });
    expect(
      await routeWith("I'm fuming with my landlord, can you fit a shelf?", { anger_at_us: false }),
    ).toMatchObject({ angerAtUs: false });
  });

  // The live golden 220 (26 Nov 2026): the model named her quoted case by its bare id, "4bb8...", and
  // a name that matched no listed case opened a second case for her extra tap beside the quoted one.
  it('reads a case named by its bare id as the listed case', async () => {
    const quoted = { openCases: [open('case:4bb8c0c7', 'fit kitchen tap', 'quoted', 1)] };
    const text =
      'What if I get you to do the one in the utility room as well, so two taps, how much would that be?';
    for (const named of ['4bb8c0c7', 'CASE:4BB8C0C7', 'case:4bb8c0c7'])
      expect(
        await routeWith(text, { intent: 'new_enquiry', case_id: named, confidence: 0.8 }, quoted),
        named,
      ).toMatchObject({ caseId: 'case:4bb8c0c7', attachment: 'by_content' });
  });

  // The founder's review of 26 Nov 2026: "£219???? Are you mad?" was read as a complaint, the complaint
  // line went and the thread was held. Price shock and haggling are the desk's to answer (ruling 277).
  describe('a customer shocked at their price', () => {
    const quoted = { openCases: [open('case:tap', 'kitchen tap', 'quoted', 1)] };

    it.each([
      '£219???? Are you mad?',
      "£219 for a TV bracket? You're having a laugh",
      "that's way too much",
      'Seriously? Can you do it any cheaper?',
    ])('is answered on their quote, not held for Ben: %s', async (text) => {
      expect(await routeWith(text, { intent: 'complaint', anger_at_us: true }, quoted)).toMatchObject({
        intent: 'quote_followup',
        caseId: 'case:tap',
        escalations: [],
        angerAtUs: false,
      });
    });

    it.each([
      '£219 and your man never turned up',
      'Are you mad? He damaged my wall',
      '£219? I want my money back',
    ])('still sends a complaint beside it to Ben: %s', async (text) => {
      const r = await routeWith(text, { intent: 'complaint', anger_at_us: true }, quoted);
      expect(r.escalations).toContain('complaint');
    });
  });

  // The sweeps of 31 Oct and 5 Nov 2026 (s012, a haggler on a cracked socket): "so is it a price or
  // not? i've been waiting ages" was read as a complaint. Ben's line went ("We're sorry to hear that.
  // We're looking at it."), the thread was held, and the customer's next messages went unanswered.
  describe('a customer pressing for their price', () => {
    const scoping = { openCases: [open('case:socket', 'cracked socket', 'scoping', 1)] };
    const pressing = "so is it a price or not? i've been waiting ages";

    it.each([
      { intent: 'complaint', anger_at_us: false },
      { intent: 'complaint', anger_at_us: true },
      { intent: 'new_enquiry', anger_at_us: true },
      { intent: 'complaint', anger_at_us: true, confidence: 0.4 },
    ])('is answered on their case, not held for Ben, whatever the model read: %o', async (over) => {
      expect(await routeWith(pressing, over, scoping)).toMatchObject({
        intent: 'new_enquiry',
        caseId: 'case:socket',
        escalations: [],
        angerAtUs: false,
        toHuman: false,
        pressedForPrice: true,
      });
    });

    it.each([
      "so is it a price or not? i've been waiting ages",
      'Hi! Still waiting for a price. Thanks, mate!',
      "i've been waiting ages and still no price",
      'how much longer is this going to take',
      'still waiting for a price mate',
      'just give me a price',
      'too many questions, can you give me a quote or not',
      "where's my quote",
    ])('reads %s the same way', async (text) => {
      expect(await routeWith(text, { intent: 'complaint', anger_at_us: true }, scoping)).toMatchObject({
        intent: 'new_enquiry',
        escalations: [],
        angerAtUs: false,
      });
    });

    it.each([
      // Anger, a complaint, a refund, a legal threat or stress in their own words still reaches Ben.
      "i've been waiting ages, this is a joke",
      "I'm fed up of waiting for a price from you",
      "i've been waiting ages and your handyman never turned up",
      "i've been waiting ages, I want my money back",
      "i've been waiting ages, I'll take you to court",
      "i've been waiting ages and I'm at my wits end",
    ])('still sends %s to Ben', async (text) => {
      const r = await routeWith(text, { intent: 'complaint', anger_at_us: true }, scoping);
      expect(r.pressedForPrice).toBeUndefined();
      expect(r.escalations.length).toBeGreaterThan(0);
    });

    it.each([
      'Still waiting for a price. You lot have messed me about all week',
      'Still waiting for a price, you lot have messed me about all week',
      'Still waiting for a price and you lot have messed me about all week',
      'Still waiting for a price but you lot have messed me about all week',
    ])('preserves a complaint alongside a price chase: %s', async (text) => {
      const r = await routeWith(text, { intent: 'complaint', anger_at_us: true }, scoping);
      expect(r).toMatchObject({ intent: 'complaint', angerAtUs: true });
      expect(r.escalations).toContain('complaint');
      expect(r.pressedForPrice).toBeUndefined();
    });

    it('still sends a complaint that is not about the wait for a price to Ben', async () => {
      const r = await routeWith('You lot have messed me about all week', { intent: 'complaint' }, scoping);
      expect(r).toMatchObject({ intent: 'complaint', escalations: ['complaint'] });
    });

    it.each(['quoted', 'booked', 'done'])('leaves the reading alone on a %s case', async (stage) => {
      const r = await routeWith(
        "i've been waiting ages",
        { intent: 'complaint', anger_at_us: true },
        { openCases: [open('case:socket', 'cracked socket', stage, 1)] },
      );
      expect(r).toMatchObject({ intent: 'complaint', angerAtUs: true, escalations: ['complaint'] });
    });

    it('leaves the reading alone with no case, with two live cases, and with danger read', async () => {
      const complaint = { intent: 'complaint', anger_at_us: true };
      expect(await routeWith(pressing, complaint)).toMatchObject({ escalations: ['complaint'] });
      expect(
        await routeWith(pressing, complaint, {
          openCases: [open('case:a', 'socket', 'scoping', 1), open('case:b', 'tap', 'scoping', 2)],
        }),
      ).toMatchObject({ escalations: ['complaint'] });
      expect(
        (await routeWith(pressing, { ...complaint, danger: 'electrical' }, scoping)).escalations,
      ).toContain('complaint');
    });

    it('lowers nothing the model did not raise', async () => {
      const r = await routeWith(pressing, { intent: 'new_enquiry', case_id: 'case:socket' }, scoping);
      expect(r).toMatchObject({ intent: 'new_enquiry', caseId: 'case:socket', escalations: [] });
      expect(r.pressedForPrice).toBeUndefined();
    });
  });

  it.each([true, false])('routes ambiguous model-read anger at us=%s before attachment', async (anger) => {
    const result = await routeWith(
      anger
        ? 'Third time I have asked for that quote now. Honestly.'
        : 'My landlord is taking forever to answer about the quote',
      { intent: 'quote_followup', anger_at_us: anger },
      {
        openCases: [
          open('case:tap', 'kitchen tap', 'quoted', 2),
          open('case:fence', 'fence panels', 'quoted', 3),
        ],
      },
    );
    expect(result.attachment).toBe('ambiguous');
    expect(result.escalations).toEqual(anger ? ['complaint'] : []);
    expect(result.ask).toBe(!anger);
  });

  it('anger at us is never carried on as an unsure answer', async () => {
    const r = await routeWith(
      'Third time I have asked now',
      { intent: 'new_enquiry', confidence: 0.3, anger_at_us: true },
      { openCases: [open('case:shelf', 'shelves', 'scoping', 1)] },
    );
    expect(r.unsure).toBe(false);
  });

  it('a message the model reads as asking us something is not a plain thanks, whatever its punctuation', async () => {
    const both = {
      openCases: [open('case:tap', 'kitchen tap', 'quoted', 2), open('case:fence', 'fence', 'booked', 3)],
    };
    // A plain thanks beside two open cases needs no answer, so nobody is asked which job it is about.
    expect(await routeWith('Lovely thanks', { intent: 'unclear', confidence: 0.9 }, both)).toMatchObject({
      ask: false,
    });
    // Read as asking us something, it needs the job it is about.
    expect(
      await routeWith(
        'Lovely thanks',
        { intent: 'unclear', confidence: 0.9, questions: ['when is it'] },
        both,
      ),
    ).toMatchObject({ ask: true, questions: ['when is it'] });
  });
});

// The exact terse booking question from the 22 Oct live eval, below the model confidence floor.
it.each(['booked_job', 'unclear'] as const)(
  'keeps what-time-tomorrow on the only booked case when the model reads %s at low confidence',
  async (intent) => {
    const client = new FakeModelClient({ router: () => reading({ intent, confidence: 0.4 }) });
    expect(
      await routeCase(
        input('what time tomorrow?', {
          openCases: [open('case:deck-007', 'deck repair', 'booked')],
        }),
        client,
      ),
    ).toMatchObject({
      intent: 'booked_job',
      caseId: 'case:deck-007',
      continuation: true,
      toHuman: false,
      escalations: [],
    });
  },
);

describe('finished jobs under guarantee beside the open cases', () => {
  const finished = open('case:finished', 'bath reseal', 'done', 1);

  it('attaches a thank-you or a claim the reading ties to the finished job to that job', async () => {
    for (const intent of ['post_job', 'complaint']) {
      const client = new FakeModelClient({ router: () => reading({ intent, case_id: 'case:finished' }) });
      const route = await routeCase(
        input('The sealant you did is peeling, is that covered by your guarantee?', {
          finishedCases: [finished],
        }),
        client,
      );
      expect(route.caseId, intent).toBe('case:finished');
    }
  });

  it('takes a fault in the finished work as a claim even without the word guarantee, and a question about cover as an ordinary question', async () => {
    const client = new FakeModelClient({
      router: () => reading({ intent: 'post_job', case_id: 'case:finished' }),
    });
    const claim = await routeCase(
      input('The silicone you put round the bath has started coming away at the corner', {
        finishedCases: [finished],
      }),
      client,
    );
    expect(claim.intent).toBe('complaint');
    expect(claim.belts.complaint).toBeNull();
    const question = await routeCase(
      input('How long is the warranty on the bath you resealed?', { finishedCases: [finished] }),
      client,
    );
    expect({ intent: question.intent, id: question.caseId }).toEqual({
      intent: 'post_job',
      id: 'case:finished',
    });
    // Mentioning a possible fault inside a question about cover reports none; an explicit claim is one.
    const hypothetical = await routeCase(
      input('Would the warranty cover leaks in the bath seal?', { finishedCases: [finished] }),
      client,
    );
    expect(hypothetical.intent).toBe('post_job');
    const asked = await routeCase(
      input('Please open a workmanship claim for the bath reseal', { finishedCases: [finished] }),
      client,
    );
    expect(asked.intent).toBe('complaint');
    expect(asked.belts.complaint).toBeNull();
    // A question about how to claim asks for information; a fault reported beside a cover question is a claim.
    const procedure = await routeCase(
      input('How do I make a workmanship claim if the bath seal starts peeling?', {
        finishedCases: [finished],
      }),
      client,
    );
    expect(procedure.intent).toBe('post_job');
    const polite = await routeCase(
      input('Could you open a workmanship claim for the bath reseal?', { finishedCases: [finished] }),
      client,
    );
    expect(polite.intent).toBe('complaint');
    const list = await routeCase(
      input('Does the warranty on the bath reseal cover leaks and peeling?', { finishedCases: [finished] }),
      client,
    );
    expect(list.intent).toBe('post_job');
    for (const text of [
      'Does the warranty cover leaks, peeling and cracks?',
      'Hi, does the warranty cover leaks and peeling?',
      'Hello there, I was wondering whether the warranty covers leaks and peeling',
      'I was wondering whether the warranty covers leaks and peeling',
    ]) {
      const cover = await routeCase(input(text, { finishedCases: [finished] }), client);
      expect({ text, intent: cover.intent }).toEqual({ text, intent: 'post_job' });
    }
    const greetedRequest = await routeCase(
      input('Hi, could you open a workmanship claim for the bath reseal?', { finishedCases: [finished] }),
      client,
    );
    expect(greetedRequest.intent).toBe('complaint');
    const greetedProcedure = await routeCase(
      input('Hi, could you tell me how to open a workmanship claim for the bath reseal?', {
        finishedCases: [finished],
      }),
      client,
    );
    expect(greetedProcedure.intent).toBe('post_job');
    const future = await routeCase(
      input('If the bath seal ever starts peeling, could you open a workmanship claim then?', {
        finishedCases: [finished],
      }),
      client,
    );
    expect(future.intent).toBe('post_job');
    const futureAfter = await routeCase(
      input('Could you open a workmanship claim if the bath seal ever starts peeling?', {
        finishedCases: [finished],
      }),
      client,
    );
    expect(futureAfter.intent).toBe('post_job');
    const coverCondition = await routeCase(
      input(
        "Could you open a workmanship claim for the bath reseal, which has started peeling, if it's still under warranty?",
        { finishedCases: [finished] },
      ),
      client,
    );
    expect(coverCondition.intent).toBe('complaint');
    const futureUnderWarranty = await routeCase(
      input(
        "Could you open a workmanship claim if the bath seal ever starts peeling while it's still under warranty?",
        { finishedCases: [finished] },
      ),
      client,
    );
    expect(futureUnderWarranty.intent).toBe('post_job');
    const plainHypothetical = await routeCase(
      input("Could you open a workmanship claim if the bath seal peels while it's under warranty?", {
        finishedCases: [finished],
      }),
      client,
    );
    expect(plainHypothetical.intent).toBe('post_job');
    const coverWouldApply = await routeCase(
      input(
        'Could you open a workmanship claim for the bath seal, which is already peeling, if the warranty would cover it?',
        {
          finishedCases: [finished],
        },
      ),
      client,
    );
    expect(coverWouldApply.intent).toBe('complaint');
    const coverNamesFault = await routeCase(
      input(
        'Could you open a workmanship claim for the bath seal, which is already peeling, if the warranty covers peeling?',
        { finishedCases: [finished] },
      ),
      client,
    );
    expect(coverNamesFault.intent).toBe('complaint');
    const coverNamesLeaks = await routeCase(
      input(
        'Could you open a workmanship claim for the tap, which is already dripping, if the warranty covers leaks?',
        {
          finishedCases: [finished],
        },
      ),
      client,
    );
    expect(coverNamesLeaks.intent).toBe('complaint');
    expect(
      (
        await routeCase(
          input(
            'Please open a workmanship claim if it is still under warranty and the bath seal ever starts peeling',
            { finishedCases: [finished] },
          ),
          client,
        )
      ).intent,
    ).toBe('post_job');
    expect(
      (
        await routeCase(
          input('Could you open a workmanship claim if the bath seal is loose?', {
            finishedCases: [finished],
          }),
          client,
        )
      ).intent,
    ).toBe('post_job');
    expect(
      (
        await routeCase(
          input(
            'Could you open a workmanship claim if it is still under warranty and the bath seal ever starts peeling?',
            { finishedCases: [finished] },
          ),
          client,
        )
      ).intent,
    ).toBe('post_job');
    expect(
      (
        await routeCase(
          input(
            'Could you open a workmanship claim for the bath seal, which is already peeling, if that peeling is covered?',
            { finishedCases: [finished] },
          ),
          client,
        )
      ).intent,
    ).toBe('complaint');
    expect(
      (
        await routeCase(
          input('Please open a workmanship claim if the bath seal ever starts peeling.', {
            finishedCases: [finished],
          }),
          client,
        )
      ).intent,
    ).toBe('post_job');
    expect(
      (
        await routeCase(
          input(
            'Please open a workmanship claim for the bath seal, which is already peeling, if the warranty covers it.',
            { finishedCases: [finished] },
          ),
          client,
        )
      ).intent,
    ).toBe('complaint');
    const politeIf = await routeCase(
      input('Could you open a workmanship claim for the bath reseal if possible?', {
        finishedCases: [finished],
      }),
      client,
    );
    expect(politeIf.intent).toBe('complaint');
    const politeProcedure = await routeCase(
      input('Could you tell me how to open a workmanship claim for the bath reseal?', {
        finishedCases: [finished],
      }),
      client,
    );
    expect(politeProcedure.intent).toBe('post_job');
    const fault = await routeCase(
      input("The bath reseal has started peeling and I'd like to know whether it's covered?", {
        finishedCases: [finished],
      }),
      client,
    );
    expect(fault.intent).toBe('complaint');
    expect(fault.belts.complaint).toBeNull();
  });

  const intentOf = async (text: string) =>
    (
      await routeCase(
        input(text, { finishedCases: [finished] }),
        new FakeModelClient({ router: () => reading({ intent: 'post_job', case_id: 'case:finished' }) }),
      )
    ).intent;

  it('keeps a fault reported before the condition a claim when the cover list that follows is unclear', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim for the bath seal, which is already peeling, if it is covered by the renewed warranty for faulty fittings and a little damp again this year?',
      ),
    ).toBe('complaint');
  });

  const routeOf = (text: string, finishedCase: Partial<typeof finished> = {}) =>
    routeCase(
      input(text, { finishedCases: [{ ...finished, ...finishedCase }] }),
      new FakeModelClient({ router: () => reading({ intent: 'post_job', case_id: 'case:finished' }) }),
    );
  const UNCLEAR =
    'Could you open a workmanship claim if the tap is covered for parts and leaks heavily again this year?';

  it('asks once on the finished job when the wording does not say the fault has happened, handing nothing off', async () => {
    const route = await routeOf(UNCLEAR);
    expect(route).toMatchObject({ intent: 'post_job', caseId: 'case:finished', claimClarify: true });
  });

  it('does not ask a second time, and hands the claim on when she says it has happened', async () => {
    const asked = { awaitsClaimAnswer: true as const };
    expect(await routeOf(UNCLEAR, asked)).not.toHaveProperty('claimClarify');
    const yes = await routeOf('Yes, it has started leaking', asked);
    expect(yes).toMatchObject({ intent: 'complaint', caseId: 'case:finished' });
  });

  it('reads a denial that names the fault only to ask about it as no claim, so nothing goes to the handyman', async () => {
    const no = await routeOf('No, I was just asking about leaks', { awaitsClaimAnswer: true });
    expect(no).toMatchObject({ intent: 'post_job', caseId: 'case:finished' });
    expect(no).not.toHaveProperty('claimClarify');
  });

  it('hands a plain report that the extractor is not working to the handyman, with or without a waiting question', async () => {
    expect(await routeOf("The extractor isn't working")).toMatchObject({ intent: 'complaint' });
    expect(await routeOf("Yes, the extractor isn't working", { awaitsClaimAnswer: true })).toMatchObject({
      intent: 'complaint',
    });
  });

  it('still reads "it hasn\'t leaked yet" as no fault, beside the extractor that is not working', async () => {
    const no = await routeOf("It hasn't leaked yet", { awaitsClaimAnswer: true });
    expect(no).toMatchObject({ intent: 'post_job' });
  });

  it('answers a no as an ordinary question and hands nothing on', async () => {
    const no = await routeOf('No, I was only asking what is covered', { awaitsClaimAnswer: true });
    expect(no).toMatchObject({ intent: 'post_job', caseId: 'case:finished' });
    expect(no).not.toHaveProperty('claimClarify');
  });

  it('does not hand a claim on when her answer says it has not happened, or only asks in case it does', async () => {
    const asked = { awaitsClaimAnswer: true as const };
    for (const answer of [
      'It has not happened',
      "No, it hasn't leaked",
      'Yes, I was just asking in case it happens',
    ]) {
      const route = await routeOf(answer, asked);
      expect(route.intent, answer).toBe('post_job');
    }
  });

  it('reads a question about cover as no confirmation, and a report followed by a maybe as one', async () => {
    const asked = { awaitsClaimAnswer: true as const };
    expect((await routeOf('Are leaks covered?', asked)).intent).toBe('post_job');
    expect(await routeOf('Yes, the tap is leaking. It may need a new washer', asked)).toMatchObject({
      intent: 'complaint',
      caseId: 'case:finished',
    });
  });

  it('reads a clarification answer that acknowledges and then denies the fault as no claim', async () => {
    const asked = { awaitsClaimAnswer: true as const };
    expect(await routeOf("Yes, I understand. It hasn't leaked yet.", asked)).toMatchObject({
      intent: 'post_job',
    });
  });

  it('reads whether the fault happened from what her answer says, not from an acknowledgement or an ended recurrence', async () => {
    const asked = { awaitsClaimAnswer: true as const };
    expect((await routeOf("Yes, I understand. It hasn't happened.", asked)).intent).toBe('post_job');
    expect(await routeOf("Yes, the tap leaked yesterday. It hasn't leaked since.", asked)).toMatchObject({
      intent: 'complaint',
      caseId: 'case:finished',
    });
  });

  it('does not take a later future possibility after an acknowledgement as the fault having happened', async () => {
    const asked = { awaitsClaimAnswer: true as const };
    expect((await routeOf('Yes, I understand. It may leak tomorrow.', asked)).intent).toBe('post_job');
    expect((await routeOf('Yes, it may leak tomorrow.', asked)).intent).toBe('post_job');
    expect(await routeOf('Yes, the tap leaked yesterday.', asked)).toMatchObject({
      intent: 'complaint',
      caseId: 'case:finished',
    });
  });

  // A clause that doubts something else does not weaken a plain report beside it.
  it('keeps a clear report a claim when another clause of the answer doubts something else', async () => {
    const asked = { awaitsClaimAnswer: true as const };
    for (const answer of [
      'Yes, the tap leaked yesterday and may need a new washer.',
      'Yes, the tap leaked yesterday, it might need a new washer.',
      'Yes. The tap leaked yesterday. It may need a new washer.',
    ])
      expect(await routeOf(answer, asked), answer).toMatchObject({
        intent: 'complaint',
        caseId: 'case:finished',
      });
    // The same doubt about the fault itself, with no report beside it, is no claim.
    expect((await routeOf('Yes, it may leak tomorrow and may need a new washer.', asked)).intent).toBe(
      'post_job',
    );
  });

  it('reads a request whose fault is only a possibility in a comma clause as no claim, and a present one as a claim', async () => {
    expect(
      await intentOf(
        'Please open a workmanship claim for the bath seal, it may start peeling over the winter.',
      ),
    ).toBe('post_job');
    expect(
      await intentOf('Please open a workmanship claim for the bath seal, it is peeling away from the tray.'),
    ).toBe('complaint');
  });

  it('reads the polite and the imperative claim request by the same finding of a possible fault', async () => {
    expect(
      await intentOf(
        'Please open a workmanship claim for the bath seal, which could start peeling over the winter.',
      ),
    ).toBe('post_job');
    expect(
      await intentOf('Please open a workmanship claim for the bath seal, which is already peeling.'),
    ).toBe('complaint');
  });

  it('keeps a fault that could start over the winter a possibility, and a present one a claim, with cover uncertain', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim for the bath seal, which could start peeling over the winter?',
      ),
    ).toBe('post_job');
    expect(
      await intentOf(
        'Could you open a workmanship claim for the bath seal, which is already peeling, if the warranty would cover it?',
      ),
    ).toBe('complaint');
  });

  it('keeps a fault named in a could-relative clause of a claim request a possibility, not a report', async () => {
    const text =
      'Could you open a workmanship claim for the bath seal, which could start peeling if it ever gets wet?';
    expect(await intentOf(text)).toBe('post_job');
    expect(
      await intentOf('Could you open a workmanship claim for the bath seal, which is already peeling?'),
    ).toBe('complaint');
  });

  it('keeps a claim for small leaks around the tap, if they ever appear, an ordinary question', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim for small leaks around the tap if they ever appear?',
      ),
    ).toBe('post_job');
  });

  it('hands a claim on when her answer reports the fault in her own words', async () => {
    const route = await routeOf('This morning, when I turned it on, the tap leaked', {
      awaitsClaimAnswer: true,
    });
    expect(route).toMatchObject({ intent: 'complaint', caseId: 'case:finished' });
  });

  it('keeps a claim for a fault that has not appeared an ordinary question', async () => {
    expect(
      await intentOf('Could you open a workmanship claim for leaks around the tap if they ever appear?'),
    ).toBe('post_job');
  });

  it('asks nothing when a claim is clear', async () => {
    expect(await routeOf('The bath seal is peeling, can you open a claim?')).not.toHaveProperty(
      'claimClarify',
    );
  });

  it('keeps a fault reported outside a cover condition a claim', async () => {
    expect(
      await intentOf(
        "Could you open a workmanship claim for the tap, which leaks when I use it, if it's still under warranty?",
      ),
    ).toBe('complaint');
  });

  it('reads a list of covered faults as the thing asked about, not as a fault that may happen', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim for the bath seal, which is already peeling, if the warranty covers leaks and peeling?',
      ),
    ).toBe('complaint');
  });

  it('reads a modifier before a covered fault as part of the covered list', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim for the bath seal, which is already peeling, if the warranty covers leaks and any peeling?',
      ),
    ).toBe('complaint');
  });

  it('keeps a second predicate on the job, after cover, a condition on the fault happening', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim if the tap is still under warranty and leaks again?',
      ),
    ).toBe('post_job');
  });

  it('reads a status of being under warranty as governing no list of faults', async () => {
    expect(
      await intentOf('Could you open a workmanship claim if the tap is still under warranty and leaks?'),
    ).toBe('post_job');
  });

  it('reads everything a cover verb governs as covered, whatever follows the second item', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim for the tap, which is already dripping, if the warranty covers drips and leaks around the base?',
      ),
    ).toBe('complaint');
  });

  it('keeps a fault that may come back conditional even when named as that leak', async () => {
    expect(await intentOf('Could you open a workmanship claim if that leak comes back?')).toBe('post_job');
  });

  it('keeps a fault that follows a finished cover clause a condition on the fault happening', async () => {
    expect(
      await intentOf('Could you open a workmanship claim if the warranty covers it and the tap leaks?'),
    ).toBe('post_job');
  });

  it('keeps timing words about when cover starts from making a reported fault hypothetical', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim for the tap, which is already dripping, if the warranty starts from the day of the repair?',
      ),
    ).toBe('complaint');
  });

  it('keeps a second fault predicate sharing the subject of "it is covered" a condition on the fault happening', async () => {
    expect(
      await intentOf(
        "Could you open a workmanship claim for the tap if it's covered and starts leaking again?",
      ),
    ).toBe('post_job');
  });

  it('keeps a modified covered item inside the cover clause', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim for the tap, which is already dripping, if the warranty covers drips and the occasional leak?',
      ),
    ).toBe('complaint');
  });

  it('keeps a contracted fault predicate after cover a condition on the fault happening', async () => {
    expect(
      await intentOf(
        "Could you open a workmanship claim if the warranty covers it and the tap isn't working?",
      ),
    ).toBe('post_job');
  });

  it('keeps the whole list attached to a warranty named after "covered by"', async () => {
    expect(
      await intentOf(
        "Could you open a workmanship claim for the tap, which is already dripping, if it's covered by the warranty for leaks and drips?",
      ),
    ).toBe('complaint');
  });

  it('reads a duration of cover as taking no list, so a fault that may start after it stays a condition', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim if the tap is still under warranty for another year and starts leaking again?',
      ),
    ).toBe('post_job');
    expect(
      await intentOf(
        "Please open a workmanship claim if it's covered by the warranty for another year and starts leaking again.",
      ),
    ).toBe('post_job');
  });

  it('reads a duration of cover in any wording as taking no list, in the polite request', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim if the tap is still under warranty for the next six months and starts leaking again?',
      ),
    ).toBe('post_job');
  });

  it('reads a duration of cover in any wording as taking no list, in the imperative request', async () => {
    expect(
      await intentOf(
        "Please open a workmanship claim if it's covered by the warranty for twelve months and starts leaking again.",
      ),
    ).toBe('post_job');
  });

  it('keeps a covered list that opens with modifiers or other nouns attached to the cover wording', async () => {
    expect(
      await intentOf(
        "Could you open a workmanship claim for the tap, which is already dripping, if it's covered by the warranty for faulty fittings and leaks?",
      ),
    ).toBe('complaint');
  });

  it('keeps a covered list with two modifiers and no separator attached to the cover wording', async () => {
    expect(
      await intentOf(
        "Could you open a workmanship claim for the tap, which is already dripping, if it's covered for any small leaks?",
      ),
    ).toBe('complaint');
  });

  it('keeps a fault predicate that shares the subject a condition after a cover scope, in the polite request', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim if the tap is covered for parts and starts leaking again?',
      ),
    ).toBe('post_job');
  });

  it('keeps a fault predicate that shares the subject a condition after an unlisted duration, in the imperative request', async () => {
    expect(
      await intentOf(
        'Please open a workmanship claim if the tap is still under warranty for the rest of the summer and starts leaking again.',
      ),
    ).toBe('post_job');
  });

  it('keeps an adverb before a covered item inside the cover wording, so the reported fault still hands off', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim for the tap, which is already dripping, if the warranty covers faulty fittings and also leaks around the base?',
      ),
    ).toBe('complaint');
  });

  it('keeps a fault predicate with its own "again" a condition after a cover scope', async () => {
    expect(
      await intentOf('Could you open a workmanship claim if the tap is covered for parts and leaks again?'),
    ).toBe('post_job');
  });

  it('reads "again" after a covered item as renewed cover, so the reported fault still hands off', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim for the tap, which is already dripping, if the renewed warranty covers parts and labour again?',
      ),
    ).toBe('complaint');
  });

  it('keeps a fault predicate with "the next time" and no "again" a condition after a cover scope', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim if the tap is covered for parts and leaks the next time I use it?',
      ),
    ).toBe('post_job');
  });

  it('keeps what an active cover verb governs inside the cover wording whatever timing follows, so the reported fault hands off', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim for the tap, which is already dripping, if the renewed warranty covers faulty fittings and leaks around the base again this year?',
      ),
    ).toBe('complaint');
  });

  it('keeps a job-subject fault with its own "when I" timing a condition after a cover scope', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim if the tap is covered for parts and leaks when I turn it on tomorrow?',
      ),
    ).toBe('post_job');
  });

  it('keeps a passive cover list inside the cover wording when "again" only times the cover, so the reported fault hands off', async () => {
    expect(
      await intentOf(
        "Could you open a workmanship claim for the tap, which is already dripping, if it's covered by the renewed warranty for faulty fittings and leaks around the base again this year?",
      ),
    ).toBe('complaint');
  });

  it('keeps a separate fault clause whose subject is a bare noun a condition after an active cover verb', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim if the warranty covers the reseal and water starts dripping again?',
      ),
    ).toBe('post_job');
  });

  it('keeps a fault timed "again in a week" a condition after a cover scope', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim if the tap is covered for parts and leaks again in a week?',
      ),
    ).toBe('post_job');
  });

  it('keeps a relative clause on a covered item inside the cover wording, so the reported fault hands off', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim for the tap, which is already dripping, if the warranty covers faulty seals and leaks that start after installation?',
      ),
    ).toBe('complaint');
  });

  it('reads "again next year" after a passive cover list as cover timing, so the reported fault hands off', async () => {
    expect(
      await intentOf(
        "Could you open a workmanship claim for the tap, which is already dripping, if it's covered by the renewed warranty for faulty fittings and leaks around the base again next year?",
      ),
    ).toBe('complaint');
  });

  it('keeps a relative clause on a determiner-led covered item inside the cover wording, so the reported fault hands off', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim for the tap, which is already dripping, if the warranty covers faulty seals and the leaks that start after installation?',
      ),
    ).toBe('complaint');
  });

  it('keeps a bare fault verb with "again next winter" after a passive cover list as a future fault', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim if the tap is covered for parts and leaks again next winter?',
      ),
    ).toBe('post_job');
  });

  it('starts neither a question nor a handoff when the request puts the fault in the future ("leaks heavily again next winter")', async () => {
    const route = await routeOf(
      'Could you open a workmanship claim if the tap is covered for parts and leaks heavily again next winter?',
    );
    expect(route).toMatchObject({ intent: 'post_job', caseId: 'case:finished' });
    expect(route).not.toHaveProperty('claimClarify');
  });

  it.each(['next summer', 'next spring', 'next year', 'next month'])(
    'starts neither a question nor a handoff when the request puts the fault in the future ("leaks heavily again %s")',
    async (when) => {
      const route = await routeOf(
        `Could you open a workmanship claim if the tap is covered for parts and leaks heavily again ${when}?`,
      );
      expect(route).toMatchObject({ intent: 'post_job', caseId: 'case:finished' });
      expect(route).not.toHaveProperty('claimClarify');
    },
  );

  it('keeps an enquiry an enquiry across its whole list, while a fault she reports in the same message still goes to the handyman', async () => {
    const no = await routeOf('No, I was just asking about leaks and peeling', { awaitsClaimAnswer: true });
    expect(no).toMatchObject({ intent: 'post_job', caseId: 'case:finished' });
    const listed = await routeOf('No, I was only wondering about leaks, peeling and cracks', {
      awaitsClaimAnswer: true,
    });
    expect(listed).toMatchObject({ intent: 'post_job', caseId: 'case:finished' });
    const reported = await routeOf('I was just asking about leaks and the seal is peeling now', {
      awaitsClaimAnswer: true,
    });
    expect(reported).toMatchObject({ intent: 'complaint', caseId: 'case:finished' });
  });

  it('keeps a message that names another finished job on that job, while a short yes stays with the job asked about', async () => {
    const tap = open('case:tap', 'fit kitchen tap', 'done', 2);
    const waiting = { ...finished, awaitsClaimAnswer: true as const };
    const route = (text: string, names: string | null) =>
      routeCase(
        input(text, { finishedCases: [waiting, tap] }),
        new FakeModelClient({ router: () => reading({ intent: 'post_job', case_id: names }) }),
      );
    expect(await route('The tap you fitted last month is leaking again', 'case:tap')).toMatchObject({
      intent: 'complaint',
      caseId: 'case:tap',
    });
    expect(await route('Yes, it has.', null)).toMatchObject({ intent: 'complaint', caseId: 'case:finished' });
  });

  it('leaves new and open work alone while a question waits, and still asks once on a different named finished job', async () => {
    const waiting = { ...finished, awaitsClaimAnswer: true as const };
    const tap = open('case:tap', 'fit kitchen tap', 'done', 2);
    const kitchen = open('case:kitchen', 'quote kitchen tap', 'enquiry', 1);
    const text = 'The kitchen tap is leaking. Can you quote for replacing it?';
    const route = (read: Record<string, unknown>, over: Partial<CaseRouterInput> = {}, said = text) =>
      routeCase(
        input(said, { finishedCases: [waiting, tap], ...over }),
        new FakeModelClient({ router: () => reading(read) }),
      );
    // Named open job: it stays on that job, never the bath handyman.
    expect(
      await route({ intent: 'quote_followup', case_id: 'case:kitchen' }, { openCases: [kitchen] }),
    ).toMatchObject({
      caseId: 'case:kitchen',
    });
    // A new enquiry naming no job is not an answer either.
    const fresh = await route({ intent: 'new_enquiry', case_id: null });
    expect(fresh.intent).toBe('new_enquiry');
    expect(fresh.caseId).not.toBe('case:finished');
    // The same message read as a short yes stays with the job asked about.
    expect(await route({ intent: 'post_job', case_id: null }, {}, 'Yes, the tap is leaking')).toMatchObject({
      intent: 'complaint',
      caseId: 'case:finished',
    });
    // Unclear wording on another finished job is asked about once there while the bath question waits.
    expect(
      await route(
        { intent: 'post_job', case_id: 'case:tap' },
        {},
        'Could you open a workmanship claim if the tap is covered for parts and leaks heavily again this year?',
      ),
    ).toMatchObject({ caseId: 'case:tap', claimClarify: true });
    // A plain report on the other job, while the bath's question waits, is its own claim there, not an answer to the bath's.
    expect(
      await route({ intent: 'post_job', case_id: 'case:tap' }, {}, 'The tap you fitted is leaking'),
    ).toMatchObject({ intent: 'complaint', caseId: 'case:tap' });
  });

  it('keeps a whole enquiry list, in either path, with a determiner or commas, and still hands off an independent report', async () => {
    const waiting = { awaitsClaimAnswer: true as const };
    for (const text of [
      'No, I was just asking about leaks and the peeling',
      'No, I was just asking about leaks, peeling and cracks',
    ])
      expect(await routeOf(text, waiting), text).toMatchObject({ intent: 'post_job' });
    for (const text of [
      'I was just asking about leaks and the peeling',
      'I was just asking about leaks, peeling and cracks',
    ])
      expect(await intentOf(text), text).toBe('post_job');
    expect(await intentOf('I was just asking about leaks, and the seal is peeling now')).toBe('complaint');
    expect(
      await routeOf('No, I was just asking about leaks and the seal is peeling now', waiting),
    ).toMatchObject({
      intent: 'complaint',
    });
  });

  it('tells a list item that is only a noun phrase from a report that has a clause of its own', async () => {
    const waiting = { awaitsClaimAnswer: true as const };
    // A participle that describes a noun is no report.
    expect(await routeOf('No, I was just asking about leaks and cracked tiles', waiting)).toMatchObject({
      intent: 'post_job',
    });
    expect(await intentOf('I was just asking about leaks and cracked tiles')).toBe('post_job');
    // A clause with its own subject and verb is one, whatever the verb and subject.
    const report = 'I was just asking about leaks, and water drips from the seal every time I wash';
    expect(await routeOf(report, waiting)).toMatchObject({ intent: 'complaint' });
    expect(await intentOf(report)).toBe('complaint');
  });

  it('dates a fault by its predicate whichever side a describing fault word sits, and keeps a report before a comma and a confirmation before a question', async () => {
    const future = await routeOf(
      'Could you open a workmanship claim if the tap is covered for parts and leaks heavily again next summer around the cracked base?',
    );
    expect(future).toMatchObject({ intent: 'post_job' });
    expect(future).not.toHaveProperty('claimClarify');
    const comma = await routeOf(
      'The tap is already leaking, could you open a workmanship claim if the tap is covered for parts and leaks heavily again this year?',
    );
    expect(comma).toMatchObject({ intent: 'complaint', caseId: 'case:finished' });
    expect(comma).not.toHaveProperty('claimClarify');
    expect(await routeOf('Yes, it has; is it covered?', { awaitsClaimAnswer: true })).toMatchObject({
      intent: 'complaint',
      caseId: 'case:finished',
    });
    expect(await routeOf('Are leaks covered?', { awaitsClaimAnswer: true })).toMatchObject({
      intent: 'post_job',
    });
  });

  it('binds timing to the fault it dates, and keeps a report across a semicolon', async () => {
    expect(await intentOf('The cracked seal you are coming to inspect next month is already peeling')).toBe(
      'complaint',
    );
    expect(await intentOf('The cracked seal might peel next month')).toBe('post_job');
    const both = await routeOf(
      'The tap is already leaking; could you open a workmanship claim if the tap is covered for parts and leaks heavily again this year?',
    );
    expect(both).toMatchObject({ intent: 'complaint', caseId: 'case:finished' });
    expect(both).not.toHaveProperty('claimClarify');
  });

  it('keeps an enquiry an enquiry across its list with or without a waiting question, and an item with a predicate of its own reports', async () => {
    const waiting = { awaitsClaimAnswer: true as const };
    for (const text of [
      'No, I was just asking about leaks and peeling around the edges',
      'No, I was just asking about leaks and peeling',
    ])
      expect(await routeOf(text, waiting), text).toMatchObject({ intent: 'post_job' });
    expect(await intentOf('I was just asking about leaks and peeling')).toBe('post_job');
    expect(await intentOf('I was just asking about leaks and peeling around the edges')).toBe('post_job');
    expect(await intentOf('I was just asking about leaks and the seal is peeling now')).toBe('complaint');
  });

  it('dates a fault by the timing that follows it, so a present fault beside a future visit is reported', async () => {
    expect(await intentOf('The bath seal you are coming to inspect next month is already peeling')).toBe(
      'complaint',
    );
    expect(await intentOf('The bath seal is already peeling and might spread by next month')).toBe(
      'complaint',
    );
    const future = await routeOf(
      'Could you open a workmanship claim if the tap is covered for parts and leaks heavily again next month?',
    );
    expect(future).toMatchObject({ intent: 'post_job' });
    expect(future).not.toHaveProperty('claimClarify');
  });

  it('hands a fault she reports outright on at once, beside a request that alone would be asked about', async () => {
    const both = await routeOf(
      'The tap is already leaking. Could you open a workmanship claim if the tap is covered for parts and leaks heavily again this year?',
    );
    expect(both).toMatchObject({ intent: 'complaint', caseId: 'case:finished' });
    expect(both).not.toHaveProperty('claimClarify');
    expect(await routeOf(UNCLEAR)).toMatchObject({ intent: 'post_job', claimClarify: true });
  });

  it('asks once, on the finished job, when the fault word has no wording that dates it ("leaks heavily again")', async () => {
    expect(
      await routeOf(
        'Could you open a workmanship claim if the tap is covered for parts and leaks heavily again?',
      ),
    ).toMatchObject({ intent: 'post_job', claimClarify: true });
  });

  it('asks once, on the finished job, when a request to open a claim joins cover to another fault wording ("leaks heavily again this year")', async () => {
    expect(
      await routeOf(
        'Could you open a claim if the shower is covered for the seal and leaks heavily again this year?',
      ),
    ).toMatchObject({
      intent: 'post_job',
      claimClarify: true,
    });
  });

  it('hands a reported fault to the handyman at once, with no question', async () => {
    expect(await intentOf('The tap leaks heavily.')).toBe('complaint');
  });

  it('keeps a fault verb with an adverb before "again next winter" after a passive cover list as a future fault', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim if the tap is covered for parts and leaks a little again next winter?',
      ),
    ).toBe('post_job');
  });

  it('keeps a fault verb with an adverb before it and "again next winter" after a passive cover list as a future fault', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim if the tap is covered for parts and suddenly leaks again next winter?',
      ),
    ).toBe('post_job');
  });

  it('keeps a fault verb with a degree adverb before "again next winter" after a passive cover list as a future fault', async () => {
    expect(
      await intentOf(
        'Could you open a workmanship claim if the tap is covered for parts and leaks quite badly again next winter?',
      ),
    ).toBe('post_job');
  });

  it('reads an adjective before a covered noun and "again this year" in a passive cover list as cover timing, so the reported fault hands off', async () => {
    expect(
      await intentOf(
        "Could you open a workmanship claim for the tap, which is already dripping, if it's covered by the renewed warranty for faulty fittings and costly leaks again this year?",
      ),
    ).toBe('complaint');
  });

  it('reads a covered noun compound before "again this year" in a passive cover list as cover timing, so the reported fault hands off', async () => {
    expect(
      await intentOf(
        "Could you open a workmanship claim for the tap, which is already dripping, if it's covered by the renewed warranty for faulty fittings and leak damage again this year?",
      ),
    ).toBe('complaint');
  });

  it('reads a modified covered noun before "again this year" in a passive cover list as cover timing, so the reported fault hands off', async () => {
    expect(
      await intentOf(
        "Could you open a workmanship claim for the tap, which is already dripping, if it's covered by the renewed warranty for faulty fittings and small leaks again this year?",
      ),
    ).toBe('complaint');
  });

  it('keeps a relative clause with "when I" on a passively covered item inside the cover, so the reported fault hands off', async () => {
    expect(
      await intentOf(
        "Could you open a workmanship claim for the tap, which is already dripping, if it's covered for faulty fittings and leaks that happen when I turn it on?",
      ),
    ).toBe('complaint');
  });

  it('reads a short thanks as the answer to the check we sent on the one finished job awaiting it, whatever the reading', async () => {
    const waiting = { ...finished, awaitsCheckAnswer: true as const };
    const unnamed = new FakeModelClient({
      router: () => reading({ intent: 'unclear', case_id: null, confidence: 0.3 }),
    });
    const route = await routeCase(input('Great, thanks', { finishedCases: [waiting] }), unnamed);
    expect({ id: route.caseId, intent: route.intent, toHuman: route.toHuman }).toEqual({
      id: 'case:finished',
      intent: 'post_job',
      toHuman: false,
    });
    // Intake marks a check awaiting only while it is the last thing said in the conversation, so an
    // unrelated open case beside it does not take the thanks.
    const beside = await routeCase(
      input('Great, thanks', {
        finishedCases: [waiting],
        openCases: [open('case:current', 'shelf', 'booked', 1)],
      }),
      unnamed,
    );
    expect(beside.caseId).toBe('case:finished');
    // No check awaiting, or more than a thanks: read as before.
    const plain = await routeCase(input('Great, thanks', { finishedCases: [finished] }), unnamed);
    expect(plain.caseId).not.toBe('case:finished');
    const notAwaiting = await routeCase(
      input('Great, thanks', {
        finishedCases: [finished],
        openCases: [open('case:current', 'shelf', 'booked', 1)],
      }),
      unnamed,
    );
    expect(notAwaiting.caseId).toBe('case:current');
    const more = await routeCase(
      input('Great, thanks. Can you also fit a shelf?', { finishedCases: [waiting] }),
      unnamed,
    );
    expect(more.caseId).not.toBe('case:finished');
  });

  it('takes a guarantee claim on the finished job as a complaint whichever way it was read, and a thank-you as it was', async () => {
    const client = new FakeModelClient({
      router: () => reading({ intent: 'post_job', case_id: 'case:finished' }),
    });
    const claim = await routeCase(
      input('The sealant you did is peeling, is that covered by your guarantee?', {
        finishedCases: [finished],
      }),
      client,
    );
    expect({ intent: claim.intent, id: claim.caseId }).toEqual({ intent: 'complaint', id: 'case:finished' });
    const thanks = await routeCase(
      input('Everything is fine, thanks', { finishedCases: [finished] }),
      client,
    );
    expect({ intent: thanks.intent, id: thanks.caseId }).toEqual({ intent: 'post_job', id: 'case:finished' });
  });

  it('lists the finished job to the reading apart from the open cases', async () => {
    let shown = '';
    const client = new FakeModelClient({
      router: (call: { user: string }) => {
        shown = call.user;
        return reading({ intent: 'new_enquiry' });
      },
    });
    await routeCase(input('Can you fit a shelf?', { finishedCases: [finished] }), client);
    expect(shown).toContain(
      'Open cases:\n- none\nFinished jobs, still under our guarantee:\n- case:finished',
    );
  });

  it('opens a new enquiry as it would with no finished job, whatever the reading names', async () => {
    const client = new FakeModelClient({
      router: () => reading({ intent: 'new_enquiry', case_id: 'case:finished', confidence: 0.4 }),
    });
    const withFinished = await routeCase(
      input('Can you fit a shelf?', { finishedCases: [finished] }),
      client,
    );
    const without = await routeCase(input('Can you fit a shelf?'), client);
    expect({ id: withFinished.caseId, attachment: withFinished.attachment }).toEqual({
      id: without.caseId,
      attachment: without.attachment,
    });
    expect(withFinished.caseId).toBeNull();
  });
});
