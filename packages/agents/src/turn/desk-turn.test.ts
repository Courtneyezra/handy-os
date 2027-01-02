/**
 * The lead agent on the desk: past the deterministic stops a customer's turn is the turn loop's;
 * its brief goes on the conversation, its one reply through the desk's one exit, its escalations on
 * Ben's list, its decisions to the decision log; a failed turn is held and sends nothing; a muted
 * agent calls no model (WORK-PACKAGES.md WP3; PRD.md requirements 9 to 11).
 */
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_FIXED_LINES,
  CALL_IN_CHAT_LINE,
  EMERGENCY_UNBRIDGED_LINE,
  complaintWithHandymanLine,
  JOB_LIST_SUBJECT,
  holdItem,
  releaseItem,
  SAFETY_LINES,
  appendTurn,
  ledgerEntry,
  EMERGENCY_ADVICE,
  recordFact,
  recordOffer,
  recordRungNow,
  ringUsLineText,
  customerVisibleFacts,
  DRAFT_START_HOLD,
  TREE_WORK_LANDLORD_DAYS_LINE,
  TREE_WORK_WHICH_HOME_LINE,
  TREE_WORK_LANDLORD_LINE,
  TREE_WORK_LINE,
  TREE_NOTICE,
  treeWorkMatch,
  type CaseFile,
  type TurnMedia,
} from '@handy-os/desk';
import { DRAMA_PHONE, openConversation } from '@handy-os/desk/testing';
import { StubDoor, callRepliesRead, routerReading, scopingReading, type StubDoorOptions } from '../testing';
import { safetyEmergencyIn } from '../router/case/belts';
import { CALL_REPLY_SYSTEM } from '../call-reply';
import { LEAD_FLAG_FACT } from '../desk';
import { stateConfigMap } from './config';
import { gateBriefOf, leadCaseOf, leadThreadOf, recordLeadBrief } from './desk-case';
import type { LeadBrief, LeadCase, LeadPorts } from '../tools/lead/types';
import {
  DraftModelError,
  quietToClose,
  withoutQuotePromise,
  withQuoteWait,
  type LeadDeskDeps,
  type LeadGateRecord,
} from './desk-turn';
import { READY_LINE, type LeadDecision } from './loop';
import type { DraftInput } from '../quoting/intake';
import { gate } from '@handy-os/domain';
import { DecisionArgumentValue, GATE_TAXONOMY, QUOTE_WAIT_REVIEW_LINE } from '@handy-os/contracts';

/** The models the agent itself called: the desk's opt-out and channel-preference reading is the router's. */
const agentCalls = (door: StubDoor) => door.models.calls.filter((c) => c.role !== 'router');

type Step =
  | { tools: { name: string; input: Record<string, unknown> }[] }
  | { final: unknown }
  | { error: string; status?: number };

const final = (outcome = 'replied') => ({
  final: { rationale: 'Scoped the tap job.', outcome, declined: false },
});

/** A time for the call as the model reads one: the customer's own words for when. */
const atTime = (time: string) => ({ answer: 'at_time' as const, time });
const later = (time = '') => ({ answer: 'later' as const, time });

/** `replies` is how the model reads a reply about a call (`readCallReply`), by the customer's words. */
function leadDoor(
  steps: Step[],
  over: Partial<LeadDeskDeps> = {},
  held = () => false,
  overDoor: Partial<StubDoorOptions> = {},
  replies: Parameters<typeof callRepliesRead>[0] = {},
) {
  const decisions: LeadDecision[][] = [];
  const configs = stateConfigMap();
  const door = new StubDoor({
    ...overDoor,
    callOffer: overDoor.callOffer ?? {
      enabled: async () => null,
      times: { nowCanRing: async () => true },
      acts: {
        ringNow: async () => ({ ok: true, bridgeId: 'bridge-test' }),
      },
    },
    now: overDoor.now ?? (() => new Date('2026-10-20T10:00:00Z')),
    // The desk reads every inbound turn for opt-outs and channel preferences before the lead agent.
    models: {
      ...overDoor.models,
      router: callRepliesRead(replies, overDoor.models?.router ?? (() => routerReading())),
      lead: ({ n }) => steps[n - 1] ?? final('silent'),
    },
    threadHold:
      overDoor.threadHold ??
      (async () => ({
        held: held(),
        by: held() ? 'party:00000000-0000-4000-8000-000000000001' : null,
      })),
    lead: {
      config: (state) => configs.get(state) ?? null,
      ports: () => ({
        knowledge: () => [],
        gate: (brief, c) => {
          const result = gate(GATE_TAXONOMY, { ...brief, questionsAsked: c.questionsAsked });
          return { pass: result.verdict === 'pass', missing: result.missing.map((f) => f.key) };
        },
      }),
      recordDecisions: async (_file, _turn, d) => {
        decisions.push(d);
      },
      ...over,
    },
  });
  return { door, decisions };
}

describe('the lead agent on the desk', () => {
  // HAO-651: the name the customer typed is kept on their party as typed, before any greeting reads it.
  it('keeps a name the customer gave through the party writer, spelled as typed', async () => {
    const named: { partyId: string; name: string }[] = [];
    const { door } = leadDoor(
      [
        {
          tools: [
            {
              name: 'update_brief',
              input: {
                category: null,
                fields: [],
                customer_name: { value: 'Karen Doyle', confidence: 0.95, evidence_message: 1 },
              },
            },
            {
              name: 'send_message',
              input: { text: 'Thanks Karen. What does the door catch on?', template: null },
            },
          ],
        },
        final(),
      ],
      { nameCustomer: async (_file, partyId, name) => void named.push({ partyId, name }) },
    );
    const { file } = await door.message({ from: DRAMA_PHONE, text: "It's Karen Doyle, my door catches" });
    expect(named).toEqual([{ partyId: file.parties[0]!.personId, name: 'Karen Doyle' }]);
    expect(file.parties[0]!.name).toBe('Karen Doyle');
  });

  // HAO-723: a customer who says they came for the offer, in their own words, gets the job tagged.
  it('tags the job when the customer names the offer, citing their message, and not when they do not', async () => {
    const tagged: { jobId: string }[] = [];
    const mention = (n: number) => ({
      name: 'update_brief',
      input: { category: null, fields: [], offer_mention_message: n },
    });
    const send = { name: 'send_message', input: { text: 'Thanks. What needs doing?', template: null } };
    const { door } = leadDoor(
      [
        { tools: [send] },
        final(),
        { tools: [mention(3), send] },
        final(),
        { tools: [mention(0), send] },
        final(),
      ],
      {
        tagOffer: async (_file, jobId) => void tagged.push({ jobId }),
        enrich: (_file, leadCase) => ({
          ...leadCase,
          offer: { name: 'Christmas offer', contact: false },
        }),
      },
    );
    const opened = await door.message({ from: DRAMA_PHONE, text: 'Hi, can you help with some shelves?' });
    opened.file.contactJobId = 'job-1';
    await door.message({
      from: DRAMA_PHONE,
      text: 'I saw the Christmas offer, so three shelves',
    });
    expect(tagged).toEqual([{ jobId: 'job-1' }]);
    await door.message({ from: DRAMA_PHONE, text: 'Also a curtain rail' });
    expect(tagged).toHaveLength(1);
  });

  // The founder, 26 Nov 2026: haggling is the lead's to answer from her own quote page (read_quote's
  // pageSentences), never a fixed line naming Flex and Relax dates an instant page does not show.
  it.each(['Any discount?', "It's more than I was hoping. Can you do it for £350?"])(
    'answers a discount on the lead lane in the lead agent’s words, holding nothing: %s',
    async (text) => {
      const reply = "We can't change the price, sorry.";
      const send = { name: 'send_message', input: { text: reply, template: null } };
      const { door } = leadDoor([{ tools: [send] }, final()], {}, () => false, {
        models: {
          router: () =>
            routerReading({
              intent: 'paying',
              turnKind: 'question',
              exception: 'money',
              asks: [{ intent: 'paying', words: text, priceNegotiation: true }],
            }),
        },
      });
      const { file } = openConversation({
        text: 'Please fix my tap',
        personId: door.personOf(DRAMA_PHONE),
        at: '2026-10-20T09:30:00Z',
      });
      file.stage = 'quoted';
      file.job.quoteRef = 'quote-discount';
      door.store.put(file);
      const told = await door.message({ from: DRAMA_PHONE, text });
      expect(told.received.join(' ')).toContain(reply);
      expect(told.received.join(' ')).not.toMatch(/Flex|Relax/);
      expect(told.file.held).toEqual([]);
      expect(agentCalls(door).length).toBeGreaterThan(0);
    },
  );

  it('with no number of its own, offers an emergency the call at once on the lead lane, at any hour, and rings Ben on their yes (ruling 256; the captain: offer then ring)', async () => {
    const rings: string[] = [];
    const { door } = leadDoor(
      [],
      {},
      () => false,
      {
        now: () => new Date('2026-10-20T21:30:00Z'),
        callOffer: {
          enabled: async () => null,
          times: { nowCanRing: async () => false },
          acts: {
            ringNow: async (_file, key) => {
              rings.push(key);
              return { ok: true, bridgeId: 'leak-bridge' };
            },
          },
        },
      },
      { "Yes please ring me. Found the stopcock, it's off": 'now' },
    );
    const first = await door.message({
      from: DRAMA_PHONE,
      text: 'Water is pouring out of a pipe under the sink and I cannot stop it',
    });
    expect(rings).toEqual([]);
    expect(first.file.callOffer).toMatchObject({ state: 'offered', nowOffered: true, emergency: true });
    expect(first.received.at(-1)).toBe('We can ring you right now to talk you through it. Shall we?');
    expect(first.received.join(' ')).toMatch(/stopcock/);
    expect(agentCalls(door)).toEqual([]);
    // No note can be written here, so it is held for Ben: he is told whatever.
    expect(first.file.held.map((item) => item.reason)).toEqual([
      'emergency (water): a call with Ben offered now',
    ]);
    // Out of call hours, a yes to the emergency's offer still rings Ben, news beside it or not.
    const yes = await door.message({
      from: DRAMA_PHONE,
      text: "Yes please ring me. Found the stopcock, it's off",
    });
    expect(rings).toHaveLength(1);
    expect(yes.file.callOffer).toMatchObject({ state: 'taken', takenAs: 'now', bridgeId: 'leak-bridge' });
    expect(yes.received.at(-1)).toBe("We're getting you connected to someone, give us a couple of minutes.");
    expect(agentCalls(door)).toEqual([]);
    // A new emergency after the call is offered the call again.
    const again = await door.message({
      from: DRAMA_PHONE,
      text: 'Water is pouring out of another pipe and I cannot stop it',
    });
    expect(again.file.callOffer).toMatchObject({ state: 'offered', emergency: true });
    expect(rings).toHaveLength(1);
  });

  // The captain's accepted rules (26 Oct 2026): a customer who asks for a call is always rung; job
  // information alone is never a callback request; only a stated time or a real deferral in the
  // consenting sentence holds the ring back. The model's reading of each is scripted. A call held back
  // books no time and raises nothing: the chat carries on (the captain unticked callbacks, 5 Dec 2026).
  it.each([
    ['Yes please', null, 'ring'],
    ['Any discount? Can you ring me?', 'now', 'ring'],
    ['Any discount? Yes please', 'now', 'ring'],
    ['Yes please. The leak started this afternoon.', 'now', 'ring'],
    ['Give me a buzz. Found the stopcock', 'now', 'ring'],
    ['Yes please. Tomorrow would be better', atTime('Tomorrow'), 'chat'],
    ['Yes please. At 3pm if possible.', atTime('At 3pm'), 'chat'],
    ["Yes please. In five minutes since I'm at work.", later('In five minutes'), 'chat'],
    ['Yes ring me after I finish dinner', later('after I finish dinner'), 'chat'],
    ["Yes please, it's not a good time", later(), 'chat'],
    ['The leak is around the base', 'not_an_answer', 'scope'],
  ] as const)(
    'acts on the reading of a reply on the lead ordinary-call path: %s',
    async (text, reading, outcome) => {
      const ringNow = vi.fn(async () => ({ ok: true as const, bridgeId: 'ordinary-bridge' }));
      const { door } = leadDoor(
        [],
        {},
        () => false,
        {
          callOffer: {
            enabled: async () => null,
            times: { nowCanRing: async () => true },
            acts: { ringNow },
          },
        },
        reading ? { [text]: reading } : {},
      );
      const first = await door.message({ from: DRAMA_PHONE, text: 'My tap drips' });
      recordOffer(first.file, {
        at: new Date('2026-10-20T10:00:00Z'),
        turnId: null,
        nowOffered: true,
      });
      door.store.put(first.file);
      const answer = await door.message({ from: DRAMA_PHONE, text });
      const said = answer.received.join(' ');
      expect(ringNow).toHaveBeenCalledTimes(outcome === 'ring' ? 1 : 0);
      expect(answer.file.held.some((item) => item.exception === 'callback')).toBe(false);
      expect(said.includes(CALL_IN_CHAT_LINE)).toBe(outcome === 'chat');
      if (outcome === 'scope')
        expect(answer.file.callOffer?.history.at(-1)?.detail).toBe(
          'left: the customer replied without taking the call',
        );
      if (text.startsWith('Any discount')) expect(said).not.toContain('Flex and Relax');
    },
  );

  it.each([
    'The leak started this afternoon.',
    'It began an hour ago.',
    'It was dripping this afternoon.',
    'Since this morning.',
    'This afternoon the leak started.',
    'After work the door broke.',
    'The leak started five minutes ago.',
    'Found the stopcock, it is off.',
  ])('rings on a yes beside job news: %s', async (news) => {
    const ringNow = vi.fn(async () => ({ ok: true as const, bridgeId: 'bridge' }));
    const { door } = leadDoor(
      [],
      {},
      () => false,
      {
        callOffer: {
          enabled: async () => null,
          times: { nowCanRing: async () => true },
          acts: { ringNow },
        },
      },
      { [`Yes please. ${news}`]: 'now' },
    );
    await door.message({ from: DRAMA_PHONE, text: 'Water is pouring out of a pipe and I cannot stop it' });
    await door.message({ from: DRAMA_PHONE, text: `Yes please. ${news}` });
    expect(ringNow).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['I can smell gas in the kitchen', 'gas'],
    ['The carbon monoxide alarm is going off', 'carbon_monoxide'],
    ['The ceiling is caving in', 'structural'],
  ] as const)('offers then rings for the recognized safety emergency: %s', async (text, kind) => {
    const ringNow = vi.fn(async () => ({ ok: true as const, bridgeId: 'safety-bridge' }));
    const { door } = leadDoor([], {}, () => false, {
      callOffer: {
        enabled: async () => null,
        times: { nowCanRing: async () => false },
        acts: { ringNow },
      },
    });
    const offered = await door.message({ from: DRAMA_PHONE, text });
    expect(offered.received.join(' ')).toContain(SAFETY_LINES[kind]);
    expect(offered.file.callOffer).toMatchObject({ state: 'offered', emergency: true });
    expect(ringNow).not.toHaveBeenCalled();
    const accepted = await door.message({ from: DRAMA_PHONE, text: 'Yes please' });
    expect(ringNow).toHaveBeenCalledTimes(1);
    expect(accepted.file.callOffer).toMatchObject({ state: 'taken', bridgeId: 'safety-bridge' });
  });

  it('rings an accepted emergency call alongside a photo and job news', async () => {
    const ringNow = vi.fn(async () => ({ ok: true as const, bridgeId: 'photo-bridge' }));
    const { door } = leadDoor(
      [],
      {},
      () => false,
      {
        callOffer: {
          enabled: async () => null,
          times: { nowCanRing: async () => true },
          acts: { ringNow },
        },
      },
      { 'Yes please ring me. Here is the leak.': 'now' },
    );
    await door.message({ from: DRAMA_PHONE, text: 'Water is pouring out of a pipe and I cannot stop it' });
    const accepted = await door.message({
      from: DRAMA_PHONE,
      text: 'Yes please ring me. Here is the leak.',
      media: [
        { id: 'leak-photo', kind: 'image', mime: 'image/jpeg', path: null, url: null, description: null },
      ],
    });
    expect(ringNow).toHaveBeenCalledTimes(1);
    expect(accepted.file.callOffer).toMatchObject({ state: 'taken', bridgeId: 'photo-bridge' });
  });

  it.each([
    "In five minutes since I'm at work.",
    "At 3pm since I'm at work.",
    'Tomorrow morning would be good.',
    'Tomorrow would be better because I was at work today.',
    'Later please, I was busy.',
    'Tonight would be ideal because it started this morning.',
    'This evening please, it began earlier.',
    'After work please because I was busy.',
    'When I get home, since I was away.',
    'In five minutes please because it started earlier.',
    'At 3pm please because it began earlier.',
    'Friday please because I was busy.',
    'Another time, because I was busy.',
    'Not now because I was busy.',

    'In an hour, when I get home.',
    'In five minutes.',
    'In five minutes if possible.',
    'In five minutes would be ideal.',
    'At 3pm if possible.',
    'In an hour with whatever qualifier I add.',
    'In five minutes if you can.',
    'In five minutes if that works for you.',
    'In five minutes or so.',
    'In twenty-five minutes.',
    'Later.',
    'When I get home.',
    'After work.',
    'Tonight.',
    'This afternoon.',
  ])('does not ring an emergency immediately when the answer states another time: %s', async (deferral) => {
    const ringNow = vi.fn(async () => ({ ok: true as const, bridgeId: 'bridge' }));
    const { door } = leadDoor(
      [],
      {},
      () => false,
      {
        callOffer: {
          enabled: async () => null,
          times: { nowCanRing: async () => true },
          acts: { ringNow },
        },
      },
      { [`Yes please. ${deferral}`]: later(deferral) },
    );
    await door.message({ from: DRAMA_PHONE, text: 'Water is pouring out of a pipe and I cannot stop it' });
    await door.message({ from: DRAMA_PHONE, text: `Yes please. ${deferral}` });
    expect(ringNow).not.toHaveBeenCalled();
  });

  it.each(['No thanks', "Yes please. Don't call me, I'd rather text."])(
    'does not ring an emergency after an explicit decline: %s',
    async (text) => {
      const ringNow = vi.fn(async () => ({ ok: true as const, bridgeId: 'bridge' }));
      const { door } = leadDoor(
        [],
        {},
        () => false,
        {
          callOffer: {
            enabled: async () => null,
            times: { nowCanRing: async () => true },
            acts: { ringNow },
          },
        },
        { [text]: 'declined' },
      );
      await door.message({ from: DRAMA_PHONE, text: 'Water is pouring out of a pipe and I cannot stop it' });
      await door.message({ from: DRAMA_PHONE, text });
      expect(ringNow).not.toHaveBeenCalled();
    },
  );

  it('rings for a new emergency ten minutes after an ordinary call has finished', async () => {
    let at = new Date('2026-10-20T10:00:00Z');
    let busy = true;
    const ringNow = vi.fn(async () =>
      busy
        ? { ok: false as const, detail: 'Ben is busy' }
        : { ok: true as const, bridgeId: 'emergency-bridge' },
    );
    const { door } = leadDoor([], {}, () => false, {
      now: () => at,
      callOffer: {
        enabled: async () => null,
        times: { nowCanRing: async () => !busy },
        acts: { ringNow },
      },
    });
    await door.message({ from: DRAMA_PHONE, text: 'My tap drips' });
    const file = door.conversationOf(DRAMA_PHONE)!;
    recordOffer(file, { at, turnId: null, nowOffered: true });
    recordRungNow(file.callOffer!, at, 'ordinary-bridge', 'ordinary-turn');
    door.store.put(file);
    busy = false;
    at = new Date(at.getTime() + 10 * 60_000);
    const offered = await door.message({
      from: DRAMA_PHONE,
      text: 'Water is pouring out of a pipe and I cannot stop it',
    });
    expect(offered.file.callOffer).toMatchObject({ state: 'offered', emergency: true });
    const result = await door.message({ from: DRAMA_PHONE, text: 'Yes' });
    expect(ringNow).toHaveBeenCalledTimes(1);
    expect(result.file.callOffer).toMatchObject({ bridgeId: 'emergency-bridge', state: 'taken' });
    expect(result.received.at(-1)).toBe(
      "We're getting you connected to someone, give us a couple of minutes.",
    );
  });

  // The final golden run (24 Oct 2026, 03-door-planing-thanks): the call offered, a reply that did
  // not take it, a question about the door, and "Yes its inside..." rang Ben.
  it('lets a routine offer lapse when the reply does not take it, so a later yes to another question rings nobody', async () => {
    const send = (text: string) => ({ name: 'send_message', input: { text, template: null } });
    const rings: string[] = [];
    const { door } = leadDoor(
      [
        { tools: [send('Is it an internal door?')] },
        final(),
        {
          tools: [
            { name: 'offer_call', input: { when: 'now' } },
            send('Lovely, thanks.\n\nFancy a quick call?'),
          ],
        },
        final(),
        { tools: [send('Is it a door between two rooms inside the house?')] },
        final(),
        { tools: [send("Lovely, that's the door sorted. What's your postcode?")] },
        final(),
      ],
      {},
      () => false,
      {
        callOffer: {
          enabled: async () => null,
          times: { nowCanRing: async () => true },
          acts: {
            ringNow: async (_file, key) => {
              rings.push(key);
              return { ok: true, bridgeId: 'bridge' };
            },
          },
        },
      },
    );
    await door.message({ from: DRAMA_PHONE, text: 'I need a door planing after new carpets' });
    const offered = await door.message({
      from: DRAMA_PHONE,
      text: "Just the one door please, it's hard to explain in writing",
    });
    expect(offered.file.callOffer).toMatchObject({ state: 'offered' });
    const left = await door.message({ from: DRAMA_PHONE, text: 'Its just a normal door' });
    expect(left.file.callOffer).toMatchObject({ state: 'declined' });
    // Carrying on without answering is not a refusal: Ben's ring list still rings them.
    expect(left.file.callOffer?.refused).toBeUndefined();
    const later = await door.message({
      from: DRAMA_PHONE,
      text: 'Yes its inside between the hall and the lounge',
    });
    expect(rings).toEqual([]);
    expect(later.received.join(' ')).not.toMatch(/give you a ring/);
  });

  it('offers the call once the job is described, never again unprompted, and rings a customer who declined when they ask (rulings 250, 270)', async () => {
    const send = (text: string) => ({ name: 'send_message', input: { text, template: null } });
    const offer = { name: 'offer_call', input: { when: 'now' } };
    const { door } = leadDoor(
      [
        { tools: [send('Is it a mixer tap?')] },
        final(),
        { tools: [offer, send('Lovely, thanks.\n\nFancy a quick call?')] },
        final(),
        { tools: [send('No worries. If you can send a photo of the tap, that would help us price it.')] },
        final(),
        // Asked unprompted again after the decline: refused.
        { tools: [offer, send('Got it, thanks.\n\nFancy a quick call?')] },
        { tools: [send('Got it, thanks.')] },
        final(),
      ],
      {},
      () => false,
      {},
      { "No thanks, I'll send photos": 'declined', 'Actually, can you give me a ring?': 'now' },
    );
    await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap drips all the time. NG9 2AB' });
    const offered = await door.message({
      from: DRAMA_PHONE,
      text: "Yes, a mixer, it's hard to explain in writing",
    });
    expect(offered.received).toEqual(['Lovely, thanks.', 'Fancy a quick call?']);
    const declined = await door.message({ from: DRAMA_PHONE, text: "No thanks, I'll send photos" });
    expect(declined.file.callOffer).toMatchObject({ state: 'declined', refused: true });
    const quiet = await door.message({ from: DRAMA_PHONE, text: 'It is the hot side that drips' });
    expect(quiet.received).toEqual(['Got it, thanks.']);
    const asked = await door.message({ from: DRAMA_PHONE, text: 'Actually, can you give me a ring?' });
    expect(asked.received).toEqual(['Lovely, just grabbing someone for you, give us a couple of minutes.']);
    expect(asked.file.callOffer).toMatchObject({ state: 'taken', takenAs: 'now' });
    // They changed their mind and spoke to us, so the earlier refusal no longer stands.
    expect(asked.file.callOffer?.refused).toBeUndefined();
  });

  it('keeps a customer who said no, then asked for a call tomorrow, on the ring list', async () => {
    const send = (text: string) => ({ name: 'send_message', input: { text, template: null } });
    const { door } = leadDoor(
      [
        { tools: [send('Is it a mixer tap?')] },
        final(),
        {
          tools: [
            { name: 'offer_call', input: { when: 'now' } },
            send('Lovely, thanks.\n\nFancy a quick call?'),
          ],
        },
        final(),
        { tools: [send('No worries. If you can send a photo of the tap, that would help us price it.')] },
        final(),
        { tools: [send('Thanks.')] },
        final(),
      ],
      {},
      () => false,
      {},
      {
        "No thanks, I'll send photos": 'declined',
        'Could you ring me tomorrow?': { answer: 'at_time', time: 'tomorrow' },
      },
    );
    await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap drips all the time. NG9 2AB' });
    await door.message({ from: DRAMA_PHONE, text: "Yes, a mixer, it's hard to explain in writing" });
    const declined = await door.message({ from: DRAMA_PHONE, text: "No thanks, I'll send photos" });
    expect(declined.file.callOffer).toMatchObject({ state: 'declined', refused: true });
    const later = await door.message({ from: DRAMA_PHONE, text: 'Could you ring me tomorrow?' });
    expect(later.file.callOffer?.refused).toBeUndefined();
  });

  // Golden conversation 129 (ruling 270: a customer who asks for a call is always rung).
  describe('a customer who asks us to ring them, with no offer standing', () => {
    const askingDoor = (
      text: string,
      reading: Parameters<typeof callRepliesRead>[0][string],
      canRing = true,
      at = '2026-10-20T10:00:00Z',
    ) => {
      const ringNow = vi.fn(async () => ({ ok: true as const, bridgeId: 'asked-bridge' }));
      const { door } = leadDoor(
        [
          {
            tools: [
              { name: 'send_message', input: { text: 'No worries, what is the job?', template: null } },
            ],
          },
          final(),
        ],
        {},
        () => false,
        {
          now: () => new Date(at),
          callOffer: {
            enabled: async () => null,
            times: { nowCanRing: async () => canRing },
            acts: { ringNow },
          },
        },
        { [text]: reading },
      );
      return { door, ringNow };
    };

    it('rings now in working hours', async () => {
      const text = 'Can you give me a ring instead? Easier to explain';
      const { door, ringNow } = askingDoor(text, 'now');
      const told = await door.message({ from: DRAMA_PHONE, text });
      expect(ringNow).toHaveBeenCalledOnce();
      expect(told.received).toEqual(['Lovely, just grabbing someone for you, give us a couple of minutes.']);
      expect(told.file.callOffer).toMatchObject({ state: 'taken', takenAs: 'now' });
      expect(agentCalls(door)).toEqual([]);
    });

    // The captain unticked callbacks as a reason to hold for Ben (5 Dec 2026): no call time is booked.
    it.each([
      ['a time in working hours', 'Could you ring me at 3 instead?', atTime('at 3'), true, undefined],
      ['no time', 'Can you ring me after I finish dinner?', later('after I finish dinner'), true, undefined],
      // A Friday evening, after Ben's call hours.
      [
        'a time out of call hours',
        'Could someone call me about 9?',
        atTime('about 9'),
        false,
        '2026-10-23T19:00:00Z',
      ],
    ] as const)(
      'carries on in the chat when they put the call off, with nothing for Ben: %s',
      async (_what, text, reading, canRing, at) => {
        const { door, ringNow } = askingDoor(text, reading, canRing, at);
        const told = await door.message({ from: DRAMA_PHONE, text });
        expect(ringNow).not.toHaveBeenCalled();
        expect(told.received).toEqual([CALL_IN_CHAT_LINE]);
        expect(told.file.callOffer).toMatchObject({ state: 'declined' });
        expect(told.file.held).toEqual([]);
        // Out of call hours the ask waits for Ben's ring list (the HAO-554 follow-up); in hours it does not.
        expect(told.file.callAskedAt).toBe(canRing ? undefined : new Date(at!).toISOString());
      },
    );

    it('leaves a ring-now out of call hours to the lead', async () => {
      const text = 'Can you give me a ring?';
      const { door, ringNow } = askingDoor(text, 'now', false);
      const told = await door.message({ from: DRAMA_PHONE, text });
      expect(ringNow).not.toHaveBeenCalled();
      expect(told.received).toEqual(['No worries, what is the job?']);
      expect(told.file.callAskedAt).toBe('2026-10-20T10:00:00.000Z');
    });
  });

  it.each([
    ['copies their earlier postcode in on a yes to the same-address question', 'Yes same address', 'NG9 2AB'],
    ['leaves it out when they say it is somewhere else', "No, it's at my mum's", null],
  ])(
    '%s, never showing or saying it (answers 220 and 224, golden conversation 140)',
    async (_, text, expected) => {
      const send = (words: string) => ({ name: 'send_message', input: { text: words, template: null } });
      const asked: string[] = [];
      const { door } = leadDoor(
        [
          { tools: [send('Is this job at the same address as last time?')] },
          final(),
          { tools: [send('Lovely, thanks.')] },
          final(),
        ],
        {
          earlierLocation: async (file) => {
            asked.push(file.id);
            return { postcode: 'NG9 2AB', caseId: 'case-earlier' };
          },
        },
      );
      await door.message({
        from: DRAMA_PHONE,
        text: 'Hi, a bathroom tile has cracked, could you quote to replace it?',
      });
      const answered = await door.message({ from: DRAMA_PHONE, text });
      expect(answered.file.job.location ?? null).toBe(expected);
      expect(asked.length).toBe(expected ? 1 : 0);
      // Carried, so never in what a model or the customer is shown.
      expect(customerVisibleFacts(answered.file).some((f) => /NG9/.test(f.value))).toBe(false);
    },
  );

  // The captain unticked callbacks as a reason to hold for Ben (5 Dec 2026).
  it('carries an emergency on in the chat, with no callback card, when Ben cannot be rung on their yes', async () => {
    const { door } = leadDoor([], {}, () => false, {
      callOffer: {
        enabled: async () => null,
        times: { nowCanRing: async () => true },
        acts: {
          ringNow: async () => ({ ok: false, detail: 'no Ben line' }),
        },
      },
    });
    const offered = await door.message({
      from: DRAMA_PHONE,
      text: 'Water is pouring out of a pipe under the sink and I cannot stop it',
    });
    expect(offered.received.join(' ')).toMatch(/stopcock/);
    const { file, received } = await door.message({ from: DRAMA_PHONE, text: 'Yes please' });
    expect(received).toEqual([EMERGENCY_UNBRIDGED_LINE]);
    // The owner's approved plan: the emergency is a note and the ring that failed adds
    // nothing. This desk can write no note, so the note is its one held item.
    expect(file.held.map((item) => [item.exception, item.reason])).toEqual([
      [null, 'emergency (water): a call with Ben offered now'],
    ]);
  });

  it('coalesces revised facts to their final value and evidence in the turn', async () => {
    const { door } = leadDoor([
      { tools: [{ name: 'send_message', input: { text: 'What needs doing?', template: null } }] },
      final(),
    ]);
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'I need some work doing' });
    const since = file.facts.length;
    const { messages, byTurn } = leadThreadOf(file);
    for (const [value, evidence] of [
      ['A', 1],
      ['B', 1],
      ['A', 2],
    ] as const) {
      expect(
        recordLeadBrief(
          file,
          {
            category: value,
            fields: {
              job_type: { value, evidence, confidence: 0.9 },
              postcode: { value, evidence, confidence: 0.9 },
            },
            notes: { detail: { value, evidence, confidence: 0.9 } },
          },
          messages,
          (n) => [...byTurn].find(([, message]) => message === n)?.[0] ?? null,
          {},
          since,
        ),
      ).toEqual([]);
    }
    const facts = file.facts.slice(since);
    expect(facts.map((f) => [f.key, f.value])).toEqual([
      ['job_type', 'A'],
      ['location', 'A'],
      ['brief_note:detail', 'A'],
      ['category', 'A'],
    ]);
    expect(file.job).toMatchObject({ type: 'A', location: 'A' });
    expect(
      facts
        .filter((f) => f.key !== 'category')
        .every(
          (f) =>
            f.source.kind === 'thread' &&
            f.source.turnId === [...byTurn].find(([, message]) => message === 2)?.[0],
        ),
    ).toBe(true);
  });

  it('records a delivered postcode question as clarification of the quote request', async () => {
    const { door } = leadDoor(
      [
        {
          tools: [
            { name: 'send_message', input: { text: 'What is the postcode for the job?', template: null } },
          ],
        },
        final(),
      ],
      {},
      () => false,
      {
        models: {
          router: () =>
            routerReading({
              intent: 'quote_request',
              asks: [{ intent: 'quote_request', words: 'Please quote for a tap repair' }],
            }),
        },
      },
    );
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'Please quote for a tap repair' });
    expect(result.delivered).toBe(true);
    expect(file.requests).toEqual([
      expect.objectContaining({ outcome: 'clarification', evidenceId: result.landedTurnId }),
    ]);
    expect(file.turns.find((turn) => turn.id === result.landedTurnId)?.requestIds).toEqual([
      file.requests![0]!.id,
    ]);
  });

  it('leaves unidentified lead answers unresolved', async () => {
    const { door } = leadDoor(
      [
        {
          tools: [{ name: 'send_message', input: { text: 'Ben will check that for you.', template: null } }],
        },
        {
          final: {
            rationale: 'Answered the first question.',
            outcome: 'replied',
            declined: false,
            requestOutcomes: [],
          },
        },
      ],
      {},
      () => false,
      {
        models: {
          router: () =>
            routerReading({
              asks: [
                { intent: 'general_question', words: 'Who checks this?' },
                { intent: 'quote_request', words: 'Please quote for a tap repair' },
              ],
            }),
        },
      },
    );
    const first = await door.message({
      from: DRAMA_PHONE,
      text: 'Who checks this? Please quote for a tap repair',
    });
    expect(first.result.delivered).toBe(true);
    expect(first.file.requests?.every((request) => request.outcome === 'unresolved')).toBe(true);
  });

  it('attributes an answer to its request without resolving its unanswered sibling', async () => {
    const answer = {
      rationale: 'Answered the first question.',
      outcome: 'replied',
      declined: false,
      requestOutcomes: [] as { requestId: string; outcome: string }[],
    };
    const { door } = leadDoor(
      [
        { tools: [{ name: 'send_message', input: { text: 'Ben checks the job details.', template: null } }] },
        { final: answer },
      ],
      {
        enrich: (file, leadCase) => {
          answer.requestOutcomes = [{ requestId: file.requests![0]!.id, outcome: 'answered' }];
          return leadCase;
        },
      },
      () => false,
      {
        models: {
          router: () => {
            return routerReading({
              intent: 'general_question',
              asks: [
                { intent: 'general_question', words: 'Who checks this?' },
                { intent: 'quote_request', words: 'Please quote for a tap repair' },
              ],
            });
          },
        },
      },
    );
    const { file, result } = await door.message({
      from: DRAMA_PHONE,
      text: 'Who checks this? Please quote for a tap repair',
    });
    expect(result.delivered).toBe(true);
    expect(file.requests?.map(({ outcome, evidenceId }) => ({ outcome, evidenceId }))).toEqual([
      { outcome: 'answered', evidenceId: result.landedTurnId },
      { outcome: 'unresolved', evidenceId: null },
    ]);
  });

  it('keeps the lead human handoff evidence on the individual request', async () => {
    const { door } = leadDoor(
      [
        {
          tools: [
            {
              name: 'flag_human',
              input: { reason: 'customer_request', note: 'Customer wants Ben to review the job.' },
            },
          ],
        },
        final('handed_to_person'),
      ],
      {},
      () => false,
      {
        models: {
          router: () =>
            routerReading({
              intent: 'general_question',
              asks: [{ intent: 'general_question', words: 'Can Ben review this?' }],
            }),
        },
      },
    );
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'Can Ben review this?' });
    const request = file.requests![0]!;
    expect(request.outcome).toBe('human');
    expect(file.held.find((item) => item.id === request.evidenceId)?.requestId).toBe(request.id);
  });
  it.each([
    ['new opt-out', /asked us to stop/],
    ['human control', /in control of this customer/],
    ['thread hold', /holds the thread/],
    ['existing opt-out', /opt-out hold stands/],
    ['router escalation', /to Ben first: legal/],
  ] as const)('records exactly one terminal decision for %s', async (exit, rationale) => {
    let held = exit !== 'existing opt-out';
    const { door, decisions } = leadDoor([], {}, () => held);
    const first = await door.message({
      from: DRAMA_PHONE,
      text: exit === 'existing opt-out' ? 'STOP' : 'Hello',
    });
    held = exit === 'thread hold';
    if (exit === 'human control') {
      first.file.parties[0]!.control = {
        approver: 'party:00000000-0000-4000-8000-000000000001',
        reason: 'ringing them',
        since: '2026-10-20T10:00:00Z',
      };
    }
    decisions.length = 0;
    const incoming = {
      ...first.turn,
      id: 'terminal-inbound',
      body: exit === 'new opt-out' ? 'STOP' : 'Hello again',
    };
    const result = await door.desk.handleTurn(first.file, incoming, {
      escalation: exit === 'router escalation' ? ['legal'] : [],
    });
    expect(decisions.flat()).toEqual([
      expect.objectContaining({
        action: 'turn.deterministic',
        autonomy: 'auto',
        rationale: expect.stringMatching(rationale),
        step: 1,
      }),
    ]);
    expect(result.note).toMatch(rationale);
    expect(agentCalls(door)).toHaveLength(0);
  });

  // The golden conversation's live run (23 Oct 2026): with "solid or hollow?" open, "Thanks" and
  // "Cheers" each got the question again and raised a card for Ben.
  it('answers a plain thanks or cheers with nothing: no model, no hold, no question again', async () => {
    const send = (text: string) => ({ name: 'send_message', input: { text, template: null } });
    const { door, decisions } = leadDoor([
      { tools: [send('Do you know if the door is solid or hollow?')] },
      final(),
    ]);
    const first = await door.message({ from: DRAMA_PHONE, text: 'I need a door planing after new carpets' });
    expect(first.received).toEqual(['Do you know if the door is solid or hollow?']);
    const before = agentCalls(door).length;
    const sentBefore = door.gate.sent.length;
    for (const text of ['Thanks', 'Cheers 👍']) {
      decisions.length = 0;
      const { file, result, received } = await door.message({ from: DRAMA_PHONE, text });
      expect(received, text).toEqual([]);
      expect(result.delivered, text).toBe(false);
      expect(file.held, text).toEqual([]);
      expect(decisions.flat().map((d) => d.action)).toEqual(['turn.acknowledgement']);
    }
    expect(
      agentCalls(door)
        .slice(before)
        .every((call) => call.role === 'specialist'),
    ).toBe(true);
    expect(door.gate.sent).toHaveLength(sentBefore);
  });

  it('records the brief, sends its one reply, moves the case on when the gate passes, and logs its decisions', async () => {
    const sent = vi.fn(async () => {});
    const { door, decisions } = leadDoor(
      [
        {
          tools: [
            {
              name: 'update_brief',
              input: {
                category: 'tap_replacement',
                fields: [
                  { key: 'job_type', value: 'replace kitchen tap', confidence: 0.9, evidence_message: 1 },
                  { key: 'postcode', value: 'NG9 2AB', confidence: 0.95, evidence_message: 1 },
                  { key: 'tap_type', value: 'mixer', confidence: 0.9, evidence_message: 1 },
                  { key: 'under_sink_access', value: 'yes', confidence: 0.9, evidence_message: 1 },
                ],
              },
            },
            { name: 'transition', input: { to_stage: 'ready' } },
            {
              name: 'send_message',
              input: { text: 'Thanks, that is everything we need for now.', template: null },
            },
          ],
        },
        final(),
      ],
      { nudges: { sent, replied: async () => {} } },
    );
    const { file, result, received } = await door.message({
      from: DRAMA_PHONE,
      text: 'Please replace my kitchen mixer tap, NG9 2AB. Yes, clear access under the sink.',
    });
    expect(result.delivered).toBe(true);
    expect(received).toEqual(['Thanks, that is everything we need for now.']);
    expect(file.stage).toBe('ready');
    // A ready case never reaches Ben, even with no quoter wired (the founder’s decision of 18 Nov 2026).
    expect(file.held).toEqual([]);
    expect(sent).not.toHaveBeenCalled();
    expect(file.job).toMatchObject({ type: 'replace kitchen tap', location: 'NG9 2AB' });
    expect(file.facts.filter((f) => f.by === 'agent:lead').map((f) => [f.key, f.confidence])).toEqual([
      ['job_type', 0.9],
      ['location', 0.95],
      ['tap_type', 0.9],
      ['under_sink_access', 0.9],
      ['category', 1],
    ]);
    expect(decisions[0]!.map((d) => d.action)).toEqual([
      'update_brief',
      'transition.ready',
      'send_message',
      'turn.replied',
    ]);
    // The lanes, the scoping specialist and the composer do not run; the brief's extraction pass
    // does, unanswered by this script, so the loop's own brief stands.
    expect(
      agentCalls(door)
        .map((c) => c.role)
        .sort(),
    ).toEqual(['lead', 'lead', 'specialist']);
  });

  // The golden conversation's live run (23 Oct 2026): the draft asked whether the door was a fire
  // door, the redraft whether it was solid or hollow, and the quote never reached a handyman. The
  // quoter reopens a case's gate once; the redraft's questions are its assumptions and it goes on.
  it("reopens the gate once for the quoter's questions; the redraft's go on the quote and it goes on", async () => {
    const send = (text: string) => ({ name: 'send_message', input: { text, template: null } });
    const ready = { name: 'transition', input: { to_stage: 'ready' } };
    const onReady = vi.fn<NonNullable<LeadDeskDeps['onReady']>>();
    onReady
      .mockResolvedValueOnce({
        versionId: 'version-1',
        awaitingAnswers: true,
        openQuestions: [{ question: 'Is it a fire door?', impact: 'high', field: 'door_type' }],
      })
      // The lane writes it as an assumption once the reopen is spent; even a question left high
      // impact does not reopen the gate a second time.
      .mockResolvedValueOnce({
        versionId: 'version-2',
        awaitingAnswers: false,
        openQuestions: [{ question: 'Is the door solid or hollow?', impact: 'high', field: 'door_type' }],
      });
    const { door } = leadDoor(
      [
        { tools: [{ name: 'update_brief', input: { category: 'door_repair', fields: [] } }] },
        final('silent'),
        // Told once that the message is owed a reply, it closes silent again, which stands.
        final('silent'),
        { tools: [ready, send('Your quote will follow.')] },
        final(),
        { tools: [send('One last thing, is it a fire door?')] },
        final(),
        { tools: [ready, send('Lovely, we will get the quote over to you.')] },
        final(),
      ],
      {
        onReady,
        ports: () => ({
          knowledge: () => [],
          gate: (brief, c) => {
            const result = gate(GATE_TAXONOMY, gateBriefOf({ ...c, brief }));
            return { pass: result.verdict === 'pass', missing: result.missing.map((f) => f.key) };
          },
        }),
      },
    );
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'I need a door planing, NG3 3EG.' });
    file.job.type = 'ease door';
    file.job.location = 'NG3 3EG';
    file.stage = 'scoping';
    file.benMarkedScoped = { by: 'party:ben', at: '2026-10-20T10:00:01.000Z' };
    expect((await door.desk.scoped(file)).delivered).toBe(true);
    expect(file.stage).toBe('scoping');
    expect(file.gateReopen?.versionId).toBe('version-1');
    expect(file.gateReopens).toBe(1);
    expect(door.gate.sent.at(-1)!.body).toBe('One last thing, is it a fire door?');

    file.benMarkedScoped = { by: 'party:ben', at: '2026-10-20T10:00:02.000Z' };
    expect((await door.desk.scoped(file)).delivered).toBe(true);
    expect(onReady).toHaveBeenCalledTimes(2);
    // No second reopen: the case stays ready with the redraft, and nothing waits on the customer.
    expect(file.stage).toBe('ready');
    expect(file.gateReopen ?? null).toBeNull();
    expect(file.gateReopens).toBe(1);
    expect(door.gate.sent.at(-1)!.body).toBe('Lovely, we will get the quote over to you.');
    expect(file.held.map((item) => item.reason)).toEqual([]);
  });

  // The batch-4 live re-play, 29 Oct 2026, golden 03 door planing, turn 6: the postcode came with
  // the question budget spent and the quoter reopened the gate. Told to record the unknown "from the
  // customer's latest message", and refused any evidence before the reopen, the lead was refused
  // eight times and the turn was held with no quote. The unknown is let go for the handyman instead.
  it("lets the quoter's reopened question go as not known when the question budget is spent", async () => {
    const configs = stateConfigMap();
    const send = (text: string) => ({ name: 'send_message', input: { text, template: null } });
    const ready = { name: 'transition', input: { to_stage: 'ready' } };
    const onReady = vi.fn<NonNullable<LeadDeskDeps['onReady']>>();
    onReady
      .mockResolvedValueOnce({
        versionId: 'version-1',
        awaitingAnswers: true,
        openQuestions: [
          {
            question: 'Is there an isolation valve under the sink?',
            impact: 'high',
            field: 'isolation_valve',
          },
        ],
      })
      .mockResolvedValueOnce({ versionId: 'version-2', openQuestions: [] });
    const { door } = leadDoor(
      [
        {
          tools: [
            {
              name: 'update_brief',
              input: {
                category: 'tap_replacement',
                fields: [
                  { key: 'job_type', value: 'replace kitchen tap', confidence: 0.9, evidence_message: 1 },
                  { key: 'tap_type', value: 'mixer', confidence: 0.9, evidence_message: 1 },
                  { key: 'under_sink_access', value: 'yes', confidence: 0.9, evidence_message: 1 },
                ],
              },
            },
            send("What's the postcode for the job?"),
          ],
        },
        final(),
        {
          tools: [
            {
              name: 'update_brief',
              input: {
                category: 'tap_replacement',
                fields: [{ key: 'postcode', value: 'NG9 2AB', confidence: 0.95, evidence_message: 3 }],
                settled_questions: ['q2.1'],
              },
            },
            ready,
            send("Cheers. We'll get your price over shortly."),
          ],
        },
        final(),
        // The pass on the reopened case, with no question left to ask.
        {
          tools: [
            {
              name: 'update_brief',
              input: {
                category: 'tap_replacement',
                fields: [
                  { key: 'isolation_valve', value: 'not known', confidence: 0.9, evidence_message: 3 },
                ],
              },
            },
            ready,
            send("Cheers. We'll check the valves when we're there, and we'll get your price over shortly."),
          ],
        },
        final(),
      ],
      {
        onReady,
        config: (state) => ({ ...configs.get(state)!, questionBudget: 1 }),
        ports: () => ({
          knowledge: () => [],
          gate: (brief, c) => {
            const result = gate(GATE_TAXONOMY, gateBriefOf({ ...c, brief }));
            return { pass: result.verdict === 'pass', missing: result.missing.map((f) => f.key) };
          },
        }),
      },
    );
    const asked = await door.message({
      from: DRAMA_PHONE,
      text: 'Please swap my kitchen mixer tap. Plenty of room under the sink.',
    });
    expect(asked.received).toEqual(["What's the postcode for the job?"]);
    const postcode = await door.message({ from: DRAMA_PHONE, text: 'NG9 2AB' });
    expect(postcode.received).toEqual([
      "Cheers. We'll check the valves when we're there, and we'll get your price over shortly.",
    ]);
    expect(onReady).toHaveBeenCalledTimes(2);
    expect(postcode.file.stage).toBe('ready');
    expect(postcode.file.gateReopen ?? null).toBeNull();
    expect(postcode.file.held.map((item) => item.reason)).toEqual([]);
    expect(customerVisibleFacts(postcode.file).findLast((f) => f.key === 'isolation_valve')?.value).toBe(
      'not known',
    );
  });

  it.each([false, true])('reopens the gate and handles the answer (redraft fails: %s)', async (fails) => {
    const send = (text: string) => ({ name: 'send_message', input: { text, template: null } });
    const valve = (evidence: number) => ({
      name: 'update_brief',
      input: {
        category: 'tap_replacement',
        fields: [{ key: 'isolation_valve', value: 'yes', confidence: 0.9, evidence_message: evidence }],
      },
    });
    const answer = { ...valve(0), input: { ...valve(0).input, settled_questions: ['q2.1'] } };
    const ready = { name: 'transition', input: { to_stage: 'ready' } };
    const onReady = vi.fn<NonNullable<LeadDeskDeps['onReady']>>();
    onReady
      .mockResolvedValueOnce({
        versionId: 'version-1',
        openQuestions: [
          {
            question: 'Is there an isolation valve under the sink?',
            impact: 'high',
            field: 'isolation_valve',
          },
          { question: 'Should the old tap be left for the customer?', impact: 'low', field: null },
        ],
        awaitingAnswers: true,
      })
      .mockResolvedValueOnce({
        versionId: 'version-2',
        openQuestions: [
          { question: 'Should the old tap be left for the customer?', impact: 'low', field: null },
        ],
      });
    if (fails) {
      onReady.mockReset();
      onReady
        .mockResolvedValueOnce({
          versionId: 'version-1',
          openQuestions: [
            {
              question: 'Is there an isolation valve under the sink?',
              impact: 'high',
              field: 'isolation_valve',
            },
          ],
          awaitingAnswers: true,
        })
        .mockRejectedValueOnce(new Error('the quote agent did not produce a replacement draft'));
    }
    const recorded: string[] = [];
    const { door, decisions } = leadDoor(
      [
        {
          tools: [
            {
              name: 'update_brief',
              input: {
                category: 'tap_replacement',
                fields: [
                  { key: 'job_type', value: 'replace kitchen tap', confidence: 0.9, evidence_message: 1 },
                  { key: 'postcode', value: 'NG9 2AB', confidence: 0.95, evidence_message: 1 },
                  { key: 'tap_type', value: 'mixer', confidence: 0.9, evidence_message: 1 },
                  { key: 'under_sink_access', value: 'yes', confidence: 0.9, evidence_message: 1 },
                ],
              },
            },
            ready,
            send('Thanks, that is everything. Your quote will follow.'),
          ],
        },
        final(),
        // The second pass on the reopened case: an answer read off the first message cannot close it.
        { tools: [valve(1), ready, send('Thanks. Is there an isolation valve under the sink?')] },
        final(),
        { tools: [valve(1), ready, send('Is there an isolation valve under the sink?')] },
        final(),
        // Told once that its reply was refused; it closes again, and the turn ends unsent.
        final(),
        // The rewrite before the hold stays silent too.
        final('silent'),
        { tools: [answer, ready, send('Thanks, your quote will follow.')] },
        final(),
      ],
      {
        onReady,
        recordGate: async (_file, _turn, decision) => {
          recorded.push(decision.kind === 'verdict' ? `gate.${decision.result.verdict}` : 'gate.reopen');
        },
        ports: () => ({
          knowledge: () => [],
          gate: (brief, c) => {
            const result = gate(GATE_TAXONOMY, gateBriefOf({ ...c, brief }));
            return { pass: result.verdict === 'pass', missing: result.missing.map((f) => f.key) };
          },
        }),
      },
    );
    const asked = await door.message({
      from: DRAMA_PHONE,
      text: 'Please swap my kitchen mixer tap, NG9 2AB. Plenty of room under the sink.',
    });
    // One reply: the quoter's question, not the reply that said the quote would follow.
    expect(asked.received).toEqual(['Thanks. Is there an isolation valve under the sink?']);
    expect(asked.file.stage).toBe('scoping');
    expect(asked.file.gateReopen).toMatchObject({
      versionId: 'version-1',
      // The taxonomy names the valve since version 7, so the reopen carries its own label.
      fields: [
        { key: 'isolation_valve', label: 'Whether there is a working isolation valve to turn the water off' },
      ],
    });
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(recorded).toEqual(['gate.pass', 'gate.reopen']);

    const steps = decisions.flat().map((d) => d.step);
    expect(new Set(steps).size).toBe(steps.length);
    const stale = await door.message({ from: DRAMA_PHONE, text: 'What do you mean?' });
    expect(stale.file.stage).toBe('scoping');
    expect(stale.file.gateReopen?.versionId).toBe('version-1');
    expect(onReady).toHaveBeenCalledTimes(1);

    answer.input.fields[0]!.evidence_message = stale.file.turns.length + 1;
    const answered = await door.message({ from: DRAMA_PHONE, text: 'Yes, there is a valve on each pipe.' });
    // A redraft that did not start is held for Ben, and the reply promises no quote it cannot keep.
    expect(answered.received).toEqual(fails ? [] : ['Thanks, your quote will follow.']);
    expect(answered.file.stage).toBe('ready');
    if (fails) {
      expect(answered.file.gateReopen?.versionId).toBe('version-1');
      expect(answered.file.held.map((item) => item.reason)).toContainEqual(
        expect.stringContaining('the draft did not start'),
      );
    } else expect(answered.file.gateReopen).toBeNull();
    expect(onReady).toHaveBeenCalledTimes(2);
    expect(recorded).toEqual(['gate.pass', 'gate.reopen', 'gate.pass']);
  });

  // The live goldens 219 to 221 (26 Nov 2026): the first pass asked for the video of the pipes, the
  // draft asked whether the valves work, and the second pass replaced the video ask with that question.
  it("keeps the video ask when the quoter's question reopens the gate; the video is how it is answered", async () => {
    const video =
      'Lovely, thanks.\n\nIf you can send a quick video of the tap, and the pipes under the sink with the cupboard cleared, talking us through it, we can price it without a visit.';
    const onReady = vi.fn<NonNullable<LeadDeskDeps['onReady']>>().mockResolvedValueOnce({
      versionId: 'version-1',
      openQuestions: [
        { question: 'Is there an isolation valve under the sink?', impact: 'high', field: 'isolation_valve' },
      ],
      awaitingAnswers: true,
    });
    const { door } = leadDoor(
      [
        {
          tools: [
            {
              name: 'update_brief',
              input: {
                category: 'tap_replacement',
                fields: [
                  { key: 'job_type', value: 'replace kitchen tap', confidence: 0.9, evidence_message: 1 },
                  { key: 'postcode', value: 'NG9 2AB', confidence: 0.95, evidence_message: 1 },
                ],
              },
            },
            {
              name: 'send_message',
              input: { text: 'Lovely. Is it a mixer, same type as the old one?', template: null },
            },
          ],
        },
        final(),
        {
          tools: [
            {
              name: 'update_brief',
              input: {
                category: 'tap_replacement',
                fields: [
                  { key: 'tap_type', value: 'mixer', confidence: 0.9, evidence_message: 3 },
                  { key: 'under_sink_access', value: 'yes', confidence: 0.9, evidence_message: 3 },
                ],
                settled_questions: ['q2.1'],
              },
            },
            { name: 'transition', input: { to_stage: 'ready' } },
            {
              name: 'send_message',
              input: { text: `${video}\n\nWe'll get your price over shortly.`, template: null },
            },
          ],
        },
        final(),
        // A second pass would ask the valve question instead; it must not run.
        {
          tools: [
            {
              name: 'send_message',
              input: { text: 'Is there an isolation valve under the sink?', template: null },
            },
          ],
        },
        final(),
      ],
      {
        onReady,
        ports: () => ({
          knowledge: () => [],
          gate: (brief, c) => {
            const result = gate(GATE_TAXONOMY, gateBriefOf({ ...c, brief }));
            return { pass: result.verdict === 'pass', missing: result.missing.map((f) => f.key) };
          },
        }),
      },
    );
    await door.message({ from: DRAMA_PHONE, text: 'Please swap my kitchen tap, NG9 2AB.' });
    const asked = await door.message({
      from: DRAMA_PHONE,
      text: 'Yes same type, a mixer. Plenty of room under the sink.',
    });
    expect(asked.received).toEqual(video.split('\n\n'));
    expect(asked.file.stage).toBe('scoping');
    expect(asked.file.gateReopen?.versionId).toBe('version-1');
  });

  it.each([0.69, null])(
    'keeps an incomplete or low-confidence tap brief in scoping (%s)',
    async (confidence) => {
      const { door } = leadDoor([
        {
          tools: [
            {
              name: 'update_brief',
              input: {
                category: 'tap_replacement',
                fields: [
                  { key: 'postcode', value: 'NG9 2AB', confidence: 0.95, evidence_message: 1 },
                  ...(confidence === null
                    ? []
                    : [
                        { key: 'job_type', value: 'replace tap', confidence: 0.9, evidence_message: 1 },
                        { key: 'tap_type', value: 'mixer', confidence, evidence_message: 1 },
                        { key: 'under_sink_access', value: 'yes', confidence: 0.9, evidence_message: 1 },
                      ]),
                ],
              },
            },
            { name: 'transition', input: { to_stage: 'ready' } },
          ],
        },
        final('silent'),
      ]);
      const { file } = await door.message({
        from: DRAMA_PHONE,
        text: 'Replace tap. Mixer. Yes access. NG9 2AB',
      });
      expect(file.stage).not.toBe('ready');
      expect(file.job.quoteRef).toBeNull();
    },
  );

  it('holds a refused conversation move for a person', async () => {
    const onReady = vi.fn(async () => {});
    const { door } = leadDoor(
      [
        {
          tools: [
            {
              name: 'update_brief',
              input: {
                category: 'tap_replacement',
                fields: [
                  { key: 'job_type', value: 'replace tap', confidence: 0.9, evidence_message: 1 },
                  { key: 'postcode', value: 'NG9 2AB', confidence: 0.9, evidence_message: 1 },
                ],
              },
            },
            { name: 'transition', input: { to_stage: 'ready' } },
          ],
        },
        final('silent'),
      ],
      {
        onReady,
        ports: (file) => ({
          knowledge: () => [],
          gate: () => ({ pass: true, missing: [] }),
          transitionStage: async () => {
            file.stage = 'quoted';
          },
        }),
      },
    );
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'Replace tap. NG9 2AB' });
    expect(file.stage).toBe('quoted');
    expect(
      file.held.some((item) => /did not move to ready.*not one the stages allow/.test(item.reason)),
    ).toBe(true);
    expect(onReady).not.toHaveBeenCalled();
  });

  // The captain, 23 Oct 2026, superseding answer 187: "(b) Never ask it". The gate passed on the
  // list the customer described, so the draft takes every job on it at once.
  it.each([true, false])(
    'drafts the discovered multi-task list on the lead path without asking whether that is everything (asked on an older turn: %s)',
    async (asked) => {
      const draft = vi.fn(async (input: DraftInput) => ({
        quoteId: 'quote-1',
        versionId: 'version-1',
        created: true,
        estimatorFailed: null,
        lines: input.lines.map((line) => ({
          lineKey: line.lineId,
          description: line.title,
          aiMinutes: null,
          minutes: 30,
          timeSource: 'scripted',
        })),
      }));
      const { door } = leadDoor(
        [
          ...(asked
            ? [
                { tools: [{ name: 'send_message', input: { text: 'Is it a mixer tap?', template: null } }] },
                final(),
              ]
            : []),
          {
            tools: [
              {
                name: 'update_brief',
                input: {
                  category: 'tap_replacement',
                  settled_questions: asked ? ['q2.1'] : [],
                  fields: [
                    { key: 'job_type', value: 'replace kitchen tap', confidence: 0.9, evidence_message: 1 },
                    { key: 'postcode', value: 'NG9 2AB', confidence: 0.95, evidence_message: 1 },
                    { key: 'tap_type', value: 'mixer', confidence: 0.9, evidence_message: 1 },
                    { key: 'under_sink_access', value: 'yes', confidence: 0.9, evidence_message: 1 },
                  ],
                },
              },
              { name: 'transition', input: { to_stage: 'ready' } },
              { name: 'send_message', input: { text: 'Ben will confirm the next step.', template: null } },
            ],
          },
          final(),
        ],
        {},
        () => false,
        {
          quoting: { jobIdOf: () => 'job-1', draft: { draft } },
          models: {
            specialist: () => ({
              lines: ['Replace kitchen tap', 'Fix gate latch'].map((title) => ({
                title,
                category: 'plumbing_minor',
                qty: 1,
                detail: null,
                assumptions: [],
                notIncluded: [],
              })),
              missing: [],
            }),
          },
        },
      );
      const { file } = await door.message({
        from: DRAMA_PHONE,
        text: 'Replace kitchen tap, a mixer. Yes access under the sink. Also fix gate latch. NG9 2AB.',
      });
      const resultFile = asked ? (await door.message({ from: DRAMA_PHONE, text: 'Yes please.' })).file : file;
      expect(draft).toHaveBeenCalledTimes(1);
      expect(draft.mock.calls[0]![0].lines.map((line) => line.title)).toEqual([
        'Replace kitchen tap',
        'Fix gate latch',
      ]);
      expect(resultFile.job.quoteRef).not.toBeNull();
      expect(
        resultFile.held.some((item) => /draft waits|asked once whether|deferred/.test(item.reason)),
      ).toBe(false);
      expect(ledgerEntry(resultFile, JOB_LIST_SUBJECT)?.askedAt).toBeFalsy();
    },
  );

  it('skips an old scoping nudge after the case becomes ready', async () => {
    const { door } = leadDoor([
      { tools: [{ name: 'send_message', input: { text: 'Is it a mixer tap?', template: null } }] },
      final(),
    ]);
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'My tap drips' });
    const source = file.turns.findLast((t) => t.direction === 'outbound')!;
    file.stage = 'ready';
    const calls = door.models.calls.length;
    const result = await door.desk.nudge(file, { fromTurnId: source.id, nudge: 1, workingHoursOnly: true });
    expect(result.delivered).toBe(false);
    expect(door.models.calls).toHaveLength(calls);
  });

  // Ruling 34: past WhatsApp's 24 hours only an approved template may go, and none of the lead's
  // says truthfully that we are waiting on the customer's answer.
  it('sends no scoping nudge once WhatsApp’s 24 hours are over, and asks no model for one', async () => {
    let at = new Date('2026-10-20T10:00:00Z');
    const { door, decisions } = leadDoor(
      [{ tools: [{ name: 'send_message', input: { text: 'Is it a mixer tap?', template: null } }] }, final()],
      {},
      () => false,
      { now: () => at },
    );
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'My tap drips' });
    const source = file.turns.findLast((t) => t.direction === 'outbound')!;
    at = new Date('2026-10-21T10:30:00Z');
    const calls = door.models.calls.length;
    const sent = door.gate.sent.length;
    const result = await door.desk.nudge(file, { fromTurnId: source.id, nudge: 2, workingHoursOnly: true });
    expect(result.delivered).toBe(false);
    expect(door.models.calls).toHaveLength(calls);
    expect(door.gate.sent).toHaveLength(sent);
    expect(decisions.at(-1)?.map((d) => d.action)).toEqual(['turn.nudge_ineligible']);
  });

  // The owner's approved list of what reaches Ben: a quote question is not on it, so the desk answers.
  it('holds nothing for a quote question: the hand-off tool no longer takes it', async () => {
    const { door } = leadDoor(
      [
        {
          tools: [
            {
              name: 'escalate',
              input: {
                target: 'ben',
                reason: 'quote_clarification',
                note: 'Does the quote include disposal?',
              },
            },
            { name: 'send_message', input: { text: 'Yes, the old tap goes with us.', template: null } },
          ],
        },
        final(),
      ],
      { enrich: (_file, c) => ({ ...c, quote: { ref: 'q1', status: 'sent' } }) },
    );
    const { file, received } = await door.message({
      from: DRAMA_PHONE,
      text: 'Does the quote include disposal?',
    });
    expect(received).toEqual(['Yes, the old tap goes with us.']);
    expect(file.held).toEqual([]);
  });

  // Golden conversation 119 (rulings 240, 254): a boiler service read as safety got nothing or the
  // generic acknowledgement and a hold; gas is answered with Ben's line, and he is told, not held.
  it('answers gas with the fixed gas line, tells Ben and holds nothing', async () => {
    const { door } = leadDoor([], {}, () => false, { models: { specialist: () => scopingReading() } });
    const first = await door.message({ from: DRAMA_PHONE, text: 'Hello' });
    const before = agentCalls(door).length;
    const incoming = { ...first.turn, id: 'gas-inbound', body: 'Hi, can you service my boiler?' };
    const result = await door.desk.handleTurn(first.file, incoming, { escalation: ['safety'] });
    expect(result.delivered).toBe(true);
    expect(door.gate.sent.at(-1)?.body).toMatch(/Gas Safe registered engineer/);
    expect(door.notices.map((n) => n.kind)).toEqual(['regulated_work']);
    expect(first.file.held.filter((item) => item.reason.startsWith('router_escalation'))).toEqual([]);
    expect(
      agentCalls(door)
        .slice(before)
        .every((call) => call.role === 'specialist'),
    ).toBe(true);
  });

  // Golden conversation 120 (ruling 254): the lead scopes the work beside gas, Ben's gas line goes once
  // after its reply, and he is told; nothing is held.
  it('sends break-in advice and the gas line together with the lead reply', async () => {
    const { door } = leadDoor(
      [
        { tools: [{ name: 'send_message', input: { text: 'Hi, how can we help?', template: null } }] },
        final(),
        {
          tools: [
            {
              name: 'send_message',
              input: { text: 'We can board the back door. What size is the opening?', template: null },
            },
          ],
        },
        final(),
      ],
      {},
      () => false,
      {
        models: {
          router: () =>
            routerReading({
              intent: 'regulated_work',
              exception: 'regulated',
              asks: [
                { intent: 'regulated_work', words: 'service the boiler' },
                { intent: 'quote_request', words: 'board the back door' },
              ],
            }),
        },
      },
    );
    const first = await door.message({ from: DRAMA_PHONE, text: 'Hello' });
    const file = first.file;
    const incoming = {
      ...first.turn,
      id: 'break-in-gas',
      body: "We've been burgled; can you board the back door and service the boiler?",
    };
    appendTurn(file, incoming);
    const before = door.gate.sent.length;
    const result = await door.desk.handleTurn(file, incoming, { escalation: ['safety'] });
    expect(result.delivered).toBe(true);
    expect(door.gate.sent).toHaveLength(before + 1);
    expect(door.gate.sent.at(-1)!.body).toContain('What size is the opening?');
    expect(door.gate.sent.at(-1)!.body).toContain('ring 999 first');
    expect(door.gate.sent.at(-1)!.body).toContain('Gas Safe registered engineer');
    expect(file.held).toEqual([]);
  });

  it.each([
    ['I want a refund', 'complaint'],
    ['I will take you to court', 'legal'],
  ] as const)('still pauses scoping for %s', async (text, reason) => {
    const { door } = leadDoor([]);
    const first = await door.message({ from: DRAMA_PHONE, text: 'Hello' });
    const incoming = { ...first.turn, id: `stop-${reason}`, body: text };
    appendTurn(first.file, incoming);
    const result = await door.desk.handleTurn(first.file, incoming, {
      escalation: [reason, 'low_confidence'],
    });
    expect(result.decision).toBe('hold');
    expect(result.delivered).toBe(true);
    expect(first.file.held.some((item) => item.reason.startsWith('router_escalation:'))).toBe(true);
    expect(door.gate.sent.at(-1)!.body).not.toContain('?');
  });

  // The founder, 26 Nov 2026: the cold "We're sorry to hear that. We're looking at it." went, the
  // thread was held and "What do you mean looking at it??" got nothing.
  it('answers a complaint warmly in the lead’s own words, with Ben told on his card', async () => {
    const warm = "We're really sorry it's not been right. We're looking into it properly.";
    const { door } = leadDoor([
      { tools: [{ name: 'send_message', input: { text: 'Hi, how can we help?', template: null } }] },
      final(),
      { tools: [{ name: 'send_message', input: { text: warm, template: null } }] },
      final(),
    ]);
    const first = await door.message({ from: DRAMA_PHONE, text: 'Hello' });
    const incoming = { ...first.turn, id: 'complaint-warm', body: 'Your man damaged my wall' };
    appendTurn(first.file, incoming);
    const result = await door.desk.handleTurn(first.file, incoming, { escalation: ['complaint'] });
    expect(result.delivered).toBe(true);
    expect(door.gate.sent.at(-1)!.body).toBe(warm);
    expect(door.gate.sent.at(-1)!.body).not.toBe(DEFAULT_FIXED_LINES.complaint);
    expect(
      first.file.held.some(
        (item) => item.reason.startsWith('router_escalation: complaint') && item.exception === 'complaint',
      ),
    ).toBe(true);
  });

  it('falls back to the complaint line when the warm reply does not go, so the customer is never left with nothing', async () => {
    const { door } = leadDoor([]);
    const first = await door.message({ from: DRAMA_PHONE, text: 'Hello' });
    const incoming = { ...first.turn, id: 'complaint-fallback', body: 'Your man damaged my wall' };
    appendTurn(first.file, incoming);
    const result = await door.desk.handleTurn(first.file, incoming, { escalation: ['complaint'] });
    expect(result.delivered).toBe(true);
    expect(door.gate.sent.at(-1)!.body).toBe(DEFAULT_FIXED_LINES.complaint);
    expect(first.file.held.some((item) => item.reason.startsWith('router_escalation: complaint'))).toBe(true);
  });

  // The founder, 26 Nov 2026: a complaint about work done belongs with the handyman who did the job.
  it('passes a complaint about the work to the handyman who did it, holds nothing for Ben, and says so warmly', async () => {
    const passed: string[] = [];
    const warm =
      "We're so sorry it hasn't been right. We've passed this to Dave, who did the job and will be in touch.";
    const { door } = leadDoor(
      [
        { tools: [{ name: 'send_message', input: { text: 'Hi, how can we help?', template: null } }] },
        final(),
        { tools: [{ name: 'send_message', input: { text: warm, template: null } }] },
        final(),
      ],
      {},
      () => false,
      {
        complaintToHandyman: async (_file, turn) => {
          passed.push(turn.id);
          return { firstName: 'Dave' };
        },
      },
    );
    const first = await door.message({ from: DRAMA_PHONE, text: 'Hello' });
    const incoming = {
      ...first.turn,
      id: 'complaint-to-handyman',
      body: 'The sealant you did round the bath is already peeling',
    };
    appendTurn(first.file, incoming);
    const result = await door.desk.handleTurn(first.file, incoming, { escalation: ['complaint'] });
    expect(passed).toEqual(['complaint-to-handyman']);
    expect(result.delivered).toBe(true);
    expect(door.gate.sent.at(-1)!.body).toBe(warm);
    // Nothing waits on Ben: the handyman has it, and Ben's card holds nothing.
    expect(first.file.held.some((item) => item.reason.startsWith('router_escalation'))).toBe(false);
  });

  it('falls back to the with-the-handyman line, naming him, when the warm reply does not go', async () => {
    const { door } = leadDoor([], {}, () => false, {
      complaintToHandyman: async () => ({ firstName: 'Dave' }),
    });
    const first = await door.message({ from: DRAMA_PHONE, text: 'Hello' });
    const incoming = { ...first.turn, id: 'complaint-handyman-fallback', body: 'Your man damaged my wall' };
    appendTurn(first.file, incoming);
    const result = await door.desk.handleTurn(first.file, incoming, { escalation: ['complaint'] });
    expect(result.delivered).toBe(true);
    expect(door.gate.sent.at(-1)!.body).toBe(complaintWithHandymanLine('Dave').text);
    expect(door.gate.sent.at(-1)!.body).not.toMatch(/refund|no charge|redo|£/i);
    expect(first.file.held.some((item) => item.reason.startsWith('router_escalation'))).toBe(false);
  });

  it('keeps a complaint on Ben’s desk when no handyman did a job of hers, or it is about us', async () => {
    const asked: string[] = [];
    const { door } = leadDoor([], {}, () => false, {
      complaintToHandyman: async (_file, turn) => {
        asked.push(turn.id);
        return turn.id === 'no-handyman' ? null : { firstName: 'Dave' };
      },
    });
    const first = await door.message({ from: DRAMA_PHONE, text: 'Hello' });
    const unclaimed = { ...first.turn, id: 'no-handyman', body: 'Your man damaged my wall' };
    appendTurn(first.file, unclaimed);
    await door.desk.handleTurn(first.file, unclaimed, { escalation: ['complaint'] });
    expect(door.gate.sent.at(-1)!.body).toBe(DEFAULT_FIXED_LINES.complaint);
    expect(first.file.held.some((item) => item.reason.startsWith('router_escalation: complaint'))).toBe(true);
    // A complaint about our replies is Ben's, whoever did the work: the handyman is never asked.
    const second = await door.message({ from: '+447700900123', text: 'Hello' });
    const aboutUs = {
      ...second.turn,
      id: 'about-us',
      body: "I'm not happy, nobody has replied to me for three days",
    };
    appendTurn(second.file, aboutUs);
    await door.desk.handleTurn(second.file, aboutUs, { escalation: ['complaint'] });
    expect(asked).toEqual(['no-handyman']);
    expect(second.file.held.some((item) => item.reason.startsWith('router_escalation: complaint'))).toBe(
      true,
    );
  });

  it('answers a low-confidence first enquiry with clarification and a marker, not a card (the founder’s decision of 18 Nov 2026)', async () => {
    const { door } = leadDoor([
      { tools: [{ name: 'send_message', input: { text: 'Hi, how can we help?', template: null } }] },
      final(),
      {
        tools: [{ name: 'send_message', input: { text: 'What needs fixing on the gate?', template: null } }],
      },
      final(),
    ]);
    const first = await door.message({ from: DRAMA_PHONE, text: 'Hello' });
    const incoming = { ...first.turn, id: 'low-enquiry', body: 'Can you fix a gate?' };
    appendTurn(first.file, incoming);
    const result = await door.desk.handleTurn(first.file, incoming, { escalation: ['low_confidence'] });
    expect(result.delivered).toBe(true);
    expect(door.gate.sent.at(-1)!.body).toContain('What needs fixing');
    expect(first.file.held.some((item) => item.reason.startsWith('router_notice'))).toBe(false);
    expect(first.file.facts.find((fact) => fact.key === 'ben_notified:router_notice')?.value).toBe(
      'low_confidence',
    );
    expect(result.decision).not.toBe('hold');
  });

  it('declines asbestos beside a shelf job, continues scoping and tells Ben without pausing', async () => {
    const { door } = leadDoor(
      [
        { tools: [{ name: 'send_message', input: { text: 'Hi, how can we help?', template: null } }] },
        final(),
        { tools: [{ name: 'send_message', input: { text: 'How long is the shelf?', template: null } }] },
        final(),
      ],
      {},
      () => false,
      {
        models: {
          router: () =>
            routerReading({
              intent: 'regulated_work',
              exception: 'regulated',
              asks: [
                { intent: 'regulated_work', words: 'remove asbestos' },
                { intent: 'quote_request', words: 'put up a shelf' },
              ],
            }),
        },
      },
    );
    const first = await door.message({ from: DRAMA_PHONE, text: 'Hello' });
    const incoming = {
      ...first.turn,
      id: 'asbestos-shelf',
      body: 'Can you remove asbestos and put up a shelf?',
    };
    appendTurn(first.file, incoming);
    const result = await door.desk.handleTurn(first.file, incoming, { escalation: ['safety'] });
    expect(result.delivered).toBe(true);
    expect(result.decision).not.toBe('hold');
    expect(door.gate.sent.at(-1)!.body).toContain('How long is the shelf?');
    expect(door.gate.sent.at(-1)!.body).toContain("We don't do asbestos work");
    expect(door.notices.some((notice) => notice.match === 'asbestos' && notice.lineSent)).toBe(true);
  });

  it('scopes ordinary work beside gas read as safety through the lead, the gas line after it', async () => {
    const { door } = leadDoor(
      [
        { tools: [{ name: 'send_message', input: { text: 'Hi, how can we help?', template: null } }] },
        final(),
        {
          tools: [
            {
              name: 'send_message',
              input: {
                text: 'The worktop and the shelf we can do. How long is the worktop?',
                template: null,
              },
            },
          ],
        },
        final(),
      ],
      {},
      () => false,
      {
        models: {
          router: ({ user }) =>
            !user.includes('gas hob')
              ? routerReading({ intent: null, asks: [], proposedStage: 'first_contact', turnKind: 'other' })
              : routerReading({
                  intent: 'regulated_work',
                  exception: 'regulated',
                  asks: [
                    { intent: 'regulated_work', words: 'gas hob disconnecting' },
                    { intent: 'quote_request', words: 'kitchen worktop replacing and a shelf putting up' },
                  ],
                }),
        },
      },
    );
    const first = await door.message({ from: DRAMA_PHONE, text: 'Hello' });
    const incoming = {
      ...first.turn,
      id: 'mixed-gas',
      body: 'Need my gas hob disconnecting, the kitchen worktop replacing and a shelf putting up',
    };
    appendTurn(first.file, incoming);
    const result = await door.desk.handleTurn(first.file, incoming, { escalation: ['safety'] });
    expect(result.delivered).toBe(true);
    const sent = door.gate.sent.map((s) => s.body).join(' ');
    expect(sent).toContain('How long is the worktop?');
    expect(sent.match(/Gas Safe registered engineer/g)).toHaveLength(1);
    expect(door.notices.map((n) => [n.kind, n.turnId, n.lineSent])).toEqual([
      ['regulated_work', 'mixed-gas', true],
    ]);
    expect(first.file.held).toEqual([]);
  });

  // Rule K9 (captain, 25 Dec 2026, HAO-1716): tree work is held for Ben's hand price, never priced by the price card.
  describe('tree work (rule K9)', () => {
    const photo = [
      {
        id: 'tree-photo',
        kind: 'image' as const,
        mime: 'image/jpeg',
        path: null,
        url: null,
        description: {
          kind: 'image' as const,
          description: 'a large sycamore tree seen from the base to the top',
          confidence: 'high' as const,
          model: 'test',
          at: '2026-10-20T10:00:00Z',
        },
      },
    ];
    const briefStep = (jobType: string, access = true, ordinary = false) => ({
      name: 'update_brief',
      input: {
        // The price card has no tree category: a tree brief names only the job and the postcode.
        category: ordinary ? 'carpentry_joinery' : null,
        fields: [
          { key: 'job_type', value: jobType, confidence: 0.9, evidence_message: 1 },
          { key: 'postcode', value: 'NG2 6AB', confidence: 0.95, evidence_message: 1 },
          ...(ordinary
            ? [
                { key: 'work_size', value: 'large', confidence: 0.9, evidence_message: 1 },
                { key: 'customer_supplies_materials', value: 'no', confidence: 0.9, evidence_message: 1 },
              ]
            : []),
        ],
        typed_notes: access
          ? [{ fact: 'tree_access', value: 'side gate', confidence: 0.9, evidence_message: 1 }]
          : [],
      },
    });
    const run = async (
      text: string,
      jobType: string,
      opts: {
        media?: TurnMedia[];
        access?: boolean;
        ordinary?: boolean;
        refuse?: string;
        over?: Partial<LeadDeskDeps>;
        extra?: Step[];
        reply?: string;
        channel?: 'form';
      } = {},
    ) => {
      const onReady = vi.fn(async () => ({ versionId: 'v1', openQuestions: [], awaitingAnswers: false }));
      const { door } = leadDoor(
        [
          {
            tools: [
              briefStep(jobType, opts.access ?? true, opts.ordinary),
              { name: 'transition', input: { to_stage: 'ready' } },
              {
                name: 'send_message',
                input: { text: opts.reply ?? 'Thanks, your price is on its way.', template: null },
              },
            ],
          },
          final(),
          ...(opts.extra ?? []),
        ],
        { onReady, ...opts.over },
      );
      if (opts.refuse) door.gate.refuseWith = opts.refuse;
      const out = await door.message({
        from: DRAMA_PHONE,
        text,
        media: opts.media ?? photo,
        ...(opts.channel ? { channel: opts.channel } : {}),
      });
      return { ...out, onReady, door };
    };
    const noticesIn = (door: StubDoor) => door.gate.sent.filter((m) => TREE_NOTICE.test(m.body));

    it('holds a tree removal for Ben, prices nothing and tells the customer once that the tree team will look and a price follows', async () => {
      const { file, onReady, door } = await run(
        'Can you take down the large sycamore tree at the back? NG2 6AB',
        'remove sycamore tree',
      );
      expect(onReady).not.toHaveBeenCalled();
      expect(file.held.map((h) => h.reason)).toEqual([expect.stringMatching(/^tree_work_priced_by_hand: /)]);
      expect(noticesIn(door).map((m) => m.body)).toHaveLength(1);
      expect(noticesIn(door)[0]!.body).toContain(TREE_WORK_LINE);
      expect(door.gate.sent.map((m) => m.body).join('\n')).not.toMatch(/on its way/i);
    });

    it('says it once across turns, keeps later replies from promising a price, and raises one hold', async () => {
      const first = await run(
        'Can you take down the large sycamore tree at the back? NG2 6AB',
        'remove sycamore tree',
        {
          extra: [
            {
              tools: [
                {
                  name: 'send_message',
                  input: { text: 'Lovely, your price is on its way.', template: null },
                },
              ],
            },
            final(),
          ],
        },
      );
      await first.door.message({ from: DRAMA_PHONE, text: 'Thanks, any idea how long?' });
      expect(noticesIn(first.door)).toHaveLength(1);
      expect(first.door.gate.sent.map((m) => m.body).join('\n')).not.toMatch(/on its way/i);
      expect(first.file.held.filter((h) => h.reason.startsWith('tree_work_priced_by_hand'))).toHaveLength(1);
      expect(first.onReady).not.toHaveBeenCalled();
    });

    it('holds an enquiry the tree pages marked as tree work whatever the rest says', async () => {
      const { file, onReady } = await run('Tree work: some garden work, NG2 6AB', 'garden work');
      expect(onReady).not.toHaveBeenCalled();
      expect(file.held).toHaveLength(1);
    });

    it.each([
      ['Tree work: mow the lawn at the back, NG2 6AB', 'mow the lawn'],
      ['Tree work: trim the low hedge, no ladder needed, NG2 6AB', 'trim hedge'],
      ['Tree work: trim the low hedge, a ladder is not needed, NG2 6AB', 'trim hedge'],
      ['Tree work: trim the low hedge, a ladder isn\u2019t needed, NG2 6AB', 'trim hedge'],
    ])('does not hold a marked WhatsApp enquiry that names an ordinary job: %s', async (words, job) => {
      // A whole-hedge photo, so a misread of the words as tree work would complete scoping and hold the job.
      const { file, door } = await run(words, job, {
        ordinary: true,
        media: [
          {
            ...photo[0]!,
            description: { ...photo[0]!.description!, description: 'the whole hedge along the back fence' },
          },
        ],
      });
      expect(file.held.filter((h) => h.reason.startsWith('tree_work_priced_by_hand'))).toEqual([]);
      expect(noticesIn(door)).toHaveLength(0);
    });

    // Intent: K9, the tree pages' form is the marked door: a curly apostrophe in "isn’t within reach" holds the hedge, and in "a ladder isn’t needed" leaves it ordinary.
    it.each([
      ['Tree work: the back hedge isn\u2019t within reach, NG2 6AB', 'cut hedge', 1],
      ['Tree work: trim the low hedge, a ladder isn\u2019t needed, NG2 6AB', 'trim hedge', 0],
    ])('reads the apostrophe of a marked form enquiry: %s', async (words, job, holds) => {
      const ordinary = holds === 0;
      const first = await run(words, job, {
        channel: 'form',
        ordinary,
        media: [],
        access: false,
        reply: 'Is there a side gate or passage into the garden?',
        extra: [
          {
            tools: [
              {
                ...briefStep(job, true, ordinary),
                input: { ...briefStep(job, true, ordinary).input, settled_questions: ['q2.1'] },
              },
              { name: 'transition', input: { to_stage: 'ready' } },
              { name: 'send_message', input: { text: 'Thanks, that helps.', template: null } },
            ],
          },
          final(),
        ],
      });
      expect(first.file.held).toEqual([]);
      // A whole-hedge photo, so a misread of the words would complete scoping and hold the job.
      const second = await first.door.message({
        from: DRAMA_PHONE,
        text: 'There is a side gate, photo attached',
        media: [
          {
            ...photo[0]!,
            description: { ...photo[0]!.description!, description: 'the whole hedge along the back fence' },
          },
        ],
      });
      expect(second.file.held.filter((h) => h.reason.startsWith('tree_work_priced_by_hand'))).toHaveLength(
        holds,
      );
      expect(noticesIn(first.door)).toHaveLength(holds);
    });

    it('holds a hedge the customer says is not within reach, on the marked and the plain message', async () => {
      for (const words of [
        'Tree work: the back hedge is not within reach, NG2 6AB',
        'The back hedge is not within reach and needs cutting, NG2 6AB',
        'Tree work: my hedge isn\u2019t within reach, NG2 6AB',
      ]) {
        const { file } = await run(words, 'cut hedge', {
          media: [
            {
              ...photo[0]!,
              description: { ...photo[0]!.description!, description: 'the whole hedge along the back fence' },
            },
          ],
        });
        expect(file.held.filter((h) => h.reason.startsWith('tree_work_priced_by_hand'))).toHaveLength(1);
      }
    });

    it('does not move tree work to ready without photos of the whole tree and the way in', async () => {
      const noPhoto = await run(
        'Can you take down the large sycamore tree at the back? NG2 6AB',
        'remove sycamore tree',
        {
          media: [],
        },
      );
      expect(noPhoto.file.stage).not.toBe('ready');
      expect(noPhoto.file.held.some((h) => h.reason.startsWith('tree_work_priced_by_hand'))).toBe(false);
      expect(noPhoto.onReady).not.toHaveBeenCalled();
      const noAccess = await run(
        'Can you take down the large sycamore tree at the back? NG2 6AB',
        'remove sycamore tree',
        {
          access: false,
        },
      );
      expect(noAccess.file.stage).not.toBe('ready');
      expect(noAccess.onReady).not.toHaveBeenCalled();
    });

    it('holds a marked WhatsApp enquiry that later supplies the photo and the way in, and tells the customer once', async () => {
      const first = await run('Tree work: take down my ash, NG2 6AB', 'take down ash', {
        media: [],
        access: false,
        reply: 'Is there a side gate or passage into the garden?',
        extra: [
          {
            tools: [
              {
                ...briefStep('take down ash'),
                input: { ...briefStep('take down ash').input, settled_questions: ['q2.1'] },
              },
              { name: 'transition', input: { to_stage: 'ready' } },
              { name: 'send_message', input: { text: 'Thanks, that helps.', template: null } },
            ],
          },
          final(),
        ],
      });
      expect(first.file.held).toEqual([]);
      expect(noticesIn(first.door)).toHaveLength(0);
      const second = await first.door.message({
        from: DRAMA_PHONE,
        text: 'There is a side gate, photo attached',
        media: photo,
      });
      expect(second.file.held.map((h) => h.reason)).toEqual([
        expect.stringMatching(/^tree_work_priced_by_hand: /),
      ]);
      expect(noticesIn(first.door)).toHaveLength(1);
      expect(first.onReady).not.toHaveBeenCalled();
    });

    it.each([
      ['a leaking tap under a kitchen sink'],
      ['a garden fence only'],
      ['a close-up of a fence with branches behind it'],
      ['the top of the tree, trunk not visible'],
      ['a fence beside the oak'],
      ['only the lower trunk of a mature oak; the canopy is outside the frame'],
      ['an oak trunk and some branches fill the image'],
      ['a full view of the shed, with a tree in the background'],
      ['the shed and a stump in the corner'],
      ['the oak is shown from the base up to the first branches'],
      ['the whole hedge along the garden fence'],
      ['the whole stump of an old tree beside the fence'],
      [null], // not described yet: the desk does not take it for the tree
    ])('does not count a photo of %s as the whole tree', async (said) => {
      const other = [
        {
          ...photo[0]!,
          description: said ? { ...photo[0]!.description, description: said } : null,
        },
      ];
      const { file, onReady, door } = await run('Please take down the ash tree, NG2 6AB', 'take down ash', {
        media: other,
        reply: 'Could you send a photo of the whole tree?',
      });
      expect(file.stage).not.toBe('ready');
      expect(onReady).not.toHaveBeenCalled();
      // The desk asks for the photo it still needs: a reply guard that refused the ask would leave her unanswered.
      expect(door.gate.sent.map((m) => m.body).join('\n')).toContain('photo of the whole tree');
    });

    // Intent: K9, the picture must show the stump the customer asked about whole, not any stump or another subject's whole.
    it.each([
      ['a stump in the lawn'],
      ['a whole sycamore tree seen from the base to the top'],
      ['a whole hedge along the fence'],
    ])('does not count a photo of %s as the stump a customer wants ground out', async (said) => {
      const other = [{ ...photo[0]!, description: { ...photo[0]!.description!, description: said } }];
      const { file, onReady } = await run(
        'Please grind out the old stump at the back, NG2 6AB',
        'grind stump',
        {
          media: other,
          reply: 'Could you send a photo of the whole stump?',
        },
      );
      expect(file.stage).not.toBe('ready');
      expect(onReady).not.toHaveBeenCalled();
    });

    // Intent: K9, the subject is the work asked for: "remove the oak by the hedge" needs the oak whole, not the hedge beside it.
    it('does not count a whole hedge as the oak the customer wants removed beside it', async () => {
      const other = [
        { ...photo[0]!, description: { ...photo[0]!.description!, description: 'a full view of the hedge' } },
      ];
      const { file, onReady } = await run('Please remove the oak by the hedge, NG2 6AB', 'remove oak', {
        media: other,
        reply: 'Could you send a photo of the whole tree?',
      });
      expect(file.stage).not.toBe('ready');
      expect(onReady).not.toHaveBeenCalled();
      expect(file.held).toEqual([]);
    });

    // Intent: K9, "cut back the branches of my oak" is work on the oak, so a whole hedge is not its photo.
    it('asks for the whole oak when the customer names it by the branches to cut back', async () => {
      const hedge = [
        { ...photo[0]!, description: { ...photo[0]!.description!, description: 'a full view of the hedge' } },
      ];
      const wrong = await run('Please cut back the branches of my oak, NG2 6AB', 'cut back oak branches', {
        media: hedge,
        reply: 'Could you send a photo of the whole tree?',
      });
      expect(wrong.file.held).toEqual([]);
      expect(wrong.onReady).not.toHaveBeenCalled();
      expect(wrong.door.gate.sent.map((m) => m.body).join('\n')).toContain('photo of the whole tree');
      const oak = [
        {
          ...photo[0]!,
          description: { ...photo[0]!.description!, description: 'the whole oak from the base to the top' },
        },
      ];
      const right = await run('Please cut back the branches of my oak, NG2 6AB', 'cut back oak branches', {
        media: oak,
      });
      expect(right.file.held.filter((h) => h.reason.startsWith('tree_work_priced_by_hand'))).toHaveLength(1);
    });

    // Intent: K9, "remove the trunk of my oak" is work on the oak, so a whole hedge is not its photo.
    it('asks for the whole oak when the customer names it by its trunk', async () => {
      const hedge = [
        { ...photo[0]!, description: { ...photo[0]!.description!, description: 'a full view of the hedge' } },
      ];
      const wrong = await run('Tree work: remove the trunk of my oak, NG2 6AB', 'remove oak trunk', {
        media: hedge,
        reply: 'Could you send a photo of the whole tree?',
      });
      expect(wrong.file.held).toEqual([]);
      expect(wrong.onReady).not.toHaveBeenCalled();
      expect(wrong.door.gate.sent.map((m) => m.body).join('\n')).toContain('photo of the whole tree');
      const oak = [
        {
          ...photo[0]!,
          description: { ...photo[0]!.description!, description: 'the whole oak from the base to the top' },
        },
      ];
      const right = await run('Tree work: remove the trunk of my oak, NG2 6AB', 'remove oak trunk', {
        media: oak,
      });
      expect(right.file.held.filter((h) => h.reason.startsWith('tree_work_priced_by_hand'))).toHaveLength(1);
    });

    // Intent: K9, a plain WhatsApp request to remove the trunk of a named tree is tree removal: it reaches Ben's hold with no draft, once the whole oak is shown.
    it('holds an unmarked request to remove the trunk of a named tree once the oak is shown whole', async () => {
      const oak = [
        {
          ...photo[0]!,
          description: { ...photo[0]!.description!, description: 'the whole oak from the base to the top' },
        },
      ];
      const right = await run('Please remove the trunk of my oak, NG2 6AB', 'remove oak trunk', {
        media: oak,
      });
      expect(right.onReady).not.toHaveBeenCalled();
      expect(right.file.held.filter((h) => h.reason.startsWith('tree_work_priced_by_hand'))).toHaveLength(1);
      expect(noticesIn(right.door)).toHaveLength(1);
    });

    it('counts a whole oak as the oak the customer wants removed beside a hedge', async () => {
      const other = [
        {
          ...photo[0]!,
          description: { ...photo[0]!.description!, description: 'the whole oak from the base to the top' },
        },
      ];
      const { file, onReady } = await run('Please remove the oak by the hedge, NG2 6AB', 'remove oak', {
        media: other,
      });
      expect(onReady).not.toHaveBeenCalled();
      expect(file.held.filter((h) => h.reason.startsWith('tree_work_priced_by_hand'))).toHaveLength(1);
    });

    it('counts a photo of the whole stump the customer wants ground out', async () => {
      const other = [
        {
          ...photo[0]!,
          description: {
            ...photo[0]!.description!,
            description: 'the whole stump of the old ash in the lawn',
          },
        },
      ];
      const { file, onReady } = await run(
        'Please grind out the old stump at the back, NG2 6AB',
        'grind stump',
        {
          media: other,
        },
      );
      expect(onReady).not.toHaveBeenCalled();
      expect(file.held.filter((h) => h.reason.startsWith('tree_work_priced_by_hand'))).toHaveLength(1);
    });

    it('sends the tree notice on the next turn when the first could not go', async () => {
      const first = await run(
        'Can you take down the large sycamore tree at the back? NG2 6AB',
        'remove sycamore',
        {
          refuse: 'window_closed',
          extra: [
            { tools: [{ name: 'send_message', input: { text: 'Thanks for that.', template: null } }] },
            final(),
          ],
        },
      );
      expect(noticesIn(first.door)).toHaveLength(0);
      first.door.gate.refuseWith = null;
      await first.door.message({ from: DRAMA_PHONE, text: 'Any news?' });
      expect(noticesIn(first.door)).toHaveLength(1);
    });

    it('tells a tenant the price goes to their landlord, never to them', async () => {
      const { door } = await run(
        'Can you take down the large sycamore tree at the back? NG2 6AB',
        'remove sycamore',
        {
          over: { enrich: (_file, c) => ({ ...c, tenantRepair: { priceSentToLandlord: true } }) },
        },
      );
      expect(noticesIn(door)[0]!.body).toContain(TREE_WORK_LANDLORD_LINE);
      expect(noticesIn(door)[0]!.body).not.toContain(TREE_WORK_LINE);
    });

    /** Intent: K9, a tenant's tree repair is the landlord's to pay for, so the tenant is asked for their days and told who gets the price. */
    it('asks a tenant for their days and names the landlord as the price’s recipient', async () => {
      const { door } = await run(
        'Can you take down the large sycamore tree at the back? NG2 6AB',
        'remove sycamore',
        {
          over: {
            enrich: (_file, c) => ({ ...c, tenantRepair: { priceSentToLandlord: false } }),
          },
        },
      );
      const said = noticesIn(door)[0]!.body;
      expect(said).toContain(TREE_WORK_LANDLORD_DAYS_LINE);
      expect(said).toContain('Which days are you in');
      expect(said).not.toContain(TREE_WORK_LINE);
    });

    /** Intent: K9, a tenant's tree repair names the landlord on the turn that proves the address, before the one notice is spent. */
    it('names the landlord from the payer the port reads, not only from a case already marked as a tenant’s repair', async () => {
      const { door } = await run(
        'Can you take down the large sycamore tree at the back? NG2 6AB',
        'remove sycamore',
        {
          over: {
            ports: () => ({
              knowledge: () => [],
              tenantsRepair: async () => true,
            }),
          },
        },
      );
      const said = noticesIn(door)[0]!.body;
      expect(said).toContain(TREE_WORK_LANDLORD_DAYS_LINE);
      expect(said).not.toContain(TREE_WORK_LINE);
    });

    /** Intent: K9, a tenant of several homes who has not shown which one is told neither payer: they are asked which home, and the notice is still to come. */
    it('asks which home when the payer is not yet known, and keeps the notice for the turn that knows', async () => {
      const { door } = await run(
        'Can you take down the large sycamore tree at the back? NG2 6AB',
        'remove sycamore',
        {
          over: {
            ports: () => ({
              knowledge: () => [],
              tenantsRepair: async () => false,
              homeUnproven: async () => true,
            }),
          },
        },
      );
      expect(noticesIn(door)).toHaveLength(0);
      expect(door.gate.sent.map((m) => m.body).join('\n')).toContain(TREE_WORK_WHICH_HOME_LINE);
    });

    /** Intent: K9, a repair already handed to the landlord whose home is then unnamed by a correction asks which home again, never its days or the landlord as recipient. */
    it('asks which home again when a handed-over repair’s home is no longer named', async () => {
      const { door } = await run(
        'Can you take down the large sycamore tree at the back? NG2 6AB',
        'remove sycamore',
        {
          over: {
            enrich: (_file, c) => ({ ...c, tenantRepair: { priceSentToLandlord: false } }),
            ports: () => ({
              knowledge: () => [],
              tenantsRepair: async () => true,
              homeUnproven: async () => true,
            }),
          },
        },
      );
      expect(noticesIn(door)).toHaveLength(0);
      const said = door.gate.sent.map((m) => m.body).join('\n');
      expect(said).toContain(TREE_WORK_WHICH_HOME_LINE);
      expect(said).not.toContain(TREE_WORK_LANDLORD_DAYS_LINE);
    });

    /** Intent: K9, a days question the agent staged before the payer was checked waits for the home. */
    it('keeps staged days and landlord wording out of the which-home reply', async () => {
      const { door } = await run(
        'Can you take down the large sycamore tree at the back? NG2 6AB',
        'remove sycamore',
        {
          reply: 'Thanks for the photos. Your landlord will hear from us about the days you are in.',
          over: {
            ports: () => ({
              knowledge: () => [],
              tenantsRepair: async () => true,
              homeUnproven: async () => true,
            }),
          },
        },
      );
      const said = door.gate.sent.map((m) => m.body).join('\n');
      expect(said).toContain('Thanks for the photos.');
      expect(said).toContain(TREE_WORK_WHICH_HOME_LINE);
      expect(said).not.toMatch(/which days|landlord/i);
    });

    /** Intent: K9, a repair the agent staged landlord wording for, corrected to the requester's own address, says nothing of a landlord or days. */
    it.each([
      ['on the correction turn', true],
      ['on a later turn', false],
    ])('drops staged landlord wording %s once the address is the requester’s own', async (_when, cached) => {
      const { door } = await run(
        'Can you take down the large sycamore tree at the back? NG2 6AB',
        'remove sycamore',
        {
          reply: 'Thanks for the photos. Your landlord will hear from us about the days you are in.',
          over: {
            ...(cached
              ? ({
                  enrich: (_file, c) => ({ ...c, tenantRepair: { priceSentToLandlord: false } }),
                } satisfies Partial<LeadDeskDeps>)
              : {}),
            ports: () => ({
              knowledge: () => [],
              tenantsRepair: async () => false,
              homeUnproven: async () => false,
            }),
          },
        },
      );
      const said = door.gate.sent.map((m) => m.body).join('\n');
      expect(said).toContain(TREE_WORK_LINE);
      expect(said).not.toMatch(/landlord|which days|days you are in/i);
    });

    /** Intent: K9, ordinary access scoping stays: a later self-paid reply keeps the access sentence and drops only the stale landlord and days wording. */
    it('keeps an access sentence while dropping stale landlord wording on a self-paid reply', async () => {
      const { door } = await run(
        'Can you take down the large sycamore tree at the back? NG2 6AB',
        'remove sycamore',
        {
          reply:
            'The side gate is available for access. Your landlord will hear from us about the days you are in.',
          over: {
            ports: () => ({
              knowledge: () => [],
              tenantsRepair: async () => false,
              homeUnproven: async () => false,
            }),
          },
        },
      );
      const said = door.gate.sent.map((m) => m.body).join('\n');
      expect(said).toContain('The side gate is available for access.');
      expect(said).not.toMatch(/landlord|days you are in/i);
    });

    /** Intent: K9, ordinary access scoping stays on the next turn: an acknowledgement of the driveway's availability is not a request for the tenant's days. */
    it('keeps a later access acknowledgement that names availability', async () => {
      const first = await run(
        'Can you take down the large sycamore tree at the back? NG2 6AB',
        'remove sycamore',
        {
          over: {
            ports: () => ({
              knowledge: () => [],
              tenantsRepair: async () => false,
              homeUnproven: async () => false,
            }),
          },
          extra: [
            {
              tools: [
                {
                  name: 'send_message',
                  input: {
                    text: 'Thanks for confirming the availability of the shared driveway.',
                    template: null,
                  },
                },
              ],
            },
            final(),
          ],
        },
      );
      await first.door.message({ from: DRAMA_PHONE, text: 'The driveway is shared with next door' });
      expect(noticesIn(first.door)).toHaveLength(1);
      expect(first.door.gate.sent.map((m) => m.body).join('\n')).toContain(
        'Thanks for confirming the availability of the shared driveway.',
      );
    });

    it('prices a low hedge trim and work beside a tree as before', async () => {
      for (const [text, job] of [
        ['Please trim my front hedge, NG2 6AB', 'trim front hedge'],
        ['Please replace the fence panel next to the tree, NG2 6AB', 'replace fence panel'],
      ] as const) {
        const { file, onReady } = await run(text, job, { media: [], ordinary: true });
        expect(onReady).toHaveBeenCalledTimes(1);
        expect(file.held).toEqual([]);
      }
    });

    it('gives a tree leaning on the house the safety line before anything about the tree', async () => {
      const text = 'The tree is leaning on the house after the wind, can you take down the tree? NG2 6AB';
      expect(safetyEmergencyIn(text)?.kind).toBe('structural');
      expect(treeWorkMatch(text)).not.toBeNull();
      const { file, door, onReady } = await run(text, 'remove tree');
      expect(door.gate.sent[0]!.body).toContain(SAFETY_LINES.structural);
      // The emergency path answers first and offers Ben's call; the tree hold waits for the turn that scopes it.
      expect(noticesIn(door)).toHaveLength(0);
      expect(onReady).not.toHaveBeenCalled();
      expect(file.held.map((h) => h.reason)).toEqual([expect.stringMatching(/^emergency \(structural\)/)]);
    });
  });

  it('puts an escalation on Ben’s list and still sends the acknowledgement', async () => {
    const { door } = leadDoor([
      {
        tools: [
          {
            name: 'escalate',
            input: { target: 'ben', reason: 'complaint', note: 'unhappy with a past visit' },
          },
          {
            name: 'send_message',
            input: { text: 'Sorry to hear that. Ben will pick this up.', template: null },
          },
        ],
      },
      final(),
    ]);
    const { file, result } = await door.message({
      from: DRAMA_PHONE,
      text: 'Your man left a mess last week',
    });
    expect(result.delivered).toBe(true);
    expect(file.held).toHaveLength(1);
    expect(file.held[0]!.reason).toMatch(/to ben, complaint/);
    expect(file.held[0]!.onTop).toBe(true);
  });

  // The founder's decision of 18 Nov 2026: one card a matter. A legal matter already on Ben's desk is not raised again when
  // the lead agent hands it over on a later turn.
  it('does not raise a second card for a matter already on Ben’s desk', async () => {
    const legal = {
      tools: [
        {
          name: 'escalate',
          input: { target: 'ben', reason: 'legal', note: 'asks about their rights over the damage' },
        },
        { name: 'send_message', input: { text: 'Thanks, we are looking at it.', template: null } },
      ],
    };
    const { door } = leadDoor([legal, final(), legal, final()]);
    const first = await door.message({ from: DRAMA_PHONE, text: 'What are my rights over the damage?' });
    expect(first.file.held.map((item) => item.reason)).toEqual([
      'to ben, legal: asks about their rights over the damage',
    ]);
    const incoming = { ...first.turn, id: 'legal-again', body: 'And can I claim for it?' };
    appendTurn(first.file, incoming);
    await door.desk.handleTurn(first.file, incoming);
    expect(first.file.held.map((item) => item.reason)).toEqual([
      'to ben, legal: asks about their rights over the damage',
    ]);
  });

  it('answers a yes said in chat about a sent quote without holding anything for Ben (the founder’s decision of 18 Nov 2026)', async () => {
    const { door } = leadDoor(
      [
        {
          tools: [
            { name: 'record_response', input: { line_ids: ['l1'], response: 'accept' } },
            {
              name: 'send_message',
              input: { text: 'Great, you can accept it on the quote link.', template: null },
            },
          ],
        },
        final(),
      ],
      { enrich: (_file, c) => ({ ...c, quote: { ref: 'q1', status: 'sent' } }) },
    );
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'Yes go ahead with that' });
    expect(result.delivered).toBe(true);
    expect(file.held).toEqual([]);
  });

  it.each([
    ["I'm furious, your man damaged my wall", DEFAULT_FIXED_LINES.complaint],
    ["I'm desperate, I want my deposit back", DEFAULT_FIXED_LINES.refund],
  ])('uses the fixed line once while the angry or distressed case is open: %s', async (body, line) => {
    const { door } = leadDoor([]);
    const first = await door.message({ from: DRAMA_PHONE, text: 'Hello' });
    const incoming = { ...first.turn, id: 'angry-first', body };
    appendTurn(first.file, incoming);
    const before = door.gate.sent.length;
    const result = await door.desk.handleTurn(first.file, incoming);
    expect(result.decision).toBe('hold');
    expect(result.delivered).toBe(true);
    expect(door.gate.sent.at(-1)!.body).toBe(line);
    const repeat = { ...incoming, id: 'angry-repeat' };
    appendTurn(first.file, repeat);
    const repeated = await door.desk.handleTurn(first.file, repeat);
    expect(repeated.decision).toBe('hold');
    expect(repeated.delivered).toBe(false);
    expect(door.gate.sent).toHaveLength(before + 1);
  });

  it.each([
    "I'm furious with my landlord; can you fit a shelf?",
    "I'm fed up with my landlord; can you fit a shelf?",
    "I'm fed up with my neighbour; can you fit a shelf?",
  ])('continues scoping external or untargeted anger with a note for Ben: %s', async (text) => {
    const { door } = leadDoor([
      { tools: [{ name: 'send_message', input: { text: 'How long is the shelf?', template: null } }] },
      final(),
    ]);
    const { file, result } = await door.message({ from: DRAMA_PHONE, text });
    expect(result.delivered).toBe(true);
    expect(door.gate.sent.at(-1)!.body).toContain('How long is the shelf?');
    expect(file.held.some((item) => item.reason.includes('to ben, anger:'))).toBe(true);
    expect(file.held.some((item) => item.reason.startsWith('router_escalation:'))).toBe(false);
  });
  it.each([
    "I'm furious with your service",
    "I'm fed up with you",
    "I'm disgusted with you",
    "I'm fed up with chasing you",
    "I'm fed up with waiting for you",
    "I'm furious; can you fit a shelf?",
  ])('pauses anger directed at Handy with the complaint line: %s', async (text) => {
    const { door } = leadDoor([]);
    const { file, result } = await door.message({ from: DRAMA_PHONE, text });
    expect(result.decision).toBe('hold');
    expect(door.gate.sent.at(-1)!.body).toBe(DEFAULT_FIXED_LINES.complaint);
    expect(file.held.some((item) => item.reason.startsWith('router_escalation: complaint'))).toBe(true);
  });

  it('puts stress in the customer’s words on Ben’s list beside the reply, when the agent did not (ruling 238)', async () => {
    const { door } = leadDoor([
      {
        tools: [
          {
            name: 'send_message',
            input: { text: 'Sorry, that sounds stressful. What needs fixing?', template: null },
          },
        ],
      },
      final(),
    ]);
    const { file, result } = await door.message({
      from: DRAMA_PHONE,
      text: "Please I really need this sorted, my landlord's inspecting Monday and I'm panicking",
    });
    expect(result.delivered).toBe(true);
    expect(file.held.map((item) => item.reason)).toEqual([expect.stringMatching(/to ben, stress/)]);
    expect(door.gate.sent.at(-1)!.body).toContain('What needs fixing?');
  });

  it('does not infer an empty picker from a two-week diary search (golden conversation 143)', async () => {
    const { door } = leadDoor(
      [
        {
          tools: [
            { name: 'propose_slots', input: { within: 'two_weeks' } },
            {
              name: 'send_message',
              input: {
                text: "Sorry, nothing's showing on the link just yet. We won't guess at a time.",
                template: null,
              },
            },
          ],
        },
        final(),
      ],
      {
        ports: () => ({
          knowledge: () => [],
          proposeSlots: async () => [],
          gate: () => ({ pass: true, missing: [] }),
        }),
      },
    );
    const { file: opened } = openConversation({
      text: 'Please fix my tap',
      personId: door.personOf(DRAMA_PHONE),
      at: '2026-10-20T09:30:00Z',
    });
    opened.stage = 'quoted';
    opened.job.quoteRef = 'quote-no-dates';
    door.store.put(opened);
    const { file, result } = await door.message({
      from: DRAMA_PHONE,
      text: 'When could you come and do it?',
    });
    expect(result.delivered).toBe(true);
    expect(file.held.map((item) => item.reason)).toEqual([]);
  });

  // The captain unticked "No handyman fits the job, or no day to book" as a reason to hold for Ben.
  it.each(['empty', 'available'] as const)(
    'holds nothing for Ben when read_quote reads the picker, with or without a day: %s (golden conversation 143)',
    async (availability) => {
      const { door } = leadDoor(
        [
          {
            tools: [
              { name: 'read_quote', input: { quote_ref: null } },
              {
                name: 'send_message',
                input: {
                  text: "We haven't got a day showing on the link for you just yet, sorry. Leave it with us.",
                  template: null,
                },
              },
            ],
          },
          final(),
        ],
        {
          ports: () => ({
            knowledge: () => [],
            readQuote: async (ref) => ({
              ...(availability === 'empty' ? { picker: 'no_days' as const } : {}),
              ref,
              status: 'sent',
              lines: [{ id: 'l1', label: 'Replace kitchen tap', pence: 14500, status: 'unanswered' }],
              totalPence: 14500,
              depositPence: 4350,
              link: 'https://quotes.invalid/q/no-dates',
            }),
            proposeSlots: async () =>
              availability === 'empty' ? [] : [{ date: '2026-10-28', reason: null }],
            gate: () => ({ pass: true, missing: [] }),
          }),
        },
      );
      const { file: opened } = openConversation({
        text: 'Please fix my tap',
        personId: door.personOf(DRAMA_PHONE),
        at: '2026-10-20T09:30:00Z',
      });
      opened.stage = 'quoted';
      opened.job.quoteRef = 'quote-no-dates';
      door.store.put(opened);
      const { file, result } = await door.message({
        from: DRAMA_PHONE,
        text: 'When could you come and do it?',
      });
      expect(result.delivered).toBe(true);
      expect(file.held.map((item) => item.reason)).toEqual([]);
    },
  );

  it.each(['empty', 'available', 'partial'] as const)(
    'does not infer an empty picker from partial diary searches: %s',
    async (availability) => {
      const { door } = leadDoor(
        [
          {
            tools: [
              { name: 'propose_slots', input: { within: 'this_week' } },
              ...(availability === 'partial'
                ? []
                : [{ name: 'propose_slots', input: { within: 'next_week' } }]),
              {
                name: 'send_message',
                input: {
                  text: "Sorry, nothing's showing on the link just yet. We won't guess at a time.",
                  template: null,
                },
              },
            ],
          },
          final(),
        ],
        {
          ports: () => ({
            knowledge: () => [],
            proposeSlots: async ({ within }) =>
              availability === 'available' && within === 'next_week'
                ? [{ date: '2026-10-28', reason: null }]
                : [],
            gate: () => ({ pass: true, missing: [] }),
          }),
        },
      );
      const { file: opened } = openConversation({
        text: 'Please fix my tap',
        personId: door.personOf(DRAMA_PHONE),
        at: '2026-10-20T09:30:00Z',
      });
      opened.stage = 'quoted';
      opened.job.quoteRef = 'quote-no-dates';
      door.store.put(opened);
      const { file, result } = await door.message({
        from: DRAMA_PHONE,
        text: 'When could you come and do it?',
      });
      expect(result.delivered).toBe(true);
      expect(file.held.map((item) => item.reason)).toEqual([]);
    },
  );

  it('holds a turn whose model failed and sends nothing', async () => {
    const { door, decisions } = leadDoor([
      { tools: [{ name: 'send_message', input: { text: 'Thanks.', template: null } }] },
      { error: 'overloaded' },
    ]);
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'Tap is dripping' });
    expect(result.delivered).toBe(false);
    expect(result.decision).toBe('hold');
    expect(door.gate.sent).toHaveLength(0);
    expect(file.held[0]!.reason).toMatch(/turn failed \(overloaded\)/);
    expect(decisions[0]?.map((d) => d.action)).toEqual(['turn.failed']);
  });

  it('holds an unsent reply when its send tool was refused', async () => {
    const { door } = leadDoor([
      { tools: [{ name: 'send_message', input: { text: 'We can come tomorrow at 9am.', template: null } }] },
      final(),
    ]);
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'When can you come?' });
    expect(result.delivered).toBe(false);
    expect(file.held.some((h) => h.reason.includes('lead reply was refused'))).toBe(true);
  });

  // The owner's approved plan: a refused reply is rewritten once with the reason, and only a second
  // refusal holds it.
  const say = (text: string) => ({ tools: [{ name: 'send_message', input: { text, template: null } }] });
  /** The gate turns down the first `times` replies for their words. */
  const refusingFirst = (door: StubDoor, times: number) => {
    const send = door.gate.send.bind(door.gate);
    vi.spyOn(door.gate, 'send').mockImplementation(async (message) => {
      door.gate.refuseWith = times-- > 0 ? 'personal_contact' : null;
      return send(message);
    });
  };

  // HAO-828 (9 Dec 2026): every send in the turn was refused and the turn was held without the rewrite
  // a staged reply gets. The rewrite now runs once on the last refused draft.
  it('rewrites once when every send was refused, and sends that reply with nothing held', async () => {
    const { door } = leadDoor([
      say('We can come tomorrow at 9am.'),
      final(),
      // Told once that nothing was sent, the model closes again with nothing staged.
      final(),
      // The rewrite, told the refusal, writes a reply the tool takes.
      say('Is it the hot tap or the cold one?'),
      final(),
    ]);
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'My tap drips' });
    expect(result.delivered).toBe(true);
    expect(door.gate.sent.map((sent) => sent.body)).toEqual(['Is it the hot tap or the cold one?']);
    expect(file.held).toEqual([]);
  });

  it('holds only after the one rewrite is refused too, and runs no second rewrite', async () => {
    const { door } = leadDoor([
      say('We can come tomorrow at 9am.'),
      final(),
      // The model's closing answer is told once that nothing was sent; it tries again and is refused.
      say('We can come tomorrow at 10am.'),
      final('silent'),
      // The one rewrite is refused too.
      say('We can come tomorrow at 11am.'),
      final('silent'),
      say('We can come tomorrow at noon.'),
      final('silent'),
      // A second rewrite would send this.
      say('Is it the hot tap or the cold one?'),
      final(),
    ]);
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'My tap drips' });
    expect(result.delivered).toBe(false);
    expect(door.gate.sent).toHaveLength(0);
    expect(file.held.filter((h) => h.reason.includes('lead reply was refused'))).toHaveLength(1);
  });

  it('gives a reply its send tool refused one more try, then holds it', async () => {
    const { door } = leadDoor([
      say('We can come tomorrow at 9am.'),
      final(),
      // Told once that its reply was refused; it closes again with nothing staged, and the one
      // rewrite before the hold stays silent.
      final(),
      final(),
      final('silent'),
      // A third try would send this.
      say('Is it the hot tap or the cold one?'),
      final(),
    ]);
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'My tap drips' });
    expect(result.delivered).toBe(false);
    expect(file.held.some((h) => h.reason.includes('lead reply was refused'))).toBe(true);
    expect(door.gate.sent).toHaveLength(0);
  });

  it('writes a reply the send check refused once more, and sends that one with nothing held', async () => {
    const { door } = leadDoor([
      say('Is it a mixer tap?'),
      final(),
      say('Is it the hot tap or the cold one?'),
      final(),
    ]);
    refusingFirst(door, 1);
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'My tap drips' });
    expect(result.delivered).toBe(true);
    expect(door.gate.sent.map((sent) => sent.body)).toEqual(['Is it the hot tap or the cold one?']);
    expect(file.held).toEqual([]);
  });

  it('holds the reply when the rewrite is refused too', async () => {
    const { door } = leadDoor([
      say('Is it a mixer tap?'),
      final(),
      say('Is it the hot tap or the cold one?'),
      final(),
      // A second rewrite would send this.
      say('Which tap is it?'),
      final(),
    ]);
    refusingFirst(door, 2);
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'My tap drips' });
    expect(result.delivered).toBe(false);
    expect(door.gate.sent).toHaveLength(0);
    expect(file.held.filter((h) => h.reason.includes("lead agent's reply was not sent"))).toHaveLength(1);
  });

  it('lets the rewrite only read and reply, so it hands nothing to Ben unseen', async () => {
    const { door } = leadDoor([
      say('Is it a mixer tap?'),
      final(),
      {
        tools: [
          { name: 'escalate', input: { target: 'ben', reason: 'complaint', note: 'The send was refused' } },
          { name: 'send_message', input: { text: 'Is it the hot tap or the cold one?', template: null } },
        ],
      },
      final(),
    ]);
    refusingFirst(door, 1);
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'My tap drips' });
    expect(result.delivered).toBe(true);
    expect(file.held).toEqual([]);
  });

  it('does not charge a historical call invitation to the scoping budget', async () => {
    const configs = stateConfigMap();
    const { door } = leadDoor(
      [
        {
          tools: [
            { name: 'offer_call', input: { when: 'now' } },
            { name: 'send_message', input: { text: 'Fancy a quick call?', template: null } },
          ],
        },
        final(),
        // Told once that its reply was refused; it closes again, and the turn ends unsent.
        final(),
        // The rewrite before the hold stays silent too.
        final('silent'),
        { tools: [{ name: 'send_message', input: { text: 'Is it a mixer tap?', template: null } }] },
        final(),
      ],
      { config: (state) => ({ ...configs.get(state)!, questionBudget: 1 }) },
    );
    await door.message({ from: DRAMA_PHONE, text: 'My tap drips' });
    const second = await door.message({ from: DRAMA_PHONE, text: 'No thanks, text only please' });
    expect(second.received).toEqual(['Is it a mixer tap?']);
  });

  it("keeps the bench's two small jobs on one case, with no Ben card, no mechanics and one call offer", async () => {
    // The captain's bench, 22 Oct 2026, replayed with the model's own moves scripted: it opened the
    // picture as a separate job, asked the facts file whether we do toilet seats and told the
    // customer "I've opened the picture hanging as a separate job, and Ben will confirm whether we
    // can do the toilet seat. Fancy a quick call?". Each of those is refused in code now.
    const openCase = vi.fn(async () => {});
    const send = (text: string) => ({ name: 'send_message', input: { text, template: null } });
    const benchReply =
      "Thanks for that. I've opened the picture hanging as a separate job, and Ben will confirm whether we can do the toilet seat. Fancy a quick call?";
    const { door } = leadDoor(
      [
        {
          tools: [send("Yes, we can get your jobs quoted. What's the first job you need doing?")],
        },
        final(),
        // The bench turn, as the model played it.
        {
          tools: [
            { name: 'business_facts', input: { topic: 'services' } },
            { name: 'flag_human', input: { reason: 'new_job', note: 'Hang a picture on the wall' } },
            { name: 'offer_call', input: { when: 'now' } },
            send(benchReply),
          ],
        },
        // Every refusal is read, and the turn is played again on one case.
        {
          tools: [
            {
              name: 'update_brief',
              input: {
                category: 'odd_jobs',
                fields: [
                  {
                    key: 'job_type',
                    value: 'replace toilet seat; hang picture',
                    confidence: 0.9,
                    evidence_message: 3,
                  },
                ],
              },
            },
            send(
              'Happy to do both on one visit. Have you got the new toilet seat already?\n\nFancy a quick call?',
            ),
          ],
        },
        final(),
        // "I want them doing together please": the split and the second call offer are refused again,
        // and the seat is asked again as a reminder; the postcode waits until the jobs are scoped.
        {
          tools: [
            { name: 'flag_human', input: { reason: 'new_job', note: 'Hang a picture' } },
            { name: 'offer_call', input: { when: 'now' } },
            send(
              'Yes, both on one visit and one quote. Just checking, have you got the new toilet seat already?',
            ),
          ],
        },
        final(),
      ],
      { openCase },
    );
    await door.message({ from: DRAMA_PHONE, text: 'is it posible to get a quote for some jobs I have?' });
    const bench = await door.message({
      from: DRAMA_PHONE,
      text: "Ive got a toilet seat that needs change and a picture I want putting on the wall, it's hard to explain in writing",
    });
    const together = await door.message({ from: DRAMA_PHONE, text: 'I want them doing together please' });
    expect(bench.received).toEqual([
      'Happy to do both on one visit. Have you got the new toilet seat already?',
      'Fancy a quick call?',
    ]);
    expect(together.received).toEqual([
      'Yes, both on one visit and one quote. Just checking, have you got the new toilet seat already?',
    ]);
    const said = door.gate.sent.map((s) => s.body).join('\n');
    expect(said).not.toMatch(/separate job|opened|Ben will confirm|whether we can do/i);
    // Call first (ruling 266): the call is offered once in the conversation.
    expect(said.match(/Fancy a quick call\?/g)).toHaveLength(1);
    // One case, one job: nothing opened beside it and no card on Ben's list.
    expect(openCase).not.toHaveBeenCalled();
    const file = together.file;
    expect(file.held).toEqual([]);
    expect(
      leadCaseOf(file, file.turns.at(-1)!, file.parties[0]!, { now: new Date(), jobId: null }).brief,
    ).toMatchObject({
      category: 'odd_jobs',
      fields: { job_type: { value: 'replace toilet seat; hang picture' } },
    });
  });

  it("never promises the bench's quote while its own questions are open, and writes each fact once a turn", async () => {
    // The captain's bench rerun, 22 Oct 2026: on "I want them doing together please" the agent moved
    // the case on and said the quote would follow while "is that everything?" and "will you be
    // supplying the new toilet seat?" were unanswered; the case record took category four times and
    // job_type twice in the turn. The model's moves are scripted as it played them.
    const send = (text: string) => ({ name: 'send_message', input: { text, template: null } });
    const jobs = 'replace toilet seat; hang picture';
    const brief = {
      name: 'update_brief',
      input: {
        category: 'odd_jobs',
        settled_questions: ['q2.1', 'q4.1'],
        fields: [{ key: 'job_type', value: jobs, confidence: 0.9, evidence_message: 3 }],
      },
    };
    const reminder =
      'Yes, both together on one visit. Just checking, will you be supplying the new toilet seat?';
    const { door } = leadDoor(
      [
        { tools: [send('Hi, how can we help?')] },
        final(),
        {
          tools: [
            { name: 'offer_call', input: { when: 'now' } },
            send('Yes, we can quote them together. What jobs do you need doing? Fancy a quick call?'),
          ],
        },
        final(),
        {
          tools: [brief, send('Happy to do both on one visit. Will you be supplying the new toilet seat?')],
        },
        final(),
        // The bench turn, as the model played it.
        {
          tools: [
            brief,
            brief,
            { name: 'transition', input: { to_stage: 'ready' } },
            send("Lovely, we'll do them together on one visit and the quote will follow."),
          ],
        },
        // Both refusals are read: the open questions are asked again, as a reminder.
        { tools: [send(reminder)] },
        final(),
      ],
      {},
      () => false,
      {
        models: {
          // The extraction pass records the same job list the loop did.
          specialist: ({ user }) =>
            user.startsWith('Choose the job category')
              ? { category: /toilet seat/.test(user) ? 'odd_jobs' : null }
              : {
                  statements: [],
                  fields: {
                    postcode: null,
                    job_type: { value: jobs, basis: 'said', message: 3 },
                    customer_supplies_materials: null,
                  },
                  flags: [],
                  counts: [],
                  terms: [],
                },
        },
      },
    );
    await door.message({ from: DRAMA_PHONE, text: 'hi' });
    await door.message({
      from: DRAMA_PHONE,
      text: "is it posible to get a quote for some jobs I have? It's hard to explain in writing",
    });
    const listed = await door.message({
      from: DRAMA_PHONE,
      text: "Ive got a toilet seat that needs change and a picture I want putting on the wall, it's hard to explain in writing",
    });
    const before = listed.file.facts.length;
    const together = await door.message({ from: DRAMA_PHONE, text: 'I want them doing together please' });
    expect(together.received).toEqual([reminder]);
    const said = door.gate.sent.map((s) => s.body).join('\n');
    expect(said).not.toMatch(/quote will follow/i);
    expect(together.file.stage).not.toBe('ready');
    // One fact a key and value on the turn: three brief updates (two the loop's, one the extraction's).
    const written = together.file.facts.slice(before).map((f) => f.key);
    expect(written.filter((key) => key === 'category')).toHaveLength(1);
    expect(written.filter((key) => key === 'job_type')).toHaveLength(1);
  });

  it('asks the shelves supply question again only as a reminder (the bench, steps 2 to 4)', async () => {
    // Step 2 asked who supplies the shelves; step 3 answered something else; at step 4 the agent
    // asked it again in new words as if it were new. That is refused now, and the reminder goes.
    const send = (text: string) => ({ name: 'send_message', input: { text, template: null } });
    const asNew = 'Have you already got the shelves, or would you like us to provide them?';
    const reminder = `Thanks. Just checking, ${asNew.charAt(0).toLowerCase()}${asNew.slice(1)}`;
    const { door, decisions } = leadDoor([
      {
        tools: [
          {
            name: 'update_brief',
            input: {
              category: 'shelving',
              fields: [
                { key: 'job_type', value: 'fit shelves', confidence: 0.95, evidence_message: 1 },
                { key: 'shelf_count', value: 3, confidence: 0.95, evidence_message: 1 },
              ],
            },
          },
          send('Happy to help with the shelves. Will you be supplying the shelves?'),
        ],
      },
      final(),
      // Step 4 as the bench played it: the same question in new words.
      { tools: [send(`Thanks. ${asNew}`)] },
      { tools: [send(reminder)] },
      final(),
    ]);
    const step2 = await door.message({
      from: DRAMA_PHONE,
      text: 'Can you put up 3 shelves in my living room?',
    });
    expect(step2.received).toEqual(['Happy to help with the shelves. Will you be supplying the shelves?']);
    const step4 = await door.message({
      from: DRAMA_PHONE,
      text: 'They are going in the alcove by the fireplace',
    });
    expect(step4.received).toEqual([reminder]);
    expect(step4.file.held).toEqual([]);
    const refused = decisions
      .flat()
      .filter((d) => d.action === 'turn.replied')
      .at(-1)!;
    expect(refused.arguments).toMatchObject({ refused: 1 });
  });

  it('records missing config before holding the turn', async () => {
    const { door, decisions } = leadDoor([], { config: () => null });
    const { result } = await door.message({ from: DRAMA_PHONE, text: 'Tap drips' });
    expect(result.delivered).toBe(false);
    expect(decisions[0]?.map((d) => d.action)).toEqual(['turn.missing_config']);
  });

  it('fails the turn when decision persistence fails, before sending', async () => {
    const { door } = leadDoor(
      [{ tools: [{ name: 'send_message', input: { text: 'Thanks.', template: null } }] }, final()],
      {
        recordDecisions: async () => {
          throw new Error('decision store unavailable');
        },
      },
    );
    await expect(door.message({ from: DRAMA_PHONE, text: 'Tap drips' })).rejects.toThrow(
      'decision store unavailable',
    );
    expect(door.gate.sent).toHaveLength(0);
  });

  it('answers however many replies the customer has had today: there is no daily cap', async () => {
    const { door, decisions } = leadDoor(
      [
        {
          tools: [
            { name: 'send_message', input: { text: 'Lovely, what is the tap doing?', template: null } },
          ],
        },
        final(),
      ],
      { enrich: (_file, c) => ({ ...c, repliesToday: 40 }) },
    );
    const { file, received } = await door.message({
      from: DRAMA_PHONE,
      text: 'My kitchen tap needs looking at',
    });
    expect(received).toEqual(['Lovely, what is the tap doing?']);
    expect(file.held.some((item) => item.reason.startsWith('runaway guard:'))).toBe(false);
    expect(decisions.flat().map((d) => d.action)).not.toContain('turn.runaway_guard');
  });

  it('trips the runaway guard on an auto-responder: one holding line, a card for Ben, then nothing for the loop', async () => {
    const { door, decisions } = leadDoor([]);
    const auto = 'This is an automated reply. I am out of the office until Monday.';
    const first = await door.message({ from: DRAMA_PHONE, text: auto });
    expect(first.received).toEqual([DEFAULT_FIXED_LINES.escalation_ack]);
    expect(first.file.held.filter((item) => item.reason.startsWith('runaway guard:'))).toHaveLength(1);
    expect(decisions.flat().map((d) => d.action)).toContain('turn.runaway_guard');
    expect(agentCalls(door).filter((c) => c.role === 'lead')).toEqual([]);
    const again = await door.message({ from: DRAMA_PHONE, text: auto });
    expect(again.received).toEqual([]);
    expect(again.file.held.filter((item) => item.reason.startsWith('runaway guard:'))).toHaveLength(1);
  });

  it('leaves the call offer unrecorded when its bubble did not go', async () => {
    // Ben is already on a call, so the customer's ask is the lead's to answer with an offer.
    const { door } = leadDoor(
      [
        {
          tools: [
            { name: 'offer_call', input: { when: 'now' } },
            { name: 'send_message', input: { text: 'No worries.\n\nFancy a quick call?', template: null } },
          ],
        },
        final(),
      ],
      {},
      () => false,
      {
        callOffer: {
          enabled: async () => null,
          times: { nowCanRing: async () => false },
          acts: {
            ringNow: async () => ({ ok: false, detail: 'busy' }),
          },
        },
      },
      { 'My tap drips. Can you give me a ring?': 'now' },
    );
    const delivered: string[] = [];
    const send = vi.spyOn(door.gate, 'send').mockImplementation(async (message) => {
      const bubbles = message.body.split('\n---\n');
      expect(bubbles).toEqual(['No worries.', 'Fancy a quick call?']);
      delivered.push(bubbles[0]!);
      return { outcome: 'failed', turnId: 'turn_partial_call_offer' };
    });
    const { file } = await door.message({
      from: DRAMA_PHONE,
      text: 'My tap drips. Can you give me a ring?',
    });
    expect(send).toHaveBeenCalledOnce();
    expect(delivered).toEqual(['No worries.']);
    expect(file.callOffer ?? null).toBeNull();
    expect(file.parties.every((party) => !party.callOffered)).toBe(true);
    expect(file.sends).toHaveLength(0);
    expect(file.turns.filter((turn) => turn.direction === 'outbound')).toHaveLength(0);
    expect(file.held.some((item) => item.reason.includes('reply was not sent'))).toBe(true);
  });

  it('records the offered call and rings through the existing acceptance handler', async () => {
    let running = false;
    const replied = vi.fn(async () => {
      running = false;
    });
    const started = vi.fn(async () => {
      running = true;
    });
    // Ben is on another call when they ask, so the lead offers it; he is free by their "now".
    let canRing = false;
    const { door, decisions } = leadDoor(
      [
        {
          tools: [
            { name: 'offer_call', input: { when: 'now' } },
            { name: 'send_message', input: { text: 'Fancy a quick call?', template: null } },
          ],
        },
        final(),
      ],
      { nudges: { sent: started, replied } },
      () => false,
      {
        callOffer: {
          enabled: async () => null,
          times: { nowCanRing: async () => canRing },
          acts: {
            ringNow: async () => ({ ok: true, bridgeId: 'bridge-test' }),
          },
        },
      },
      { 'My tap drips. Can you give me a ring?': 'now' },
    );
    const offered = await door.message({
      from: DRAMA_PHONE,
      text: 'My tap drips. Can you give me a ring?',
    });
    canRing = true;
    expect(offered.file.callOffer).toMatchObject({ state: 'offered', nowOffered: true });
    expect(started).toHaveBeenCalledOnce();
    const fromTurnId = offered.file.turns.findLast((t) => t.direction === 'outbound')!.id;
    expect(running).toBe(true);
    replied.mockClear();
    const accepted = await door.message({ from: DRAMA_PHONE, text: 'Now please' });
    expect(replied).toHaveBeenCalledOnce();
    expect(replied).toHaveBeenCalledWith(accepted.file);
    const sendsBefore = door.gate.sent.length;
    expect(running).toBe(false);
    if (running)
      await door.desk.nudge(accepted.file, {
        fromTurnId,
        nudge: 1,
        workingHoursOnly: false,
      });
    expect(door.gate.sent).toHaveLength(sendsBefore);
    expect(accepted.file.callOffer).toMatchObject({ state: 'taken', takenAs: 'now' });
    expect(accepted.received.join(' ')).toMatch(/grabbing someone for you/);
    expect(
      agentCalls(door)
        .map((c) => c.role)
        .sort(),
    ).toEqual(['lead', 'lead', 'specialist']);
    expect(decisions[1]?.map((d) => d.action)).toEqual(['turn.call_answer']);
  });

  it('keeps more work on the case while scoping, and opens a second case only once the job is done', async () => {
    const openCase = vi.fn<NonNullable<LeadDeskDeps['openCase']>>(async () => {});
    const { door } = leadDoor(
      [
        {
          tools: [
            {
              name: 'update_brief',
              input: {
                category: 'tap_replacement',
                fields: [{ key: 'tap_type', value: 'mixer', confidence: 1, evidence_message: 1 }],
              },
            },
            { name: 'flag_human', input: { reason: 'new_job', note: 'repair garden gate' } },
            {
              name: 'send_message',
              input: {
                text: 'Happy to do the gate on the same visit. Can you get under the sink?',
                template: null,
              },
            },
          ],
        },
        final(),
      ],
      { openCase },
    );
    const { file, result } = await door.message({
      from: DRAMA_PHONE,
      text: 'It is a mixer; I also have a garden gate to repair',
    });
    // Jobs are not split by trade (the captain, 22 Oct 2026): the gate stays on this case.
    expect(openCase).not.toHaveBeenCalled();
    expect(file.facts.some((f) => f.key === 'tap_type' && f.value === 'mixer')).toBe(true);
    expect(file.held).toHaveLength(0);
    expect(result.delivered).toBe(true);

    const opened = vi.fn<NonNullable<LeadDeskDeps['openCase']>>(async () => {});
    const { door: done } = leadDoor(
      [
        {
          tools: [
            { name: 'flag_human', input: { reason: 'new_job', note: 'repair garden gate' } },
            {
              name: 'send_message',
              input: { text: 'Glad the tap is sorted. Happy to help with the gate too.', template: null },
            },
          ],
        },
        final(),
      ],
      { openCase: opened, enrich: (_file, c) => ({ ...c, state: 'post_job' }) },
    );
    const after = await done.message({ from: DRAMA_PHONE, text: 'The tap is great. Can you do my gate?' });
    expect(opened).toHaveBeenCalledOnce();
    expect(opened.mock.calls[0]?.[2]).toBe('repair garden gate');
    expect(after.result.delivered).toBe(true);
  });

  it('calls no model while a person holds the thread', async () => {
    let held = false;
    const { door } = leadDoor(
      [{ tools: [{ name: 'send_message', input: { text: 'Thanks.', template: null } }] }, final()],
      {},
      () => held,
    );
    held = true;
    const { result } = await door.message({ from: DRAMA_PHONE, text: 'Hello?' });
    expect(result.delivered).toBe(false);
    expect(agentCalls(door)).toHaveLength(0);
    expect(door.gate.sent).toHaveLength(0);
  });

  const NOT_FOR_US = [
    {
      tools: [
        { name: 'transition', input: { to_stage: 'not_serviceable' } },
        {
          name: 'send_message',
          input: {
            text: 'Sorry, gas work needs a registered engineer, so it is not one for us.',
            template: null,
          },
        },
      ],
    },
    final(),
  ];

  it('closes a quiet case it turns away, with a note for Ben and nothing held', async () => {
    const transitionStage = vi.fn(async () => {});
    const notes: string[] = [];
    const { door } = leadDoor(
      NOT_FOR_US,
      { ports: () => ({ knowledge: () => [], transitionStage }) },
      () => false,
      {
        leadFlagCard: async (_file, turn) => void notes.push(turn.id),
      },
    );
    const { file, received } = await door.message({
      from: DRAMA_PHONE,
      text: 'Can you fit a new gas boiler?',
    });
    expect(notes).toHaveLength(1);
    expect(transitionStage).toHaveBeenCalledExactlyOnceWith('not_serviceable');
    expect(file.stage).toBe('done');
    expect(file.held).toEqual([]);
    expect(received.join(' ')).toContain('not one for us');
  });

  it('leaves a turned-away case open when the customer is stressed: the stress is Ben’s', async () => {
    const transitionStage = vi.fn(async () => {});
    const { door } = leadDoor(NOT_FOR_US, { ports: () => ({ knowledge: () => [], transitionStage }) });
    const { file } = await door.message({
      from: DRAMA_PHONE,
      text: "I'm panicking, the heating is off. Can you fit a new gas boiler?",
    });
    expect(transitionStage).not.toHaveBeenCalled();
    expect(file.stage).not.toBe('done');
    expect(file.held.map((h) => h.reason)).toEqual([expect.stringContaining('to ben, stress:')]);
  });

  it('keeps the proposal for Ben when the job cannot be moved', async () => {
    const { door } = leadDoor(NOT_FOR_US);
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'Can you fit a new gas boiler?' });
    expect(file.stage).not.toBe('done');
    expect(file.held.some((h) => /Ben approves it before the case closes/.test(h.reason))).toBe(true);
  });

  it('is quiet only while scoping, with nothing held and nothing handed to Ben on the turn', () => {
    const { file } = openConversation({ personId: 'p1', text: 'Can you fit a new gas boiler?' });
    const scoping = { state: 'chat_scoping', quote: null } as unknown as LeadCase;
    expect(quietToClose(file, scoping, [], 'Can you fit a new gas boiler?')).toBe(true);
    expect(quietToClose(file, scoping, [], "I'm panicking, can you fit a gas boiler?")).toBe(false);
    expect(quietToClose(file, scoping, [], 'This is an absolute disgrace')).toBe(false);
    // A quote, a booking or money: the case is past scoping.
    for (const state of ['ready', 'quoted', 'booked', 'post_job'] as const)
      expect(quietToClose(file, { ...scoping, state }, [], null)).toBe(false);
    expect(
      quietToClose(file, { ...scoping, quote: { ref: 'q1', status: 'draft' } } as LeadCase, [], null),
    ).toBe(false);
    // The turn hands Ben something of its own.
    expect(
      quietToClose(file, scoping, [{ kind: 'escalate', target: 'ben', reason: 'legal', note: 'x' }], null),
    ).toBe(false);
    // A flag is a note, not a matter of Ben's.
    expect(
      quietToClose(file, scoping, [{ kind: 'flag_human', reason: 'question_for_ben', note: 'x' }], null),
    ).toBe(true);
    // Something is already held for him on the case: a complaint, a refund, a safety item.
    const held = holdItem(file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'I want my money back',
      reason: 'router_escalation: complaint',
      missing: { kind: 'rule', name: 'router_escalation' },
    });
    expect(held.ok).toBe(true);
    expect(quietToClose(file, scoping, [], null)).toBe(false);
  });

  it('holds a reply the ladder has at approve for Ben, with the send it would have made, and sends nothing', async () => {
    const text = 'Thanks. Is it a mixer tap with one lever?';
    const { door, decisions } = leadDoor(
      [{ tools: [{ name: 'send_message', input: { text, template: null } }] }, final()],
      {
        ports: () => ({
          knowledge: () => [],
          autonomy: (action) => (action === 'send_message' ? 'approve' : 'auto'),
        }),
      },
    );
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap drips. NG9 2AB' });
    expect(result.delivered).toBe(false);
    expect(result.decision).toBe('hold');
    expect(door.gate.sent).toHaveLength(0);
    const held = file.held.filter((h) => h.proposal);
    expect(held).toHaveLength(1);
    expect(held[0]!.reason).toMatch(/^send_proposed: the autonomy ladder has this reply at approve/);
    expect(held[0]!.missing.name).toMatch(/autonomy ladder has this send at approve level/);
    expect(held[0]!.proposal).toEqual({
      channel: 'whatsapp',
      body: text,
      template: null,
      runId: expect.any(String),
      key: expect.stringMatching(/:lead$/),
      sources: [expect.any(String)],
    });
    expect(decisions.flat().map((d) => [d.action, d.autonomy])).toContainEqual(['send_message', 'approve']);
  });

  // The founder's follow-up cadence (30 Nov 2026): an approved answer times them again.
  it('marks a held reply that answers her question, so its approval can run the follow-ups from it', async () => {
    const closing = {
      rationale: 'Answered the question.',
      outcome: 'replied',
      declined: false,
      requestOutcomes: [] as { requestId: string; outcome: string }[],
    };
    const { door } = leadDoor(
      [
        {
          tools: [
            { name: 'send_message', input: { text: 'Good question. Is it a mixer tap?', template: null } },
          ],
        },
        { final: closing },
      ],
      {
        ports: () => ({
          knowledge: () => [],
          autonomy: (action) => (action === 'send_message' ? 'approve' : 'auto'),
        }),
        enrich: (_file, leadCase) => {
          closing.requestOutcomes = leadCase.requests!.map((request) => ({
            requestId: request.id,
            outcome: 'answered',
          }));
          return leadCase;
        },
      },
      () => false,
      { models: { router: () => routerReading({ turnKind: 'question' }) } },
    );
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'Does that include the parts?' });
    expect(file.held.find((h) => h.proposal)?.proposal).toMatchObject({ answers: true });
  });

  it('closes a case as not serviceable without Ben when the ladder has it at auto', async () => {
    const transitionStage = vi.fn(async () => {});
    const { door } = leadDoor(
      [{ tools: [{ name: 'transition', input: { to_stage: 'not_serviceable' } }] }, final('silent')],
      {
        ports: () => ({
          knowledge: () => [],
          transitionStage,
          autonomy: () => 'auto',
        }),
      },
    );
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'Can you fit a new gas boiler?' });
    expect(transitionStage).toHaveBeenCalledWith('not_serviceable');
    expect(file.stage).toBe('done');
    expect(file.held.some((h) => /not_serviceable/.test(h.reason))).toBe(false);
  });

  // The owner's approved plan: work we do not do is declined by the desk, with nothing held for Ben.
  it('leaves a quoted case open, and holds nothing, when it declines other work on it', async () => {
    const transitionStage = vi.fn(async () => {});
    const { door } = leadDoor(
      [{ tools: [{ name: 'transition', input: { to_stage: 'not_serviceable' } }] }, final('silent')],
      {
        ports: () => ({ knowledge: () => [], transitionStage, autonomy: () => 'auto' }),
        enrich: (_file, c) => ({ ...c, quote: { ref: 'q1', status: 'sent' } }),
      },
    );
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'Can you fit a new gas boiler too?' });
    expect(transitionStage).not.toHaveBeenCalledWith('not_serviceable');
    expect(file.stage).not.toBe('done');
    // Only the note, which this door keeps on the case: nothing proposes the close to Ben.
    expect(file.held.map((h) => h.reason)).toEqual([
      'turn_away: declined as work we do not do; the case stays open with its quote',
    ]);
  });
});

it('refuses free text too long for three bubbles and holds the turn instead of sending it', async () => {
  const text = Array(4)
    .fill(
      'We have recorded the details of the work you described and will use that information to help the handyman understand the work involved at your property.',
    )
    .join(' ');
  const { door } = leadDoor([
    { tools: [{ name: 'send_message', input: { text, template: null } }] },
    final(),
  ]);
  const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'Please help with my tap' });
  expect(result.delivered).toBe(false);
  expect(result.decision).toBe('hold');
  expect(door.gate.sent).toHaveLength(0);
  expect(file.held.some((item) => /refused: keep it to 3 short bubbles/.test(item.reason))).toBe(true);
});

const PROMISE_BENCH =
  "Lovely, thanks for confirming.\n\nWe'll get it priced up from what you've told us and send the quote over.";

/**
 * The captain's bench conversation of 23 Oct 2026 (+447700900703, a drama number): the customer said
 * "no thats all for now", the case went ready, and the quote agent's high-impact question named a
 * line, "Fit three internal doors", where a brief field belongs. That key reached the decision log as
 * free text, the turn threw before its reply, and the queue replayed the whole turn five times.
 */
describe('the bench conversation: a turn that fails after its reply is staged', () => {
  const send = (text: string) => ({ name: 'send_message', input: { text, template: null } });
  const ready = { name: 'transition', input: { to_stage: 'ready' } };
  const scoped = {
    name: 'update_brief',
    input: {
      category: 'odd_jobs',
      fields: [
        { key: 'job_type', value: 'fit door', confidence: 0.95, evidence_message: 1 },
        { key: 'customer_supplies_materials', value: true, confidence: 0.95, evidence_message: 1 },
        { key: 'door_type__1', value: 'internal pine', confidence: 0.95, evidence_message: 1 },
        { key: 'existing_frames__1', value: true, confidence: 0.95, evidence_message: 1 },
        { key: 'postcode', value: 'NG7 4DU', confidence: 0.97, evidence_message: 1 },
      ],
    },
  };
  const PROMISE = PROMISE_BENCH;
  const ASKED = 'I have three internal pine doors to fit in existing frames and I have them already. NG7 4DU';
  const doorsQuestion = {
    question: 'Do the doors need hanging and trimming?',
    impact: 'high',
    field: 'Fit three internal doors',
  };

  // Ruling 268: one extra question after the postcode, then the quote; the quoter asks nothing more.
  it('drafts once the question after the postcode is answered, with no reopen for the quoter', async () => {
    const gates: LeadGateRecord[] = [];
    const onReady = vi
      .fn<NonNullable<LeadDeskDeps['onReady']>>()
      .mockResolvedValue({ versionId: 'version-1', openQuestions: [doorsQuestion] });
    const { door } = leadDoor(
      [
        { tools: [scoped, send('Lovely, thanks. Are any of them fire doors?')] },
        final(),
        { tools: [ready, send(PROMISE)] },
        final(),
      ],
      { onReady, recordGate: async (_file, _turn, decision) => void gates.push(decision) },
    );
    const asked = await door.message({ from: DRAMA_PHONE, text: ASKED });
    expect(asked.received).toEqual(['Lovely, thanks. Are any of them fire doors?']);
    const { file, received } = await door.message({ from: DRAMA_PHONE, text: 'No, none of them' });
    expect(received).toEqual(PROMISE.split('\n\n'));
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(file.stage).toBe('ready');
    expect(file.gateReopen ?? null).toBeNull();
    expect(gates.map((g) => g.kind)).toEqual(['verdict']);
  });

  it("keys the quoter's free-text field as a slug, asks its question once and logs the turn once", async () => {
    const gates: LeadGateRecord[] = [];
    const onReady = vi
      .fn<NonNullable<LeadDeskDeps['onReady']>>()
      .mockResolvedValue({ versionId: 'version-1', openQuestions: [doorsQuestion], awaitingAnswers: true });
    const { door, decisions } = leadDoor(
      [
        { tools: [scoped, ready, send(PROMISE)] },
        final(),
        { tools: [send('Do the doors need hanging and trimming?')] },
        final(),
      ],
      { onReady, recordGate: async (_file, _turn, decision) => void gates.push(decision) },
    );
    const { file, received } = await door.message({ from: DRAMA_PHONE, text: ASKED });

    expect(received).toEqual(['Do the doors need hanging and trimming?']);
    expect(door.gate.sent).toHaveLength(1);
    expect(file.stage).toBe('scoping');
    expect(file.gateReopen).toMatchObject({
      versionId: 'version-1',
      fields: [{ key: 'fit_three_internal_doors', label: doorsQuestion.question }],
    });
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(gates.map((g) => g.kind)).toEqual(['verdict', 'reopen']);
    const reopen = gates[1]!;
    if (reopen.kind !== 'reopen') throw new Error('the second gate record is the reopen');
    for (const field of reopen.reopened)
      expect(DecisionArgumentValue.safeParse(field.key).success).toBe(true);
    // One set of decisions: the first pass and the pass that asked, each once.
    expect(decisions).toHaveLength(2);
    const steps = decisions.flat().map((d) => d.step);
    expect(new Set(steps).size).toBe(steps.length);
  });

  it.each([false, true])(
    'checks eligibility after drafting before releasing a quote promise (eligible: %s)',
    async (eligible) => {
      let drafted = false;
      const coverage = vi.fn(async () => {
        expect(drafted).toBe(true);
        return eligible;
      });
      const { door } = leadDoor([{ tools: [scoped, ready, send(PROMISE)] }, final()], {
        onReady: async () => {
          drafted = true;
          return { versionId: 'draft', openQuestions: [], awaitingAnswers: false };
        },
        ports: () => ({
          knowledge: () => [],
          coverage,
          gate: (brief, c) => {
            const verdict = gate(GATE_TAXONOMY, { ...brief, questionsAsked: c.questionsAsked });
            return { pass: verdict.verdict === 'pass', missing: verdict.missing.map((field) => field.key) };
          },
        }),
      });
      const { file, received } = await door.message({ from: DRAMA_PHONE, text: ASKED });
      expect(coverage).toHaveBeenCalledOnce();
      if (eligible) expect(received.join(' ')).toContain('send the quote');
      else {
        // Ben has the job on its own card: the reply promises no time and nothing is held for him here.
        expect(received.join(' ')).not.toContain('send the quote');
        expect(received.join(' ')).toContain("We'll come back to you.");
        expect(file.held).toEqual([]);
      }
    },
  );

  /** A lead door whose draft goes to a handyman, with the host's answer to what the customer is told. */
  const waitDoor = (
    steps: Parameters<typeof leadDoor>[0],
    quoteWait: NonNullable<LeadPorts['quoteWait']>,
    over: Partial<LeadDeskDeps> = {},
    covered = true,
  ) => {
    const started: Array<{ jobId: string; versionId: string; turnId: string; sentAt: string }> = [];
    const asked: Array<{ versionId: string; covered: boolean }> = [];
    const made = leadDoor(steps, {
      onReady: async () => ({ versionId: 'draft-1', openQuestions: [], awaitingAnswers: false }),
      quoteWaitSent: async (_file, wait) => void started.push(wait),
      ports: () => ({
        knowledge: () => [],
        coverage: async () => covered,
        quoteWait: async (input) => {
          asked.push(input);
          return quoteWait(input);
        },
        gate: (brief, c) => {
          const verdict = gate(GATE_TAXONOMY, { ...brief, questionsAsked: c.questionsAsked });
          return { pass: verdict.verdict === 'pass', missing: verdict.missing.map((field) => field.key) };
        },
      }),
      ...over,
    });
    return { ...made, started, asked };
  };
  const HOUR = "We'll have your price over within the hour.";

  // The founder's follow-up cadence (30 Nov 2026): they are timed again when the desk answers a question.
  it('tells the host which reply answered a customer’s question, and of no other reply', async () => {
    const answered: Array<{ jobId: string; turnId: string }> = [];
    /** A closing answer the model reports its asks answered in, by the ids the case gives them. */
    const servedAsks = () => ({
      final: {
        rationale: 'Replied.',
        outcome: 'replied',
        declined: false,
        requestOutcomes: [] as { requestId: string; outcome: string }[],
      },
    });
    const toQuestion = servedAsks();
    const toThanks = servedAsks();
    let turnKind = 'question';
    let closing: ReturnType<typeof servedAsks> | null = null;
    const { door } = leadDoor(
      [
        { tools: [send('Is it an internal door?')] },
        final(),
        { tools: [send('Good question. Is the old frame staying?')] },
        toQuestion,
        { tools: [send('Lovely, thanks. Is it a standard size?')] },
        final(),
        { tools: [send('You are very welcome.')] },
        toThanks,
      ],
      {
        quoteAnswered: async (_file, { answers, ...reply }) => void (answers && answered.push(reply)),
        enrich: (_file, leadCase) => {
          if (closing)
            closing.final.requestOutcomes = leadCase.requests!.map((request) => ({
              requestId: request.id,
              outcome: 'answered',
            }));
          return leadCase;
        },
      },
      () => false,
      { models: { router: () => routerReading({ turnKind }) } },
    );
    const opened = await door.message({ from: DRAMA_PHONE, text: 'Can you fit some doors?' });
    opened.file.contactJobId = 'job-1';

    closing = toQuestion;
    const asked = await door.message({ from: DRAMA_PHONE, text: 'Do you supply the door too?' });
    const reply = asked.file.turns.findLast((turn) => turn.direction === 'outbound')!;
    expect(asked.received).toEqual(['Good question. Is the old frame staying?']);
    expect(answered).toEqual([{ jobId: 'job-1', turnId: reply.id }]);

    // A detail of the job, with no ask reported answered.
    closing = null;
    turnKind = 'answer';
    const told = await door.message({ from: DRAMA_PHONE, text: 'Yes, the frame is staying.' });
    expect(told.received).toEqual(['Lovely, thanks. Is it a standard size?']);

    // A thanks asks nothing, whatever the model reports of it.
    closing = toThanks;
    turnKind = 'acknowledgement';
    const thanked = await door.message({
      from: DRAMA_PHONE,
      text: 'That all makes sense to me, I appreciate you explaining it.',
    });
    expect(thanked.received).toEqual(['You are very welcome.']);
    expect(toThanks.final.requestOutcomes).not.toEqual([]);
    expect(answered).toEqual([{ jobId: 'job-1', turnId: reply.id }]);
  });

  // The same cadence: a draft the desk runs again answers no question, though a release starts it.
  it('does not tell the host a draft run again answered a question when its wait line goes', async () => {
    const answered: unknown[] = [];
    const failures: Error[] = [new DraftModelError('the gateway answered 503', { status: 503 })];
    const { door, started } = waitDoor(
      [
        { tools: [send('Is it an internal door?')] },
        final(),
        { tools: [scoped, ready, send(PROMISE)] },
        final(),
      ],
      async () => ({ promise: 'within_the_hour', line: HOUR }),
      {
        onReady: async () => {
          const failure = failures.shift();
          if (failure) throw failure;
          return { versionId: 'draft-1', openQuestions: [], awaitingAnswers: false };
        },
        quoteAnswered: async (_file, { answers, ...reply }) => void (answers && answered.push(reply)),
      },
    );
    const first = await door.message({ from: DRAMA_PHONE, text: 'Can you fit some doors?' });
    first.file.contactJobId = 'job-1';
    const { file } = await door.message({ from: DRAMA_PHONE, text: ASKED });
    const item = file.held.find((held) => held.reason.startsWith(DRAFT_START_HOLD))!;
    const person = item.approver.kind === 'human' ? item.approver : item.approver.then;
    item.approver = { kind: 'rules', id: 'draft-retry', then: person };
    const released = releaseItem(file, item.id, item.approver, 'Draft run again by itself');
    if (!released.ok) throw new Error(released.reason);
    expect(started).toEqual([]);
    await door.desk.released(file, item.id);
    // The wait line went on the retry, so the run reached the point a released answer is reported from.
    const reply = file.turns.findLast((turn) => turn.direction === 'outbound')!;
    expect(reply.body).toContain(HOUR);
    expect(started).toEqual([expect.objectContaining({ jobId: 'job-1', turnId: reply.id })]);
    expect(answered).toEqual([]);
  });

  it('tells the customer the price comes within the hour when a handyman has to price it', async () => {
    const { door, started, asked } = waitDoor(
      [
        { tools: [send('Is it an internal door?')] },
        final(),
        { tools: [scoped, ready, send(PROMISE)] },
        final(),
      ],
      async () => ({ promise: 'within_the_hour', line: HOUR }),
    );
    const first = await door.message({ from: DRAMA_PHONE, text: 'Can you fit some doors?' });
    first.file.contactJobId = 'job-1';
    const { received, file } = await door.message({ from: DRAMA_PHONE, text: ASKED });
    // The vaguer promise gives way to the fixed line; the rest of the reply stands.
    expect(received).toEqual(['Lovely, thanks for confirming.', HOUR]);
    expect(received.join(' ')).not.toMatch(/shortly|send the quote/);
    expect(asked).toEqual([{ versionId: 'draft-1', covered: true }]);
    // The clocks start from the message that carried the line.
    const reply = file.turns.findLast((turn) => turn.direction === 'outbound')!;
    expect(started).toEqual([
      { jobId: 'job-1', versionId: 'draft-1', turnId: reply.id, sentAt: expect.any(String) },
    ]);
  });

  it('replaces the line code adds on a move to ready, and nothing else', async () => {
    const { door, started } = waitDoor(
      [
        { tools: [send('Is it an internal door?')] },
        final(),
        { tools: [scoped, send('Lovely, thanks.')] },
        final(),
      ],
      async () => ({ promise: 'within_the_hour', line: HOUR }),
    );
    const first = await door.message({ from: DRAMA_PHONE, text: 'Can you fit some doors?' });
    first.file.contactJobId = 'job-1';
    const { received, file } = await door.message({ from: DRAMA_PHONE, text: ASKED });
    expect(file.stage).toBe('ready');
    expect(received).toEqual(['Lovely, thanks.', HOUR]);
    expect(received).not.toContain(READY_LINE);
    expect(started).toHaveLength(1);
  });

  it('keeps the reply as it was when the quote sends itself (the instant SKU path)', async () => {
    const { door, started, asked } = waitDoor(
      [
        { tools: [send('Is it an internal door?')] },
        final(),
        { tools: [scoped, send('Lovely, thanks.')] },
        final(),
      ],
      async () => null,
    );
    const first = await door.message({ from: DRAMA_PHONE, text: 'Can you fit some doors?' });
    first.file.contactJobId = 'job-1';
    const { received } = await door.message({ from: DRAMA_PHONE, text: ASKED });
    expect(asked).toHaveLength(1);
    expect(received).toEqual(['Lovely, thanks.', READY_LINE]);
    expect(READY_LINE).toBe("We'll get your price over shortly.");
    expect(started).toEqual([]);
  });

  it('sends the quote itself as the one reply when it goes on the turn, never a promise beside it (the founder, 26 Nov 2026)', async () => {
    const answers: Array<string | null> = [];
    const quoteMessage = 'Hi there 👋\n\n👉 See your quote: https://q.example.invalid/q/x\n\nHandy Services';
    const made = waitDoor(
      [
        { tools: [send('Is it an internal door?')] },
        final(),
        { tools: [scoped, ready, send(PROMISE)] },
        final(),
      ],
      async () => null,
      {
        ports: (file) => ({
          knowledge: () => [],
          coverage: async () => true,
          quoteWait: async () => null,
          deliverQuote: async ({ answer }) => {
            // No approved quote waits until the job is ready.
            if (file.stage !== 'ready') return null;
            answers.push(answer);
            return {
              outcome: 'sent',
              sent: { turnId: 'quote-turn', channel: 'whatsapp', body: quoteMessage, answered: true },
            };
          },
          gate: (brief, c) => {
            const verdict = gate(GATE_TAXONOMY, { ...brief, questionsAsked: c.questionsAsked });
            return { pass: verdict.verdict === 'pass', missing: verdict.missing.map((field) => field.key) };
          },
        }),
      },
    );
    const first = await made.door.message({ from: DRAMA_PHONE, text: 'Can you fit some doors?' });
    first.file.contactJobId = 'job-1';
    const { received } = await made.door.message({ from: DRAMA_PHONE, text: ASKED });
    // The lead's own reply did not go: the quote message, sent by the delivery path, was the reply.
    expect(received).toEqual([]);
    // What it had written rides in only as an answer, its promise of the quote taken out.
    expect(answers).toHaveLength(1);
    expect(answers[0] ?? '').not.toMatch(/quote|price|shortly/i);
    expect(made.started).toEqual([]);
  });

  it('falls back to the reply as written when the quote could not go now', async () => {
    const { door } = waitDoor(
      [
        { tools: [send('Is it an internal door?')] },
        final(),
        { tools: [scoped, send('Lovely, thanks.')] },
        final(),
      ],
      async () => null,
      {
        ports: () => ({
          knowledge: () => [],
          coverage: async () => true,
          quoteWait: async () => null,
          deliverQuote: async () => ({ outcome: 'retry', sent: null }),
          gate: (brief, c) => {
            const verdict = gate(GATE_TAXONOMY, { ...brief, questionsAsked: c.questionsAsked });
            return { pass: verdict.verdict === 'pass', missing: verdict.missing.map((field) => field.key) };
          },
        }),
      },
    );
    const first = await door.message({ from: DRAMA_PHONE, text: 'Can you fit some doors?' });
    first.file.contactJobId = 'job-1';
    const { received } = await door.message({ from: DRAMA_PHONE, text: ASKED });
    expect(received).toEqual(['Lovely, thanks.', READY_LINE]);
  });

  // Intent: the approved plan for quotes to send themselves (December 2026): "The next reply delivers
  // an approved unsent quote". The first try fails while the customer's message is still being read.
  it('sends the approved quote that could not go with the desk’s next reply', async () => {
    const outcomes: ('unread' | 'sent')[] = ['unread', 'sent'];
    const answers: (string | null)[] = [];
    const made = waitDoor(
      [
        { tools: [send('Is it an internal door?')] },
        final(),
        { tools: [scoped, ready, send(PROMISE)] },
        final(),
        { tools: [send('Lovely, no problem at all.')] },
        final(),
      ],
      async () => null,
      {
        ports: (file) => ({
          knowledge: () => [],
          coverage: async () => true,
          quoteWait: async () => null,
          deliverQuote: async ({ answer }) => {
            if (file.stage !== 'ready') return null;
            const outcome = outcomes.shift()!;
            if (outcome === 'unread') return { outcome, sent: null };
            answers.push(answer);
            return {
              outcome,
              sent: { turnId: 'quote-turn', channel: 'whatsapp', body: 'Your quote.', answered: true },
            };
          },
          gate: (brief, c) => {
            const verdict = gate(GATE_TAXONOMY, { ...brief, questionsAsked: c.questionsAsked });
            return { pass: verdict.verdict === 'pass', missing: verdict.missing.map((field) => field.key) };
          },
        }),
      },
    );
    const first = await made.door.message({ from: DRAMA_PHONE, text: 'Can you fit some doors?' });
    first.file.contactJobId = 'job-1';
    await made.door.message({ from: DRAMA_PHONE, text: ASKED });
    const { received, file } = await made.door.message({
      from: DRAMA_PHONE,
      text: 'Does that include the handles?',
    });
    expect(received).toEqual([]);
    expect(answers).toEqual(['Lovely, no problem at all.']);
    expect(file.turns.at(-1)!.id).toBe('quote-turn');
    expect(file.held).toEqual([]);
  });

  // The same intent: the queued send can win the race with the later turn, which then sends nothing
  // of its own and must leave the desk's reply to go.
  it('sends the desk’s reply where the quote had already gone by its queued send', async () => {
    const outcomes: ('unread' | 'sent')[] = ['unread', 'sent'];
    const made = waitDoor(
      [
        { tools: [send('Is it an internal door?')] },
        final(),
        { tools: [scoped, ready, send(PROMISE)] },
        final(),
        { tools: [send('Lovely, no problem at all.')] },
        final(),
      ],
      async () => null,
      {
        ports: (file) => ({
          knowledge: () => [],
          coverage: async () => true,
          quoteWait: async () => null,
          deliverQuote: async () =>
            file.stage === 'ready' ? { outcome: outcomes.shift()!, sent: null } : null,
          gate: (brief, c) => {
            const verdict = gate(GATE_TAXONOMY, { ...brief, questionsAsked: c.questionsAsked });
            return { pass: verdict.verdict === 'pass', missing: verdict.missing.map((field) => field.key) };
          },
        }),
      },
    );
    const first = await made.door.message({ from: DRAMA_PHONE, text: 'Can you fit some doors?' });
    first.file.contactJobId = 'job-1';
    await made.door.message({ from: DRAMA_PHONE, text: ASKED });
    const { received } = await made.door.message({
      from: DRAMA_PHONE,
      text: 'Does that include the handles?',
    });
    expect(outcomes).toEqual([]);
    expect(received).toEqual(['Lovely, no problem at all.']);
  });

  // Intent: the captain, 1 Jan 2027: a price that sends itself waits a few minutes before it goes, and a
  // message the customer sends during that wait is still answered as any other.
  it('answers a message that comes while the quote waits its few minutes, leaving the quote to go by itself', async () => {
    const answers: (string | null)[] = [];
    const made = waitDoor(
      [
        { tools: [send('Is it an internal door?')] },
        final(),
        { tools: [scoped, ready, send(PROMISE)] },
        final(),
        { tools: [send('Lovely, no problem at all.')] },
        final(),
      ],
      async () => null,
      {
        ports: (file) => ({
          knowledge: () => [],
          coverage: async () => true,
          quoteWait: async () => ({ promise: 'within_the_hour', line: HOUR }),
          deliverQuote: async ({ answer }) => {
            if (file.stage !== 'ready') return null;
            answers.push(answer);
            return { outcome: 'waiting', sent: null };
          },
          gate: (brief, c) => {
            const verdict = gate(GATE_TAXONOMY, { ...brief, questionsAsked: c.questionsAsked });
            return { pass: verdict.verdict === 'pass', missing: verdict.missing.map((field) => field.key) };
          },
        }),
      },
    );
    const first = await made.door.message({ from: DRAMA_PHONE, text: 'Can you fit some doors?' });
    first.file.contactJobId = 'job-1';
    const readied = await made.door.message({ from: DRAMA_PHONE, text: ASKED });
    expect(readied.received).toEqual(['Lovely, thanks for confirming.', HOUR]);
    const { received, file } = await made.door.message({
      from: DRAMA_PHONE,
      text: 'Does that include the handles?',
    });
    // Offered the quote on both turns, the desk sent its own words each time.
    expect(answers).toHaveLength(2);
    expect(received).toEqual(['Lovely, no problem at all.']);
    expect(file.turns.at(-1)).toMatchObject({ direction: 'outbound', body: 'Lovely, no problem at all.' });
    expect(file.held).toEqual([]);
  });

  /** The turn that readies the job, its quote going by `channel`, the lead reporting the ask answered. */
  const quotedBy = (channel: 'sms' | 'email', over: Partial<LeadPorts> = {}, reply = PROMISE) => {
    const answer = {
      rationale: 'Answered and readied.',
      outcome: 'replied',
      declined: false,
      requestOutcomes: [] as { requestId: string; outcome: string }[],
    };
    return waitDoor(
      [
        { tools: [send('Is it an internal door?')] },
        final(),
        { tools: [scoped, ready, send(reply)] },
        { final: answer },
      ],
      async () => null,
      {
        enrich: (file, leadCase) => {
          answer.requestOutcomes = (file.requests ?? [])
            .filter((request) => request.outcome === 'unresolved')
            .map((request) => ({ requestId: request.id, outcome: 'answered' }));
          return leadCase;
        },
        ports: (file) => ({
          knowledge: () => [],
          coverage: async () => true,
          quoteWait: async () => null,
          deliverQuote: async () =>
            file.stage !== 'ready'
              ? null
              : {
                  outcome: 'sent',
                  sent: {
                    turnId: 'quote-turn',
                    channel,
                    body: 'Your quote: https://q.example.invalid/q/x',
                    answered: false,
                  },
                },
          gate: (brief, c) => {
            const verdict = gate(GATE_TAXONOMY, { ...brief, questionsAsked: c.questionsAsked });
            return { pass: verdict.verdict === 'pass', missing: verdict.missing.map((field) => field.key) };
          },
          ...over,
        }),
      },
    );
  };
  const ANSWER = 'Lovely, thanks for confirming.';

  // Intent: the approved plan to send quotes by text or email, "The desk's own words go by email
  // when the lead gave one; otherwise Ben gets the existing unsent-message card". The text and the
  // email are fixed words, so the lead's answer is a reply of its own through the gate.
  it.each(['sms', 'email'] as const)(
    'sends the lead’s answer as the desk’s own reply when the quote goes by %s',
    async (channel) => {
      const { door } = quotedBy(channel);
      const first = await door.message({ from: DRAMA_PHONE, text: 'Can you fit some doors?' });
      first.file.contactJobId = 'job-1';
      const { received, file, result } = await door.message({ from: DRAMA_PHONE, text: ASKED });
      expect(received).toEqual([ANSWER]);
      expect(file.turns.slice(-2).map((turn) => [turn.direction, turn.id])).toEqual([
        ['outbound', 'quote-turn'],
        ['outbound', result.landedTurnId],
      ]);
      expect(file.requests?.at(-1)).toMatchObject({ outcome: 'answered', evidenceId: result.landedTurnId });
      expect(file.held).toEqual([]);
    },
  );

  it('hands Ben an answer the gate could not carry beside a texted quote, closing no request with it', async () => {
    const { door } = quotedBy('sms');
    const first = await door.message({ from: DRAMA_PHONE, text: 'Can you fit some doors?' });
    first.file.contactJobId = 'job-1';
    // The gate's answer for a refused number with no email: recorded as failed, for Ben's card.
    const carry = vi.spyOn(door.gate, 'send').mockResolvedValue({ outcome: 'failed', turnId: 'turn-unsent' });
    const { file } = await door.message({ from: DRAMA_PHONE, text: ASKED });
    expect(carry).toHaveBeenCalledTimes(1);
    expect(carry.mock.calls[0]![0].body).toBe(ANSWER);
    expect(file.held.map((item) => item.reason).join(' ')).toContain(
      'answer beside the quote was not sent: no channel carried it',
    );
    expect(file.turns.at(-1)!.id).toBe('quote-turn');
    expect(file.requests?.at(-1)?.outcome).not.toBe('answered');
  });

  // Ruling 276: an answer sent beside the quote is held like any reply that names a handyman who
  // has not accepted the job.
  it('holds an answer beside a texted quote that names a handyman who has not accepted', async () => {
    let quoted = false;
    let asked = 0;
    const { door } = quotedBy(
      'sms',
      {
        // The send tool's read names nobody; the desk's own read, once the quote has gone, does.
        handymen: async () => ({ names: quoted ? ['Ezekiel Testerton'] : [], accepted: null }),
        deliverQuote: async () => {
          // Asked on the first turn too, where no approved quote waits yet.
          if (!asked++) return null;
          quoted = true;
          return {
            outcome: 'sent',
            sent: {
              turnId: 'quote-turn',
              channel: 'sms',
              body: 'Your quote: https://q.example.invalid/q/x',
              answered: false,
            },
          };
        },
      },
      "Ezekiel will fit them in the existing frames.\n\nWe'll send the quote over.",
    );
    const first = await door.message({ from: DRAMA_PHONE, text: 'Can you fit some doors?' });
    first.file.contactJobId = 'job-1';
    const { received, file } = await door.message({ from: DRAMA_PHONE, text: ASKED });
    expect(received).toEqual([]);
    expect(file.held.map((item) => item.reason).join(' ')).toMatch(
      /named Ezekiel as a handyman.*ruling 276\); the quote went and this answer did not/,
    );
  });

  it('says the out-of-hours line instead of the hour, and still starts the clocks', async () => {
    const closed = 'Your price is on its way.';
    const { door, started } = waitDoor(
      [
        { tools: [send('Is it an internal door?')] },
        final(),
        { tools: [scoped, ready, send(PROMISE)] },
        final(),
      ],
      async () => ({ promise: 'when_open', line: closed }),
    );
    const first = await door.message({ from: DRAMA_PHONE, text: 'Can you fit some doors?' });
    first.file.contactJobId = 'job-1';
    const { received } = await door.message({ from: DRAMA_PHONE, text: ASKED });
    expect(received).toEqual(['Lovely, thanks for confirming.', closed]);
    expect(received.join(' ')).not.toMatch(/within the hour/);
    expect(started).toHaveLength(1);
  });

  it('promises no time when the job waits for Ben to place it, starts no clock and holds nothing', async () => {
    const { door, started, asked } = waitDoor(
      [
        { tools: [send('Is it an internal door?')] },
        final(),
        { tools: [scoped, ready, send(PROMISE)] },
        final(),
      ],
      async () => ({ promise: 'no_handyman', line: "We'll be in touch." }),
      {},
      false,
    );
    const first = await door.message({ from: DRAMA_PHONE, text: 'Can you fit some doors?' });
    first.file.contactJobId = 'job-1';
    const { received, file } = await door.message({ from: DRAMA_PHONE, text: ASKED });
    expect(asked).toEqual([{ versionId: 'draft-1', covered: false }]);
    expect(received).toEqual(['Lovely, thanks for confirming.', "We'll be in touch."]);
    expect(file.held).toEqual([]);
    expect(started).toEqual([]);
  });

  // "Ben checks Handy's price first, then the link goes out" (the founder, on HAO-31's plan), told with
  // no time to it (ruling 273).
  it.each([true, false])(
    'says only that we will look while a person checks the price, and starts no clock (a handyman covers it: %s)',
    async (covered) => {
      const { door, started } = waitDoor(
        [
          { tools: [send('Is it an internal door?')] },
          final(),
          { tools: [scoped, ready, send(PROMISE)] },
          final(),
        ],
        async () => ({ promise: 'review', line: 'Let us have a look at it.' }),
        {},
        covered,
      );
      const first = await door.message({ from: DRAMA_PHONE, text: 'Can you fit some doors?' });
      first.file.contactJobId = 'job-1';
      const { received, file } = await door.message({ from: DRAMA_PHONE, text: ASKED });
      expect(received).toEqual(['Lovely, thanks for confirming.', 'Let us have a look at it.']);
      expect(file.held).toEqual([]);
      expect(started).toEqual([]);
    },
  );

  it.each([
    ["Yes, we hang fire doors. We'll get your price over shortly.", ['Yes, we hang fire doors.']],
    ["We'll get your price over shortly.", [QUOTE_WAIT_REVIEW_LINE]],
  ])('takes the time out of a later reply while the price is still checked: %j', async (reply, told) => {
    const { door } = leadDoor([{ tools: [send(reply)] }, final()], {
      enrich: (_file, c) => ({ ...c, quote: { ref: 'quote-held', status: 'draft', checking: true } }),
    });
    const held = openConversation({
      text: 'Can you fit some doors?',
      personId: door.personOf(DRAMA_PHONE),
      at: '2026-10-20T09:30:00Z',
    });
    // A held price leaves the case ready, waiting for its quote.
    held.file.stage = 'ready';
    door.store.put(held.file);
    const { received, file } = await door.message({ from: DRAMA_PHONE, text: 'Do you do fire doors?' });
    expect(received).toEqual(told);
    expect(file.held).toEqual([]);
  });

  it('says the line where the reply said when, keeps the rest, and never adds a bubble to a full reply', () => {
    expect(
      withQuoteWait(
        "Thanks, that's everything. We'll get your price over shortly. It'll come as a link on here once it's priced up.",
        HOUR,
      ),
    ).toBe(`Thanks, that's everything. ${HOUR} It'll come as a link on here once it's priced up.`);
    expect(withQuoteWait(READY_LINE, HOUR)).toBe(HOUR);
    // Said twice, the reply says the line once.
    expect(withQuoteWait(`We'll send the quote over.\n\n${READY_LINE}`, HOUR)).toBe(HOUR);
    // A reply that never said when ends on the line: a bubble of its own while there is room for one.
    expect(withQuoteWait('Lovely, thanks.', HOUR)).toBe(`Lovely, thanks.\n\n${HOUR}`);
    expect(withQuoteWait('One.\n\nTwo.\n\nThree.', HOUR)).toBe(`One.\n\nTwo.\n\nThree. ${HOUR}`);
  });

  it('reserves room for the wait line and starts clocks when the reply is full', async () => {
    // Three bubbles, the last exactly full: the longer line would spill it into a fourth.
    const last = `${'word '.repeat(24)}ends. ${READY_LINE}`;
    expect(last).toHaveLength(160);
    const full = ['Lovely, thanks for that.', 'That is everything we need from you.', last].join('\n\n');
    const { door, started } = waitDoor(
      [
        { tools: [send('Is it an internal door?')] },
        final(),
        { tools: [scoped, ready, send(full)] },
        final(),
      ],
      async () => ({
        promise: 'when_open',
        line: 'Your price is on its way.',
      }),
    );
    const first = await door.message({ from: DRAMA_PHONE, text: 'Can you fit some doors?' });
    first.file.contactJobId = 'job-1';
    const { received } = await door.message({ from: DRAMA_PHONE, text: ASKED });
    expect(received.length).toBeLessThanOrEqual(3);
    expect(received.join(' ')).toContain('Your price is on its way.');
    expect(received.join(' ')).not.toContain(READY_LINE);
    expect(started).toHaveLength(1);
  });

  it('sends the staged reply without its promise when the draft does not start, and holds the draft', async () => {
    const onReady = vi
      .fn<NonNullable<LeadDeskDeps['onReady']>>()
      .mockRejectedValue(new Error('the quote agent failed'));
    const { door, decisions } = leadDoor([{ tools: [scoped, ready, send(PROMISE)] }, final()], { onReady });
    const { file, received } = await door.message({ from: DRAMA_PHONE, text: ASKED });

    expect(received).toEqual(['Lovely, thanks for confirming.']);
    expect(file.stage).toBe('ready');
    expect(file.held.map((item) => item.reason)).toContainEqual(
      expect.stringContaining('the draft did not start (the quote agent failed)'),
    );
    expect(decisions).toHaveLength(1);
  });

  it('logs no decision for a turn that throws before its reply, so a retry logs the turn once', async () => {
    const gates: LeadGateRecord[] = [];
    const { door, decisions } = leadDoor([{ tools: [scoped, ready, send(PROMISE)] }, final()], {
      recordGate: async (_file, _turn, decision) => void gates.push(decision),
      ports: () => ({
        knowledge: () => [],
        gate: (brief, c) => {
          const result = gate(GATE_TAXONOMY, gateBriefOf({ ...c, brief }));
          return { pass: result.verdict === 'pass', missing: result.missing.map((f) => f.key) };
        },
        transitionStage: async () => {
          throw new Error('the database went away');
        },
      }),
    });
    await expect(door.message({ from: DRAMA_PHONE, text: ASKED })).rejects.toThrow('the database went away');
    expect(decisions).toEqual([]);
    expect(gates).toEqual([]);
    expect(door.gate.sent).toEqual([]);
  });

  it('raises one Ben card for a photo the intake already put on his list', async () => {
    const { door } = leadDoor(
      [
        {
          tools: [
            {
              name: 'flag_human',
              input: { reason: 'media_review', note: 'Customer sent a photo of the room to paint.' },
            },
            send('Thanks for the photo. Which room is it?'),
          ],
        },
        final(),
      ],
      {},
      () => false,
      { reviewCustomerMedia: true },
    );
    const { file, received } = await door.message({
      from: DRAMA_PHONE,
      text: 'Here is the room',
      media: [
        { id: 'media-room', kind: 'image', mime: 'image/jpeg', path: null, url: null, description: null },
      ],
    });
    expect(received).toEqual(['Thanks for the photo. Which room is it?']);
    expect(file.held.filter((item) => item.reason.startsWith('customer_media_review:'))).toHaveLength(1);
    expect(file.held.filter((item) => item.reason.startsWith('media_review:'))).toEqual([]);
  });
});

describe('a reply with the quote promise taken out', () => {
  it.each([
    [PROMISE_BENCH, 'Lovely, thanks for confirming.'],
    [
      "Lovely, that's everything I need.\n\nI'll get it priced up and send the quote over to you.",
      "Lovely, that's everything I need.",
    ],
    ['Thanks, your quote will follow.', ''],
    ["Thanks. I'll prepare the quote and send it over.", 'Thanks.'],
    ['Thanks. Which room is it?', 'Thanks. Which room is it?'],
  ])('%j becomes %j', (text, kept) => expect(withoutQuotePromise(text)).toBe(kept));
});

it.each([false, true])(
  'answers only the released question, using a reopening template when expired: %s',
  async (expired) => {
    let now = new Date('2026-10-20T10:00:00Z');
    const answered: Array<{ jobId: string; turnId: string }> = [];
    const { door } = leadDoor(
      [
        {
          tools: [
            { name: 'escalate', input: { target: 'ben', reason: 'identity', note: 'Check wallpapering' } },
          ],
        },
        final('silent'),
        {
          tools: [
            {
              name: 'send_message',
              input: { text: 'Yes, we do wallpapering. How many walls is it?', template: null },
            },
          ],
        },
        final(),
      ],
      { quoteAnswered: async (_file, { answers, ...reply }) => void (answers && answered.push(reply)) },
      () => false,
      { now: () => now },
    );
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'Do you do wallpapering?' });
    file.contactJobId = 'job-1';
    // HAO-651: a template greets by the first name only, whatever full name the party holds.
    file.parties[0]!.name = 'Karen Doyle';
    const item = file.held[0]!;
    const other = holdItem(file, {
      approver: item.approver,
      asked: 'Check the separate date',
      reason: 'date_unconfirmed',
      missing: { kind: 'rule', name: 'date_unconfirmed' },
    });
    if (!other.ok) throw new Error(other.reason);
    const released = releaseItem(file, item.id, item.approver, 'Please answer this question');
    if (!released.ok) throw new Error(released.reason);
    if (expired) now = new Date('2026-10-23T10:00:00Z');
    const callsBeforeRelease = agentCalls(door).length;
    const result = await door.desk.released(file, item.id);
    expect(result.delivered).toBe(true);
    expect(door.gate.sent).toHaveLength(1);
    const sent = door.gate.sent[0]!;
    if (expired) {
      expect(sent.template).toMatchObject({
        id: 'answer_ready_reopen_v1',
        variables: { '1': 'Karen', '2': 'your job' },
      });
      expect(agentCalls(door)).toHaveLength(callsBeforeRelease);
    } else {
      expect(sent.body).toBe('Yes, we do wallpapering. How many walls is it?');
    }
    expect(file.held.map((held) => held.id)).toContain(other.value.id);
    await door.desk.released(file, item.id);
    expect(door.gate.sent).toHaveLength(1);
    // Her question's answer runs the quote's follow-ups on from it (the founder, 30 Nov 2026); the
    // template that only reopens a shut window carries no answer yet.
    expect(answered).toEqual(expired ? [] : [{ jobId: 'job-1', turnId: result.landedTurnId }]);
  },
);

// The founder's follow-up cadence (30 Nov 2026): the quote's follow-ups are timed again only from a
// reply that answers a question. A turn the model-retry rule runs again holds nobody's answer, so the
// run is judged as the turn itself is: a thanks answers nothing, whatever the model reports of it.
it.each([
  ['question', 'Do you supply the door too?', 'Good question. Is the old frame staying?', true],
  [
    'acknowledgement',
    'That all makes sense to me, I appreciate you explaining it.',
    'You are very welcome.',
    false,
  ],
] as const)(
  'tells the host a turn the model-retry rule ran again answered a question only when it asked one: %s',
  async (turnKind, text, reply, answers) => {
    const send = (words: string) => ({ name: 'send_message', input: { text: words, template: null } });
    const answered: Array<{ jobId: string; turnId: string }> = [];
    const closing = {
      final: {
        rationale: 'Replied.',
        outcome: 'replied',
        declined: false,
        requestOutcomes: [] as { requestId: string; outcome: string }[],
      },
    };
    let reading = 'enquiry';
    const { door } = leadDoor(
      [
        { tools: [send('Is it an internal door?')] },
        final(),
        { error: 'the gateway answered 503: Service Unavailable', status: 503 },
        { tools: [send(reply)] },
        closing,
      ],
      { quoteAnswered: async (_file, { answers, ...reply }) => void (answers && answered.push(reply)) },
      () => false,
      { models: { router: () => routerReading({ turnKind: reading }) } },
    );
    const opened = await door.message({ from: DRAMA_PHONE, text: 'Can you fit some doors?' });
    opened.file.contactJobId = 'job-1';
    reading = turnKind;
    const { file } = await door.message({ from: DRAMA_PHONE, text });
    expect(door.gate.sent).toHaveLength(1);
    const item = file.held.find((held) => held.modelFailure)!;
    const ask = file.requests!.find((request) => request.turnId === item.turnId)!;
    closing.final.requestOutcomes = [{ requestId: ask.id, outcome: 'answered' }];
    // Released as the rule releases it (@handy-os/desk `releaseForModelRetry`).
    const person = item.approver.kind === 'human' ? item.approver : item.approver.then;
    item.approver = { kind: 'rules', id: 'model-retry', then: person };
    const released = releaseItem(
      file,
      item.id,
      item.approver,
      'Run again by itself after the model could not answer',
    );
    if (!released.ok) throw new Error(released.reason);
    if (item.modelFailure?.asksNothing) released.value.asksNothing = true;

    const callsBefore = agentCalls(door).length;
    const result = await door.desk.released(file, item.id);
    expect(result.delivered).toBe(true);
    expect(door.gate.sent.at(-1)!.body).toBe(reply);
    // The run is shown the turn's ask, which the failed run had handed to Ben.
    const lead = agentCalls(door)
      .slice(callsBefore)
      .find((call) => call.role === 'lead')!;
    expect(lead.user).toContain(ask.id);
    expect(answered).toEqual(answers ? [{ jobId: 'job-1', turnId: result.landedTurnId }] : []);
  },
);

it("reopens a shut window about the job's title, never the customer's own words", async () => {
  let now = new Date('2026-10-20T10:00:00Z');
  const { door } = leadDoor(
    [
      {
        tools: [{ name: 'flag_human', input: { reason: 'question_for_ben', note: 'Check the fitting' } }],
      },
      final('silent'),
    ],
    {},
    () => false,
    { now: () => now },
  );
  const words = "It's wired in. It will need connecting";
  const { file } = await door.message({ from: DRAMA_PHONE, text: words, name: 'Priya Testwood' });
  const titled = recordFact(file, {
    key: 'job_type',
    value: 'Light shade',
    source: { kind: 'thread', turnId: file.turns[0]!.id },
    by: 'scoping',
  });
  if (!titled.ok) throw new Error(titled.reason);
  const item = file.held[0]!;
  expect(item.asked).toContain(words);
  const released = releaseItem(file, item.id, item.approver, 'Yes, we connect it for you.');
  if (!released.ok) throw new Error(released.reason);
  now = new Date('2026-10-23T10:00:00Z');
  await door.desk.released(file, item.id);
  const sent = door.gate.sent[0]!;
  expect(sent.template).toMatchObject({
    id: 'answer_ready_reopen_v1',
    variables: { '2': 'your light shade' },
  });
  expect(JSON.stringify(sent)).not.toContain('wired in');
});

it.each([true, false])(
  'acknowledges a small form enquiry without offering a call in working hours: %s',
  async (inHours) => {
    const ringNow = vi.fn(async () => ({ ok: true as const, bridgeId: 'form-bridge' }));
    const clock = new Date(inHours ? '2026-10-20T10:00:00Z' : '2026-10-20T20:00:00Z');
    const { door } = leadDoor(
      [
        { tools: [{ name: 'send_message', input: { text: '', template: 'web_enquiry_ack_context' } }] },
        final(),
      ],
      {},
      () => false,
      {
        now: () => clock,
        callOffer: {
          enabled: async () => null,
          times: { nowCanRing: async () => inHours },
          acts: { ringNow },
        },
      },
    );
    const { file } = await door.message({
      from: DRAMA_PHONE,
      channel: 'form',
      text: 'Please hang one picture; text only',
    });
    expect(door.gate.sent).toHaveLength(1);
    expect(door.gate.sent[0]!.template).toMatchObject({
      id: 'web_enquiry_ack_context',
      variables: {
        '2': 'Please hang one picture; text only',
      },
    });
    expect(door.gate.sent[0]!.body).not.toContain('{{');
    expect(file.callOffer).toBeUndefined();
    expect(ringNow).not.toHaveBeenCalled();
    expect(door.gate.sent[0]!.template!.variables).not.toHaveProperty('3');
  },
);

describe("a new web form enquiry is the desk's to answer, not Ben's (the founder, 13 and 14 Nov 2026)", () => {
  const freeWords = {
    name: 'send_message',
    input: { text: 'Thanks. What is the postcode?', template: null },
  };

  it.each([
    ['writes free words into the shut window', [{ tools: [freeWords] }, final()]],
    ['closes without staging any reply', [final('silent')]],
  ] as [string, Step[]][])(
    'sends the approved acknowledgement on WhatsApp when the lead %s',
    async (_what, steps) => {
      const { door } = leadDoor(steps);
      const { file } = await door.message({
        from: DRAMA_PHONE,
        channel: 'form',
        text: 'Kitchen tap dripping, please quote.',
      });
      expect(door.gate.sent).toHaveLength(1);
      expect(door.gate.sent[0]).toMatchObject({
        channel: 'whatsapp',
        template: {
          id: 'web_enquiry_ack_context',
          variables: { '2': 'Kitchen tap dripping, please quote.' },
        },
      });
      expect(file.held).toEqual([]);
    },
    30_000,
  );

  // HAO-1997: the reminder offer counts a form only through the acknowledgement that names its enquiry,
  // so the real desk has to produce that link on the send itself.
  it('names the form enquiry on its acknowledgement, and on no reply to an ordinary message', async () => {
    const enquiry = leadDoor([final('silent')]);
    const { file } = await enquiry.door.message({
      from: DRAMA_PHONE,
      channel: 'form',
      text: 'Kitchen tap dripping, please quote.',
    });
    const formTurn = file.turns.find((turn) => turn.kind === 'form')!;
    expect(enquiry.door.gate.sent.map((message) => message.answersEnquiry)).toEqual([formTurn.id]);
    const chat = leadDoor([
      { tools: [{ name: 'send_message', input: { text: 'Thanks. What is the postcode?', template: null } }] },
      final(),
    ]);
    await chat.door.message({ from: DRAMA_PHONE, channel: 'whatsapp', text: 'Kitchen tap dripping' });
    expect(chat.door.gate.sent.map((message) => message.answersEnquiry)).toEqual([undefined]);
  });

  // Scenario 115's sample quotes the customer's message alone, for a form with a postcode.
  it('quotes their message back without the postcode line the form adds', async () => {
    const { door } = leadDoor([final('silent')]);
    await door.message({
      from: DRAMA_PHONE,
      channel: 'form',
      text: 'Kitchen tap dripping, please quote.\n\nPostcode: NG9 1AB',
    });
    expect(door.gate.sent.map((message) => message.template?.variables?.['2'])).toEqual([
      'Kitchen tap dripping, please quote.',
    ]);
  });

  it('leaves the acknowledgement unsent when the lead hands the enquiry to Ben', async () => {
    const { door } = leadDoor([
      {
        tools: [
          {
            name: 'escalate',
            input: { target: 'ben', reason: 'complaint', note: 'unhappy with a past job' },
          },
        ],
      },
      final('handed_to_person'),
    ]);
    const { file } = await door.message({
      from: DRAMA_PHONE,
      channel: 'form',
      text: 'Your handyman left my kitchen in a state and I want this put right.',
    });
    expect(door.gate.sent).toEqual([]);
    expect(file.held.length).toBeGreaterThan(0);
  });

  it('holds the enquiry for Ben when the gate refuses the acknowledgement (an opt-out)', async () => {
    const { door } = leadDoor([final('silent')]);
    door.gate.refuseWith = 'opted_out';
    const { file } = await door.message({
      from: DRAMA_PHONE,
      channel: 'form',
      text: 'Kitchen tap dripping, please quote.',
    });
    expect(door.gate.asked).toHaveLength(1);
    expect(door.gate.asked[0]!.template?.id).toBe('web_enquiry_ack_context');
    expect(door.gate.sent).toEqual([]);
    expect(file.held).toHaveLength(1);
    expect(file.held[0]!.reason).toContain('opted_out');
  });

  it('answers a lead who left only an email address by email, in free words, with no template', async () => {
    const { door } = leadDoor([
      { tools: [{ name: 'send_message', input: { text: 'Thanks. Is it a mixer tap?', template: null } }] },
      final(),
    ]);
    const { file } = await door.message({
      from: 'robin@example.invalid',
      channel: 'form',
      text: 'Kitchen tap dripping, please quote.',
    });
    expect(door.gate.sent).toHaveLength(1);
    expect(door.gate.sent[0]!.channel).toBe('email');
    expect(door.gate.sent[0]!.template ?? null).toBeNull();
    expect(file.held).toEqual([]);
  });

  it.each([
    ['sends nothing', [final('silent')]],
    [
      'tries the template',
      [
        { tools: [{ name: 'send_message', input: { text: '', template: 'web_enquiry_ack_context' } }] },
        final('silent'),
      ],
    ],
  ] as [string, Step[]][])(
    'holds a lead who left only a landline for Ben to ring when the lead agent %s',
    async (_what, steps) => {
      const { door } = leadDoor(steps);
      const { file } = await door.message({
        from: '+441632960123',
        channel: 'form',
        text: 'Kitchen tap dripping, please quote.',
      });
      expect(door.gate.asked).toEqual([]);
      expect(file.held).toHaveLength(1);
      expect(file.held[0]!.reason).toContain('no mobile number and no email address');
    },
  );
});

/**
 * A new web form whose first message is enough to price and also asks something (a live run of 30 Nov
 * 2026 asked whether the new doors could go in the old frames). WhatsApp's 24-hour window is shut, so
 * the lead can stage only the approved acknowledgement, and the quote goes as the turn's reply in its
 * fixed words. The question gets an answer, or reaches Ben as unanswered.
 */
describe('a question on a new web form that is quoted on its first turn', () => {
  const QUESTION = 'Can you fit them in the old frames?';
  const ENQUIRY = `I have three internal pine doors to fit in the existing frames, and I have the doors. ${QUESTION}\n\nPostcode: NG7 4DU`;
  const QUOTE_WORDS =
    'Hi there, your quote is ready. Everything is on the link, the itemised price and the booking: https://q.example.invalid/q/x. Any questions, just reply here.';
  const scoped = {
    name: 'update_brief',
    input: {
      category: 'odd_jobs',
      fields: [
        { key: 'job_type', value: 'fit door', confidence: 0.95, evidence_message: 1 },
        { key: 'customer_supplies_materials', value: true, confidence: 0.95, evidence_message: 1 },
        { key: 'door_type__1', value: 'internal pine', confidence: 0.95, evidence_message: 1 },
        { key: 'existing_frames__1', value: true, confidence: 0.95, evidence_message: 1 },
        { key: 'postcode', value: 'NG7 4DU', confidence: 0.97, evidence_message: 1 },
      ],
    },
  };
  const ready = { name: 'transition', input: { to_stage: 'ready' } };
  const acknowledge = { name: 'send_message', input: { text: '', template: 'web_enquiry_ack_context' } };

  const quotedForm = (
    steps: Step[],
    draftFailures: Error[] = [],
    held?: { promise: 'review'; line: string },
  ) => {
    const answers: Array<string | null> = [];
    const cards: string[] = [];
    const made = leadDoor(
      steps,
      {
        onReady: async () => {
          const failure = draftFailures.shift();
          if (failure) throw failure;
          return { versionId: 'version-1', openQuestions: [], awaitingAnswers: false };
        },
        ports: () => ({
          knowledge: () => [],
          coverage: async () => true,
          quoteWait: async () => held ?? null,
          deliverQuote: async ({ answer }) => {
            answers.push(answer);
            // The host offers no delivery of a price nobody has approved (`unsentApprovedVersion`).
            if (held) return null;
            return {
              outcome: 'sent',
              sent: { turnId: 'quote-turn', channel: 'whatsapp', body: QUOTE_WORDS, answered: true },
            };
          },
          gate: (brief, c) => {
            const verdict = gate(GATE_TAXONOMY, { ...brief, questionsAsked: c.questionsAsked });
            return { pass: verdict.verdict === 'pass', missing: verdict.missing.map((field) => field.key) };
          },
        }),
      },
      () => false,
      { leadFlagCard: async (_file, turn) => void cards.push(turn.id) },
    );
    return { ...made, answers, cards };
  };

  it('puts the question on Ben’s desk beside the quote, holding nothing, when nothing we sent answers it', async () => {
    const { door, answers, cards } = quotedForm([{ tools: [scoped, ready, acknowledge] }, final()]);
    const { file } = await door.message({
      from: DRAMA_PHONE,
      channel: 'form',
      text: ENQUIRY,
      questions: [QUESTION],
    });
    // The quote was the turn's one reply, carrying no words of the lead's: the window was shut.
    expect(answers).toEqual([null]);
    expect(door.gate.sent).toEqual([]);
    const form = file.turns.find((t) => t.direction === 'inbound')!;
    expect(cards).toEqual([form.id]);
    const notes = file.facts.filter((f) => f.key === LEAD_FLAG_FACT).map((f) => f.value);
    expect(notes).toEqual([expect.stringContaining(`"${QUESTION}"`)]);
    expect(file.held).toEqual([]);
  });

  // The same where the draft model fails: Ben's draft card waits for the retries, and a retried
  // draft's quote goes with no reading of the question. Words of the lead's that went are its reply,
  // and a refusal no retry cures raises the draft card at once, so neither needs a second card.
  const answering = { name: 'send_message', input: { text: 'Yes, we can fit them.', template: null } };
  const onWhatsApp = ENQUIRY.replace('\n\nPostcode: NG7 4DU', ' I am in NG7 4DU.');
  it.each([
    ['a form acknowledged by template, 503', 'form', [scoped, ready, acknowledge], 503, 1],
    ['a message sent nothing, 503', 'whatsapp', [scoped, ready], 503, 1],
    ['a message the lead replied to, 503', 'whatsapp', [scoped, ready, answering], 503, 0],
    ['a form no retry can draft, 402', 'form', [scoped, ready, acknowledge], 402, 0],
  ] as const)(
    'names the question on Ben’s desk while the draft is retried, only where nothing replied: %s',
    async (_what, channel, tools, status, expected) => {
      const failed = new DraftModelError(`the gateway answered ${status}`, { status });
      const { door, answers, cards } = quotedForm([{ tools: [...tools] }, final()], [failed]);
      const { file } = await door.message({
        from: DRAMA_PHONE,
        channel,
        text: channel === 'form' ? ENQUIRY : onWhatsApp,
        questions: [QUESTION],
      });
      expect(answers).toEqual([]);
      const [item, ...others] = file.held;
      expect(others).toEqual([]);
      expect(item!.reason).toContain(DRAFT_START_HOLD);
      const asked = file.turns.find((t) => t.direction === 'inbound')!;
      expect(cards).toEqual(Array(expected).fill(asked.id));
      const notes = () => file.facts.filter((f) => f.key === LEAD_FLAG_FACT).map((f) => f.value);
      expect(notes()).toEqual(Array(expected).fill(expect.stringContaining(`"${QUESTION}"`)));
      if (!expected) return;

      // The retry, released by the rule as the queue's `case.draft_retry` releases it.
      const person = item!.approver.kind === 'human' ? item!.approver : item!.approver.then;
      item!.approver = { kind: 'rules', id: 'draft-retry', then: person };
      const released = releaseItem(file, item!.id, item!.approver, 'Draft run again by itself');
      if (!released.ok) throw new Error(released.reason);
      await door.desk.released(file, item!.id);
      expect(answers).toEqual([null]);
      expect(cards).toEqual([asked.id]);
      expect(notes()).toHaveLength(1);
      expect(file.held).toEqual([]);
    },
  );

  // Ruling 159 holds a big price back: it goes later in its fixed words, with nothing beside it.
  it('puts the question on Ben’s desk when the price waits for its check', async () => {
    const { door, cards } = quotedForm([{ tools: [scoped, ready, acknowledge] }, final()], [], {
      promise: 'review',
      line: 'Let us have a look at it.',
    });
    const { file } = await door.message({
      from: DRAMA_PHONE,
      channel: 'form',
      text: ENQUIRY,
      questions: [QUESTION],
    });
    expect(door.gate.sent.map((message) => message.template?.id)).toEqual(['web_enquiry_ack_context']);
    expect(cards).toEqual([file.turns.find((t) => t.direction === 'inbound')!.id]);
    const notes = file.facts.filter((f) => f.key === LEAD_FLAG_FACT).map((f) => f.value);
    expect(notes).toEqual([expect.stringContaining(`"${QUESTION}"`)]);
    expect(file.held).toEqual([]);
  });

  it('puts nothing on Ben’s desk when the form asked only the price, which the quote answers', async () => {
    const { door, answers, cards } = quotedForm([{ tools: [scoped, ready, acknowledge] }, final()]);
    const { file } = await door.message({
      from: DRAMA_PHONE,
      channel: 'form',
      text: 'I have three internal pine doors to fit in the existing frames, and I have the doors. How much would it cost to fit them? Can I get a quote please?\n\nPostcode: NG7 4DU',
      questions: ['How much would it cost to fit them?', 'Can I get a quote please?'],
    });
    expect(answers).toEqual([null]);
    expect(cards).toEqual([]);
    expect(file.facts.filter((f) => f.key === LEAD_FLAG_FACT)).toEqual([]);
    expect(file.held).toEqual([]);
  });

  it('puts nothing on Ben’s desk when the lead’s answer rode in the quote', async () => {
    const answer = 'Yes, we can hang new doors in the frames you have.';
    const { door, answers, cards } = quotedForm([
      { tools: [scoped, ready, { name: 'send_message', input: { text: answer, template: null } }] },
      final(),
    ]);
    const { file } = await door.message({
      from: DRAMA_PHONE,
      text: ENQUIRY.replace('\n\nPostcode: NG7 4DU', ' I am in NG7 4DU.'),
      questions: [QUESTION],
    });
    expect(answers).toEqual([answer]);
    expect(cards).toEqual([]);
    expect(file.facts.filter((f) => f.key === LEAD_FLAG_FACT)).toEqual([]);
    expect(file.held).toEqual([]);
  });
});

describe('a business question the knowledge base cannot answer (ruling 277)', () => {
  const steps = (): Step[] => [
    {
      tools: [
        {
          name: 'flag_human',
          input: { reason: 'fact_not_approved', note: 'Asked whether we work weekends' },
        },
        {
          name: 'send_message',
          input: { text: "We don't have that detail to hand, sorry.", template: null },
        },
      ],
    },
    final(),
  ];
  const ports = (gaps: { question: string; note: string }[]) => () => ({
    knowledge: () => [],
    gate: (brief: LeadBrief, c: LeadCase) => {
      const result = gate(GATE_TAXONOMY, { ...brief, questionsAsked: c.questionsAsked });
      return { pass: result.verdict === 'pass', missing: result.missing.map((f) => f.key) };
    },
    knowledgeGap: async (gap: { question: string; note: string }) => {
      gaps.push(gap);
    },
  });

  it("puts the customer's question on Ben's knowledge-gaps list and holds nothing", async () => {
    const gaps: { question: string; note: string }[] = [];
    const { door } = leadDoor(steps(), { ports: ports(gaps) });
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'Do you work weekends?' });
    expect(gaps).toEqual([{ question: 'Do you work weekends?', note: 'Asked whether we work weekends' }]);
    expect(file.held).toEqual([]);
    expect(door.gate.sent.map((m) => m.body)).toEqual(["We don't have that detail to hand, sorry."]);
  });

  // Synthetic bench 714, 3 Nov 2026: business_facts found no approved payment answer; the
  // two-bubble answer staged, then another round sent "Replied." before the structured close.
  // Names, organisations and request ids from the diagnostic evidence are omitted; the customer
  // question is invented and the reply greeting is anonymised. No personal identifiers are copied.
  it('locks the payment answer before a later Replied. send and keeps the knowledge gap', async () => {
    const gaps: { question: string; note: string }[] = [];
    const answer = "Hello, happy to help. We don't have our payment policy details to hand, sorry.";
    const question = "What's the minor issue you need a hand with?";
    const send = (text: string) => ({ name: 'send_message', input: { text, template: null } });
    const { door, decisions } = leadDoor(
      [
        { tools: [{ name: 'business_facts', input: { topic: 'payment' } }] },
        {
          tools: [
            {
              name: 'flag_human',
              input: { reason: 'fact_not_approved', note: 'Asked about our payment policy' },
            },
            send(`${answer}\n\n${question}`),
          ],
        },
        { tools: [send('Replied.')] },
        final(),
      ],
      { ports: ports(gaps) },
    );
    const text = 'Can you tell me your payment policy? I have a minor repair at a shop.';
    const { file, received } = await door.message({ from: '+447700900714', text });
    expect(received).toEqual([answer, question]);
    expect(door.gate.sent.flatMap((m) => m.body.split('\n---\n'))).toEqual([answer, question]);
    expect(file.turns.filter((t) => t.direction === 'outbound').map((t) => t.body)).toEqual([
      `${answer}\n${question}`,
    ]);
    expect(gaps).toEqual([{ question: text, note: 'Asked about our payment policy' }]);
    expect(file.held).toEqual([]);
    expect(decisions.flat().at(-1)).toMatchObject({ action: 'turn.replied' });
    expect(agentCalls(door).filter((c) => c.role === 'lead')).toHaveLength(4);
  });

  it('holds the question for Ben where no knowledge-gaps list is wired', async () => {
    const { door } = leadDoor(steps());
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'Do you work weekends?' });
    expect(file.held.map((item) => item.reason)).toEqual([expect.stringContaining('fact_not_approved')]);
  });
});

describe("the lead's flag beside a reply that went (the lead_flag reason; golden 120)", () => {
  const steps = (reason: 'question_for_ben' | 'other' | 'customer_request', sent = true): Step[] => [
    {
      tools: [
        {
          name: 'flag_human',
          input: { reason, note: 'Turned down the gas boiler service; approve dropping it' },
        },
        ...(sent
          ? [
              {
                name: 'send_message',
                input: { text: 'We can fit the curtain pole. How wide is the window?', template: null },
              },
            ]
          : []),
      ],
    },
    final(sent ? undefined : 'silent'),
  ];

  it.each(['question_for_ben', 'other'] as const)(
    '%s is a card that holds nothing, its note kept on the case file',
    async (reason) => {
      const cards: string[] = [];
      const { door } = leadDoor(steps(reason), {}, () => false, {
        leadFlagCard: async (_file, turn) => {
          cards.push(turn.id);
        },
      });
      const { file, received } = await door.message({
        from: DRAMA_PHONE,
        text: 'Gas boiler service and a curtain pole?',
      });
      expect(received).toEqual(['We can fit the curtain pole. How wide is the window?']);
      expect(file.held).toEqual([]);
      expect(cards).toEqual([file.turns.find((t) => t.direction === 'inbound')!.id]);
      expect(file.facts.find((f) => f.key === LEAD_FLAG_FACT)?.value).toBe(
        `${reason}: Turned down the gas boiler service; approve dropping it`,
      );
    },
  );

  it('keeps a refused flag note on the held item', async () => {
    const note = 'Review the customer statement about the previous £80 visit';
    const { door } = leadDoor(
      [
        {
          tools: [
            { name: 'flag_human', input: { reason: 'other', note } },
            {
              name: 'send_message',
              input: { text: 'We can fit the curtain pole. How wide is the window?', template: null },
            },
          ],
        },
        final(),
      ],
      {},
      () => false,
      { leadFlagCard: async () => {} },
    );
    const { file, received } = await door.message({
      from: DRAMA_PHONE,
      text: 'The previous visit was £80. Can you fit a curtain pole?',
    });
    expect(received).toEqual(['We can fit the curtain pole. How wide is the window?']);
    expect(file.facts.some((f) => f.key === LEAD_FLAG_FACT)).toBe(false);
    expect(file.held.map((item) => item.reason)).toEqual([expect.stringContaining(note)]);
  });

  // The owner's approved rule: a flag is a note and never holds the customer.
  it('is a note whether or not a reply went, a request of the customer’s included; held only when the note cannot be kept', async () => {
    for (const [reason, sent] of [
      ['question_for_ben', false],
      ['customer_request', true],
    ] as const) {
      const cards: string[] = [];
      const { door } = leadDoor(
        // Told once that a silent turn owes a reply, it stays silent.
        [...steps(reason, sent), ...(sent ? [] : [final('silent')])],
        {},
        () => false,
        { leadFlagCard: async (_file, turn) => void cards.push(turn.id) },
      );
      const told = await door.message({ from: DRAMA_PHONE, text: 'Gas boiler service?' });
      expect(told.received).toHaveLength(sent ? 1 : 0);
      expect(told.file.held).toEqual([]);
      expect(cards).toHaveLength(1);
    }
    const failed = leadDoor(steps('question_for_ben'), {}, () => false, {
      leadFlagCard: async () => {
        throw new Error('the database went away');
      },
    });
    const kept = await failed.door.message({ from: DRAMA_PHONE, text: 'Gas boiler service?' });
    expect(kept.file.held.map((item) => item.reason)).toEqual([expect.stringContaining('question_for_ben:')]);
  });
});

it('keeps released evidence on the persisted thread and delivers the approver resolution to the model', async () => {
  const { door } = leadDoor([
    { tools: [{ name: 'escalate', input: { target: 'ben', reason: 'identity', note: 'Check this job' } }] },
    final('silent'),
    {
      tools: [
        {
          name: 'update_brief',
          input: {
            category: 'tap_replacement',
            fields: [
              { key: 'job_type', value: 'replace kitchen tap', confidence: 0.95, evidence_message: 1 },
            ],
          },
        },
        { name: 'send_message', input: { text: 'Yes, we can replace your kitchen tap.', template: null } },
      ],
    },
    final(),
  ]);
  const { file } = await door.message({ from: DRAMA_PHONE, text: 'Can you replace my kitchen tap?' });
  const item = file.held[0]!;
  const source = file.turns.find((t) => t.direction === 'inbound')!;
  const released = releaseItem(file, item.id, item.approver, 'Yes, we can replace this kitchen tap.');
  if (!released.ok) throw new Error(released.reason);
  expect((await door.desk.released(file, item.id)).delivered).toBe(true);
  const prompt = agentCalls(door)
    .filter((call) => call.role === 'lead')
    .map((call) => JSON.parse(call.user) as { role: string; text?: string })
    .find((message) => message.role === 'user' && message.text?.includes('released_question:'))!.text!;
  const context = JSON.parse(prompt.match(/^released_question: (.+)$/m)![1]!) as {
    message: number;
    answer: string;
    approver: unknown;
    at: string;
  };
  expect(context).toMatchObject({
    message: 1,
    answer: released.value.words,
    approver: item.approver,
    at: released.value.at,
  });
  const customers = [...prompt.matchAll(/^(\d+)\. customer: /gm)].map((match) => Number(match[1]));
  expect(customers).toEqual([1]);
  expect(file.facts).toContainEqual(
    expect.objectContaining({
      key: 'job_type',
      value: 'replace kitchen tap',
      source: { kind: 'thread', turnId: source.id },
    }),
  );
});

// The sweep rerun (26 Oct 2026): the extraction pass took back the move to ready, and the reply
// staged on it still told the customer the quote would follow; none was drafted.
it.each([false, true])(
  'takes an unbacked quote promise out and holds an empty reply: %s',
  async (onlyPromise) => {
    let passCalls = 0;
    const { door } = leadDoor(
      [
        {
          tools: [
            {
              name: 'update_brief',
              input: {
                category: 'shelving',
                fields: [
                  { key: 'job_type', value: 'put up shelves', confidence: 0.95, evidence_message: 1 },
                  { key: 'postcode', value: 'NG9 2AB', confidence: 0.95, evidence_message: 1 },
                  { key: 'shelf_count', value: 3, confidence: 0.9, evidence_message: 1 },
                ],
              },
            },
            { name: 'transition', input: { to_stage: 'ready' } },
            {
              name: 'send_message',
              input: {
                text: onlyPromise
                  ? "We'll get it priced up and send the quote over."
                  : "Lovely, three shelves it is. We'll get it priced up and send the quote over.",
                template: null,
              },
            },
          ],
        },
        final(),
      ],
      {
        ports: () => ({
          knowledge: () => [],
          gate: (brief) => ({
            pass: (brief.fields.shelf_count?.confidence ?? 0) >= 0.8,
            missing: (brief.fields.shelf_count?.confidence ?? 0) >= 0.8 ? [] : ['shelf_count'],
          }),
        }),
      },
      () => false,
      {
        models: {
          // The pass picks the category the case has none of yet, then reads the thread under it.
          specialist: () =>
            ++passCalls === 1
              ? { category: 'shelving' }
              : {
                  statements: [],
                  flags: [],
                  counts: [],
                  terms: [],
                  fields: [{ key: 'shelf_count', value: 3, basis: 'hedged', message: 1 }],
                },
        },
      },
    );
    const { file, received } = await door.message({
      from: DRAMA_PHONE,
      text: 'About three shelves maybe, NG9 2AB',
    });
    expect(file.stage).not.toBe('ready');
    expect(received).toEqual(onlyPromise ? [] : ['Lovely, three shelves it is.']);
    if (onlyPromise)
      expect(file.held.some((item) => item.reason.includes('nothing else was said'))).toBe(true);
  },
);
/**
 * Ruling 279 (the captain, 26 Oct 2026): an emergency written to us by WhatsApp, SMS or the web form
 * gets its safety line and a push to ring us on the business's own number, and the conversation carries
 * on. Since the owner approved handing Ben only a few strict matters, Ben reads a note, never a card. The trouble a connected call already covered is the job,
 * not an emergency; a new one after the call is answered as any written one.
 */
describe('an emergency written to us (ruling 279)', () => {
  const OUR_NUMBER = '+447700900273';
  const RING_US = ringUsLineText(OUR_NUMBER);
  const send = (text: string) => ({ name: 'send_message', input: { text, template: null } });
  function emergencyDoor(
    steps: Step[] = [],
    overDoor: Partial<StubDoorOptions> = {},
    replies: Parameters<typeof callRepliesRead>[0] = {},
  ) {
    const cards: string[] = [];
    const rings: string[] = [];
    const { door } = leadDoor(
      steps,
      {},
      () => false,
      {
        ringUs: async () => OUR_NUMBER,
        leadFlagCard: async (_file, turn) => {
          cards.push(turn.id);
        },
        callOffer: {
          enabled: async () => null,
          times: { nowCanRing: async () => true },
          acts: {
            ringNow: async (_file, key) => {
              rings.push(key);
              return { ok: true, bridgeId: 'emergency-bridge' };
            },
          },
        },
        ...overDoor,
      },
      replies,
    );
    return { door, cards, rings };
  }

  /** What each note for Ben says, as kept on the case file. */
  const notesOn = (file: CaseFile) =>
    file.facts.filter((fact) => fact.key === LEAD_FLAG_FACT).map((fact) => fact.value);

  /** A conversation that began with a call that connected: its transcript, and the job it confirmed. */
  function afterACall(door: StubDoor, transcript: string, job: string) {
    const { file, turn } = openConversation({
      channel: 'call',
      kind: 'call_transcript',
      text: transcript,
      personId: door.personOf(DRAMA_PHONE),
      at: '2026-10-20T09:30:00Z',
    });
    const recorded = recordFact(file, {
      key: 'job_type',
      value: job,
      source: { kind: 'thread', turnId: turn.id, callConfirmed: true },
      by: 'system:call_bridge',
    });
    if (!recorded.ok) throw new Error(recorded.reason);
    door.store.put(file);
  }

  it('raises a new electrical emergency after earlier electrical safety advice', async () => {
    const { door, cards } = emergencyDoor();
    const first = await door.message({
      from: DRAMA_PHONE,
      text: 'Sparks from the socket behind the TV',
    });
    expect(first.received.join(' ')).toContain(SAFETY_LINES.electrical);
    expect(cards).toEqual([first.turn.id]);
    expect(notesOn(first.file).at(-1)).toContain('emergency (electrical)');
    const incoming = {
      ...first.turn,
      id: 'another-electrical-danger',
      at: '2026-10-20T10:01:00.000Z',
      body: 'Another socket has gone black and smells hot',
    };
    appendTurn(first.file, incoming);
    const result = await door.desk.handleTurn(first.file, incoming, {
      danger: 'electrical',
      escalation: ['urgent'],
    });
    expect(result.delivered, JSON.stringify(result)).toBe(true);
    expect(door.gate.sent.at(-1)!.body.replace(/\n---\n/g, ' ')).toContain(SAFETY_LINES.electrical);
    expect(cards).toEqual([first.turn.id, incoming.id]);
  });

  // The captain unticked callbacks as a reason to hold for Ben (5 Dec 2026).
  it('carries on in the chat on a time given to the emergency offer, ringing nobody', async () => {
    const ringNow = vi.fn(async () => ({ ok: true as const, bridgeId: 'must-not-ring' }));
    const { door } = emergencyDoor(
      [],
      {
        ringUs: async () => null,
        callOffer: {
          enabled: async () => null,
          times: { nowCanRing: async () => true },
          acts: { ringNow },
        },
      },
      { 'Yes please. Tomorrow would be better': atTime('Tomorrow') },
    );
    await door.message({ from: DRAMA_PHONE, text: 'Water is pouring through the ceiling' });
    const answer = await door.message({ from: DRAMA_PHONE, text: 'Yes please. Tomorrow would be better' });
    expect(ringNow).not.toHaveBeenCalled();
    expect(answer.received).toEqual([CALL_IN_CHAT_LINE]);
    expect(answer.file.callOffer).toMatchObject({ state: 'declined' });
    expect(answer.file.held.map((item) => item.exception)).not.toContain('callback');
  });

  it.each([false, true])(
    'does not ring when a later time is asked for, and books nothing, with a prior emergency=%s',
    async (prior) => {
      const ringNow = vi.fn(async () => ({ ok: true as const, bridgeId: 'should-not-ring' }));
      const { door } = emergencyDoor(
        [],
        {
          callOffer: {
            enabled: async () => null,
            times: { nowCanRing: async () => true },
            acts: { ringNow },
          },
        },
        {
          'Water is pouring through the ceiling. Can you ring me tomorrow afternoon?':
            atTime('tomorrow afternoon'),
        },
      );
      if (prior) await door.message({ from: DRAMA_PHONE, text: 'Water is pouring through the ceiling' });
      const told = await door.message({
        from: DRAMA_PHONE,
        text: 'Water is pouring through the ceiling. Can you ring me tomorrow afternoon?',
      });
      expect(ringNow).not.toHaveBeenCalled();
      expect(told.received).toContain(CALL_IN_CHAT_LINE);
      expect(told.file.held.map((item) => item.exception)).not.toContain('callback');
    },
  );

  it('bridges an explicit call request on the first emergency beside the safety line and push', async () => {
    const { door, cards, rings } = emergencyDoor();
    const told = await door.message({
      from: DRAMA_PHONE,
      text: 'Water is pouring through the ceiling. Can you ring me?',
    });
    expect(told.result.delivered, JSON.stringify(told.result)).toBe(true);
    expect(told.received.join(' ')).toContain(SAFETY_LINES.water);
    expect(told.received.join(' ')).toContain(RING_US);
    expect(rings).toHaveLength(1);
    expect(cards).toHaveLength(1);
    expect(told.file.callOffer).toMatchObject({ state: 'taken' });
  });

  it('a leak over WhatsApp: the stopcock and the push to ring us, a note that holds nothing, and the next message is scoped', async () => {
    const asked = 'Well done. Is it the pipe itself or a joint that is leaking?';
    const { door, cards, rings } = emergencyDoor([{ tools: [send(asked)] }, final()]);
    const first = await door.message({
      from: DRAMA_PHONE,
      text: 'Water is pouring out of a pipe under the sink and I cannot stop it',
    });
    expect(first.received.join(' ')).toMatch(/stopcock/);
    expect(first.received.at(-1)).toBe(RING_US);
    expect(RING_US).toContain('07700 900273');
    expect(first.received.join(' ')).not.toMatch(/Shall we/);
    expect(cards).toEqual([first.turn.id]);
    expect(notesOn(first.file).at(-1)).toContain('emergency (water)');
    expect(first.file.held).toEqual([]);
    expect(agentCalls(door)).toEqual([]);

    const next = await door.message({
      from: DRAMA_PHONE,
      text: "It's under the kitchen sink, the joint has gone",
    });
    expect(next.received).toEqual([asked]);
    expect(agentCalls(door).length).toBeGreaterThan(0);
    expect(next.file.held).toEqual([]);
    expect(cards).toHaveLength(1);
    expect(rings).toEqual([]);
  });

  // Golden conversation 122 and the replies eleven rounds of word rules misread (the captain, 26 Oct
  // 2026): after the push to ring us, a turn asking us to ring them rings, whatever job news is beside
  // it; job information alone is scoped; a bare yes asks for nothing.
  it.each([
    ["Can you ring me please? Found the stopcock, it's off", 'now', true],
    ['Give me a buzz. Found the stopcock', 'now', true],
    ['Yes ring me after I finish dinner', later('after I finish dinner'), false],
    ['The leak is around the base', 'not_an_answer', false],
    ['Yes please', null, false],
  ] as const)('after the push to ring us, reads %j', async (text, reading, rung) => {
    const asked = 'Thanks. Is it the pipe itself or a joint that is leaking?';
    const { door, rings } = emergencyDoor(
      [{ tools: [send(asked)] }, final()],
      {},
      reading ? { [text]: reading } : {},
    );
    await door.message({
      from: DRAMA_PHONE,
      text: "Help, water's pouring out from under my kitchen sink and I can't stop it",
    });
    const next = await door.message({ from: DRAMA_PHONE, text });
    expect(rings).toHaveLength(rung ? 1 : 0);
    if (rung)
      expect(next.received.at(-1)).toBe(
        "We're getting you connected to someone, give us a couple of minutes.",
      );
    if (text.includes('dinner')) expect(next.received).toEqual([CALL_IN_CHAT_LINE]);
    if (text === 'The leak is around the base') expect(next.received).toEqual([asked]);
  });

  it('asks no model about a call for job news after the push to ring us', async () => {
    const { door } = emergencyDoor([{ tools: [send('Thanks.')] }, final()]);
    await door.message({ from: DRAMA_PHONE, text: 'Water is pouring out of a pipe and I cannot stop it' });
    await door.message({ from: DRAMA_PHONE, text: "It's under the kitchen sink, the joint has gone" });
    expect(door.models.calls.filter((call) => call.system === CALL_REPLY_SYSTEM)).toEqual([]);
  });

  it('a gas smell: the gas line first, then the push to ring us, and Ben reads a note, no card', async () => {
    const { door, cards } = emergencyDoor();
    const told = await door.message({ from: DRAMA_PHONE, text: 'I can smell gas in the kitchen' });
    expect(told.received.join(' ').startsWith(SAFETY_LINES.gas)).toBe(true);
    expect(told.received.at(-1)).toBe(RING_US);
    expect(cards).toEqual([told.turn.id]);
    expect(notesOn(told.file).at(-1)).toContain('emergency (gas)');
    expect(told.file.held).toEqual([]);
  });

  it('sparking: the electrical line and the push to ring us', async () => {
    const { door, cards } = emergencyDoor();
    const told = await door.message({ from: DRAMA_PHONE, text: 'The socket by the kettle is sparking' });
    expect(told.received.join(' ')).toBe(`${EMERGENCY_ADVICE.electrical} ${RING_US}`);
    expect(cards).toEqual([told.turn.id]);
    expect(notesOn(told.file).at(-1)).toContain('emergency (electrical)');
  });

  it('by SMS: the same safety line and push to ring us, on SMS', async () => {
    const { door, cards } = emergencyDoor();
    const told = await door.message({
      from: DRAMA_PHONE,
      channel: 'sms',
      text: 'Water is pouring through the kitchen ceiling',
    });
    expect(door.gate.sent.at(-1)?.channel).toBe('sms');
    expect(told.received.join(' ').replace(/\s+/g, ' ')).toBe(`${SAFETY_LINES.water} ${RING_US}`);
    expect(cards).toEqual([told.turn.id]);
    expect(notesOn(told.file).at(-1)).toContain('emergency (water)');
  });

  it('they ask us to ring them instead: Ben is rung at once; a plain yes after the push rings nobody', async () => {
    const { door, rings } = emergencyDoor();
    await door.message({ from: DRAMA_PHONE, text: 'Water is pouring through the kitchen ceiling' });
    await door.message({ from: DRAMA_PHONE, text: 'Yes' });
    expect(rings).toEqual([]);

    const again = emergencyDoor();
    await again.door.message({ from: DRAMA_PHONE, text: 'Water is pouring through the kitchen ceiling' });
    const ask = await again.door.message({ from: DRAMA_PHONE, text: 'Can you ring me please?' });
    expect(again.rings).toHaveLength(1);
    expect(ask.received).toEqual(["We're getting you connected to someone, give us a couple of minutes."]);
  });

  it.each([
    ['no number of its own', async () => null],
    ['a number that cannot be read', async () => Promise.reject(new Error('the identity read failed'))],
  ])('with %s, no broken line: the safety line alone where no call can be offered', async (_what, ringUs) => {
    const { door, cards } = emergencyDoor([], {
      ringUs,
      callOffer: {
        enabled: async () => 'call-first is off',
        times: { nowCanRing: async () => true },
      },
    });
    const told = await door.message({ from: DRAMA_PHONE, text: 'I can smell gas in the kitchen' });
    expect(told.received.join(' ')).toBe(SAFETY_LINES.gas);
    expect(told.received.join(' ')).not.toMatch(/give us a ring|undefined|null/);
    expect(cards).toHaveLength(1);
  });

  it('with no number of its own and a call that can be offered, the safety line and the offer to ring them, as before', async () => {
    const { door } = emergencyDoor([], { ringUs: async () => null });
    const told = await door.message({ from: DRAMA_PHONE, text: 'I can smell gas in the kitchen' });
    expect(told.received.join(' ')).toBe(
      `${SAFETY_LINES.gas} We can ring you right now to talk you through it. Shall we?`,
    );
  });

  it('after a call that covered the leak, the leak in chat is the job: no push, no note, and it is scoped', async () => {
    const asked = 'Thanks. Is it the pipe itself or a joint that is leaking?';
    const { door, cards } = emergencyDoor([{ tools: [send(asked)] }, final()]);
    afterACall(
      door,
      'Customer: Water is leaking under the kitchen sink.\nBen: Turn the stopcock off and send us a photo.',
      'leak under kitchen sink',
    );
    const chat = await door.message({
      from: DRAMA_PHONE,
      text: 'Water is leaking under the kitchen sink.',
    });
    expect(chat.received).toEqual([asked]);
    expect(chat.received.join(' ')).not.toMatch(/give us a ring|stopcock now/);
    expect(cards).toEqual([]);
    expect(chat.file.held).toEqual([]);
    expect(agentCalls(door).length).toBeGreaterThan(0);
  });

  it.each([
    [
      'Customer: The kitchen tap is leaking.',
      'leaking tap',
      'A different pipe has burst upstairs and water is coming through the ceiling',
    ],
    [
      'Customer: There is no leak under the kitchen sink.',
      'leak under kitchen sink',
      'Water is pouring out under the kitchen sink now.',
    ],
    [
      'Customer: There is a leak under the kitchen sink.',
      'leak under kitchen sink',
      'The leak under the sink is back, water is pouring out again',
    ],
  ])('answers a new or uncertain emergency after a call: %s', async (transcript, job, text) => {
    const { door, cards } = emergencyDoor();
    afterACall(door, transcript, job);
    const told = await door.message({ from: DRAMA_PHONE, text });
    expect(told.received.at(-1)).toBe(RING_US);
    expect(cards).toHaveLength(1);
    expect(told.file.held).toEqual([]);
    expect(agentCalls(door)).toEqual([]);
  });

  it('a written enquiry with a leak, with no call before it, is pushed to ring us', async () => {
    const { door, cards } = emergencyDoor();
    const told = await door.message({
      from: DRAMA_PHONE,
      text: 'The leak under the sink is back, water is pouring out again',
    });
    expect(told.received.at(-1)).toBe(RING_US);
    expect(cards).toHaveLength(1);
  });

  it('after a call about a leak, a new gas smell gets the gas line, the push to ring us and a note', async () => {
    const { door, cards } = emergencyDoor();
    afterACall(door, 'Customer: There is a leak under the kitchen sink.', 'leak under kitchen sink');
    const told = await door.message({ from: DRAMA_PHONE, text: 'I can smell gas in the kitchen now' });
    expect(told.received.join(' ').startsWith(SAFETY_LINES.gas)).toBe(true);
    expect(told.received.at(-1)).toBe(RING_US);
    expect(cards).toEqual([told.turn.id]);
    expect(notesOn(told.file).at(-1)).toContain('emergency (gas)');
  });
});

describe("the customer context, read in the shadow version (the segmentation design's slice 1)", () => {
  it('records what the customer said about the property, quoted, and reads the case without changing the reply', async () => {
    const reply = 'Sorry to hear that. Is it the extractor fan in the ceiling or on the wall?';
    const { door } = leadDoor(
      [{ tools: [{ name: 'send_message', input: { text: reply, template: null } }] }, final()],
      {},
      () => false,
      {
        models: {
          specialist: ({ user, system }) =>
            !system.startsWith('You read one customer')
              ? scopingReading()
              : user.startsWith('Choose the job category')
                ? { category: 'odd_jobs' }
                : {
                    statements: [],
                    fields: [],
                    flags: [],
                    counts: [],
                    terms: [],
                    context: [
                      { kind: 'says_lets_property', quote: 'my tenant says', basis: 'said', message: 1 },
                      { kind: 'says_own_home', quote: "it's my mum's", basis: 'said', message: 1 },
                    ],
                  },
        },
      },
    );
    const told = await door.message({
      from: DRAMA_PHONE,
      text: "Hi, my tenant says the bathroom fan has stopped, it's my mum's old place",
    });
    expect(told.received).toEqual([reply]);
    // The quote that names a relative is never kept; the landlord's own words are.
    expect(told.file.context?.signals).toEqual([
      expect.objectContaining({ kind: 'says_lets_property', quote: 'my tenant says', by: 'agent:lead' }),
    ]);
    expect(told.file.context?.reading).toMatchObject({
      n: 1,
      property: { value: 'landlord', decided: true },
      need: { value: 'none' },
    });
    // The brief never holds it.
    expect(told.file.facts.map((f) => f.key)).not.toContain('brief_note:says_lets_property');
  });
});

describe('how the customer writes, stored when read and followed on later turns (HAO-1101 part 1)', () => {
  it('keeps the register the extraction read with the turn it rests on, and a reminder turn is written under it', async () => {
    const asked = { name: 'send_message', input: { text: 'Is it a mixer tap?', template: null } };
    const seen: (string | undefined)[] = [];
    const { door } = leadDoor(
      [{ tools: [asked] }, final(), { tools: [asked] }, final()],
      {
        enrich: (_file, c) => {
          seen.push(c.writingStyle);
          return c;
        },
      },
      () => false,
      {
        models: {
          specialist: ({ user, system }) =>
            !system.startsWith('You read one customer')
              ? scopingReading()
              : user.startsWith('Choose the job category')
                ? { category: 'odd_jobs', style: 'formal' }
                : { statements: [], fields: [], flags: [], counts: [], terms: [], style: 'formal' },
        },
      },
    );
    const { file } = await door.message({
      from: DRAMA_PHONE,
      text: 'Good morning. I would be grateful if you could quote for a new bath tap.',
    });
    const first = file.turns.find((t) => t.direction === 'inbound')!;
    expect(file.context?.writingStyle).toMatchObject({ style: 'formal', turnId: first.id });
    const source = file.turns.findLast((t) => t.direction === 'outbound')!;
    seen.length = 0;
    await door.desk.nudge(file, { fromTurnId: source.id, nudge: 1, workingHoursOnly: true });
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set(['formal']));
  });
});

// Ruling 276: the production reply "Your job has been offered to <him>, who'll be the one doing it."
// named a handyman whose offer was still open. It is held for Ben and nothing is sent.
describe('a reply naming a handyman who has not accepted the job', () => {
  const PRODUCTION = "Your job has been offered to Ezekiel, who'll be the one doing it.";
  const naming = (handymen: LeadPorts['handymen']) =>
    leadDoor([{ tools: [{ name: 'send_message', input: { text: PRODUCTION, template: null } }] }, final()], {
      ports: () => ({
        knowledge: () => [],
        gate: () => ({ pass: false, missing: [] }),
        handymen,
      }),
    });

  it('is held, with a reason Ben can read, and nothing is sent', async () => {
    const { door } = naming(async () => ({ names: ['Ezekiel Testerton'], accepted: null }));
    const { file, received } = await door.message({ from: DRAMA_PHONE, text: 'Who is doing my job?' });
    expect(received).toEqual([]);
    expect(file.held.map((item) => item.reason).join(' ')).toMatch(/"Ezekiel" names a handyman.*ruling 276/);
  });

  it('is held at the desk even when the name reaches the reply past the tool', async () => {
    // The tool read no roster; the desk's own read before sending does.
    let reads = 0;
    const { door } = naming(async () =>
      reads++ === 0 ? { names: [], accepted: null } : { names: ['Ezekiel Testerton'], accepted: null },
    );
    const { file, received } = await door.message({ from: DRAMA_PHONE, text: 'Who is doing my job?' });
    expect(received).toEqual([]);
    expect(file.held.map((item) => item.reason).join(' ')).toMatch(
      /named Ezekiel as a handyman before any handyman accepted this job.*nothing was sent/,
    );
  });

  it('goes once he has accepted', async () => {
    const { door } = naming(async () => ({ names: ['Ezekiel Testerton'], accepted: 'Ezekiel Testerton' }));
    const { received } = await door.message({ from: DRAMA_PHONE, text: 'Who is doing my job?' });
    expect(received).toEqual([PRODUCTION]);
  });
});

// HAO-1271: the replay-only quoted split goes through the Desk and the outbound gate like any lead
// turn, so staff who hold the thread are never answered over, and the Desk answers once they release it.
describe('the quoted split on the desk', () => {
  it('sends nothing while staff hold the thread, and answers from the split once they release it', async () => {
    const reply = 'Your quote link is the one we sent you, it is still open.';
    const send = { name: 'send_message', input: { text: reply, template: null } };
    let held = true;
    const { door } = leadDoor([{ tools: [send] }, final()], { replay: { quotedSplit: true } }, () => held);
    const { file } = openConversation({
      text: 'Please fix my tap',
      personId: door.personOf(DRAMA_PHONE),
      at: '2026-10-20T09:30:00Z',
    });
    file.stage = 'quoted';
    file.job.quoteRef = 'quote-held';
    door.store.put(file);

    const whileHeld = await door.message({ from: DRAMA_PHONE, text: 'Is my quote link still open?' });
    expect(whileHeld.received).toEqual([]);
    expect(door.gate.sent).toHaveLength(0);
    expect(agentCalls(door).filter((c) => c.role === 'lead')).toEqual([]);

    held = false;
    const released = await door.message({ from: DRAMA_PHONE, text: 'Is my quote link still open?' });
    expect(released.received.join(' ')).toContain(reply);
    const lead = agentCalls(door).find((c) => c.role === 'lead')!;
    expect(lead.system).toContain('State: quoted');
    expect(lead.system).not.toContain('Scoping. Record what the customer');
    expect(lead.system).toContain('The desk’s skills.');
  });
});

// The staff-message path (desk rule T6): staff hold the chat, so the lead only drafts. Under the split
// the draft is still written from the quoted skill's own text, and nothing reaches the customer.
describe('the quoted split drafts for staff', () => {
  const reply = 'Your quote link is the one we sent you, it is still open.';
  const run = async (replay?: LeadDeskDeps['replay']) => {
    const send = { name: 'send_message', input: { text: reply, template: null } };
    const { door } = leadDoor([{ tools: [send] }, final()], replay ? { replay } : {}, () => true, {
      suggestWhileHeld: true,
      threadHold: async () => ({
        held: true,
        by: 'party:00000000-0000-4000-8000-000000000001',
        suggest: 'take-1',
      }),
    });
    const { file } = openConversation({
      text: 'Please fix my tap',
      personId: door.personOf(DRAMA_PHONE),
      at: '2026-10-20T09:30:00Z',
    });
    file.stage = 'quoted';
    file.job.quoteRef = 'quote-staff';
    door.store.put(file);
    const told = await door.message({ from: DRAMA_PHONE, text: 'Is my quote link still open?' });
    return { door, told };
  };

  it('writes the draft from the quoted skill’s text and sends nothing to the customer', async () => {
    const { door, told } = await run({ quotedSplit: true });
    expect(told.received).toEqual([]);
    expect(door.gate.sent).toHaveLength(0);
    const proposed = told.file.held.filter((item) => item.proposal);
    expect(proposed).toHaveLength(1);
    expect(JSON.stringify(proposed[0]!.proposal)).toContain(reply);
    const lead = agentCalls(door).find((c) => c.role === 'lead')!;
    expect(lead.system).toContain('State: quoted');
    expect(lead.system).not.toContain('Scoping. Record what the customer');
    expect(lead.user).toContain('draft only: a member of staff holds this chat');
  });

  it('is the production prompt when no replay is asked, so the split check above can fail', async () => {
    const { door, told } = await run();
    expect(told.received).toEqual([]);
    const lead = agentCalls(door).find((c) => c.role === 'lead')!;
    expect(lead.system).toContain('Scoping. Record what the customer');
  });
});
