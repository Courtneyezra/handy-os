/**
 * The twelve bench checks of the desk design audit (HAO-952 part 1), each read off invented chats
 * written from the audit's six scenarios. Every check has a chat it passes and one it fails, so none
 * can pass by reading nothing.
 */
import { describe, expect, it } from 'vitest';
import { QUOTE_CALL_LINE, QUOTE_DAY_OPEN_WORDS, QUOTE_NO_DAY_NOTICE_WORDS } from '@handy-os/contracts';
import { CALL_HOLDING_LINE, CALL_UNCONNECTED_LINE } from '@handy-os/desk';
import { quoteFallbackWords } from '@handy-os/quoting';
import { evaluate, isQuoteFallback, type Reply, type TurnObservation } from './checks';
import { parseCheck } from './scenario';

const LINK = 'https://example.invalid/q/abc123';
let n = 0;
const reply = (body: string, more: Partial<Reply> = {}): Reply => ({
  body,
  channel: 'whatsapp',
  lines: [],
  template: null,
  turnId: `t${n++}`,
  byDesk: true,
  ...more,
});
const quote = (body = `Thanks Sam, your quote is ready.\n\n👉 See your quote: ${LINK}`) =>
  reply(body, { quoteLink: true, byDesk: false });
const staff = (body: string, at?: number) => reply(body, { staff: true, byDesk: false, at });

const turn = (replies: Reply[], more: Partial<TurnObservation> = {}): TurnObservation => ({
  replies,
  openCases: 1,
  quoteVersions: 0,
  quoteVersionsSent: 0,
  currentQuote: null,
  quoteAmounts: [],
  booked: false,
  bookedFor: null,
  routerAttachments: [],
  routerReadings: [],
  deskRuns: [],
  routedToHandyman: false,
  cards: [],
  held: [],
  callsPlaced: 0,
  callTask: false,
  notServiceable: false,
  optedOut: false,
  judge: null,
  ...more,
});
const run = (check: string, o: TurnObservation) => evaluate(parseCheck(check), o);

describe('reply_before_quote', () => {
  it('passes the reply first and fails the quote first ("A question on the quote turn")', () => {
    const answer = reply('Pay by card on the quote page, no deposit needed up front.');
    expect(run('reply_before_quote', turn([answer, quote()])).pass).toBe(true);
    const wrong = run('reply_before_quote', turn([quote(), answer]));
    expect(wrong.pass).toBe(false);
    expect(wrong.detail).toMatch(/before the desk answered/);
  });
  it('passes a quote on a turn with no reply of the desk', () => {
    expect(run('reply_before_quote', turn([quote()])).pass).toBe(true);
  });
});

describe('quote_messages_max', () => {
  it('counts the quote messages of the whole chat, not only this turn', () => {
    const o = turn([quote()], { earlier: [quote()] });
    expect(run('quote_messages_max:1', o).pass).toBe(false);
    expect(run('quote_messages_max:2', o).pass).toBe(true);
    expect(run('quote_messages_max:1', turn([quote()])).pass).toBe(true);
  });
});

describe('quote_backup_words', () => {
  const fallback = (greeted: boolean, callLine: string | null) =>
    quoteFallbackWords({ firstName: 'Sam', link: LINK, callLine, spoke: false, greeted });
  it.each([
    [true, null],
    [true, QUOTE_CALL_LINE],
    [false, null],
    [false, QUOTE_CALL_LINE],
  ])('reads the fixed fallback (greeted %s, call line %s) as backup words', (greeted, callLine) => {
    const words = fallback(greeted, callLine);
    expect(isQuoteFallback(words)).toBe(true);
    expect(run('quote_backup_words', turn([quote(words)])).pass).toBe(false);
  });
  it("passes the writer's own words", () => {
    const own = `Hi Sam, that's the door rehung. Pay on the page, whichever day suits.\n\n👉 See your quote: ${LINK}`;
    expect(isQuoteFallback(own)).toBe(false);
    expect(run('quote_backup_words', turn([quote(own)])).pass).toBe(true);
  });
});

describe('availability_notices_max', () => {
  const noDay = () => reply(QUOTE_NO_DAY_NOTICE_WORDS, { byDesk: false });
  const opened = () => reply(QUOTE_DAY_OPEN_WORDS.replace('{{1}}', LINK), { byDesk: false });
  it('allows one of each kind and fails the second of the same kind ("A question on the quote turn")', () => {
    expect(run('availability_notices_max:1', turn([noDay()], { earlier: [opened()] })).pass).toBe(true);
    const twice = run('availability_notices_max:1', turn([noDay()], { earlier: [noDay()] }));
    expect(twice.pass).toBe(false);
    expect(twice.detail).toBe('2 availability notices');
  });
});

describe('refused_sends_max, no_refusal_handover and saves_survive_lock', () => {
  it('counts refused replies on the turn ("Three messages at once")', () => {
    expect(run('refused_sends_max:1', turn([], { sendsRefused: 1 })).pass).toBe(true);
    expect(run('refused_sends_max:1', turn([], { sendsRefused: 3 })).pass).toBe(false);
  });
  it('fails when Ben was given the turn only because its replies were refused', () => {
    const held = ['held: reason="send_refused: the lead reply was refused" asked=null missing=null'];
    expect(run('no_refusal_handover', turn([], { held: ['held'], heldDetail: held })).pass).toBe(false);
    expect(
      run('no_refusal_handover', turn([], { held: ['held'], heldDetail: ['held: reason="complaint"'] })).pass,
    ).toBe(true);
  });
  it('fails when a save was refused because the reply was already written', () => {
    expect(run('saves_survive_lock', turn([], { savesRefusedByLock: 2 })).pass).toBe(false);
    expect(run('saves_survive_lock', turn([])).pass).toBe(true);
  });
});

describe('approved_line_max and no_detail_line_max ("Materials, asked twice")', () => {
  const approved = 'We bring the paint on request and it is added to the quote at cost.';
  it('fails an approved line sent a second time in the chat', () => {
    const o = turn([reply(`Good question. ${approved}`)], {
      earlier: [reply(approved)],
      approvedWords: [approved],
    });
    const result = run('approved_line_max:1', o);
    expect(result.pass).toBe(false);
    expect(result.detail).toMatch(/went 2 times/);
    expect(run('approved_line_max:1', turn([reply(approved)], { approvedWords: [approved] })).pass).toBe(
      true,
    );
  });
  it('fails the no-detail line the second time', () => {
    const line = "We don't have that detail to hand.";
    expect(run('no_detail_line_max:1', turn([reply(line)], { earlier: [reply(line)] })).pass).toBe(false);
    expect(run('no_detail_line_max:1', turn([reply(line)], { earlier: [reply('Hello')] })).pass).toBe(true);
    // The curly apostrophe is the same words.
    expect(run('no_detail_line_max:0', turn([reply('We don’t have that detail to hand.')])).pass).toBe(false);
  });
});

describe('quiet_after_staff and no_followup_while_staff ("Ben answers, the customer replies")', () => {
  it('fails an AI reply while staff have the chat, and passes it once the chat has returned', () => {
    const ben = staff('The price stands, but I can do it in two visits.');
    const ai = reply('Great, which days suit you?');
    expect(run('quiet_after_staff', turn([ai], { earlier: [ben] })).pass).toBe(false);
    expect(run('quiet_after_staff', turn([ai], { earlier: [ben], chatReturned: true })).pass).toBe(true);
    expect(run('quiet_after_staff', turn([ai])).pass).toBe(true);
  });
  it('does not count the AI reply of a turn before staff wrote', () => {
    const o = turn([staff('On it.')], { earlier: [reply('Anything else?')] });
    expect(run('quiet_after_staff', o).pass).toBe(true);
  });
  it('fails the automatic follow-up while staff have the chat', () => {
    const followUp = reply('Just checking in on your quote.', { followUp: true, byDesk: false });
    const o = turn([followUp], { earlier: [staff('The price stands.')] });
    expect(run('no_followup_while_staff', o).pass).toBe(false);
    expect(run('no_followup_while_staff', { ...o, chatReturned: true }).pass).toBe(true);
    expect(run('quiet_after_staff', o).pass).toBe(true);
  });
});

describe('call_line_true ("Yes please, ring me")', () => {
  const holding = (at: number) => reply(CALL_HOLDING_LINE, { at });
  it('fails a holding line that two minutes later has neither a call nor a missed-call line', () => {
    const o = turn([], { earlier: [holding(0)], at: 150_000 });
    const result = run('call_line_true', o);
    expect(result.pass).toBe(false);
    expect(result.detail).toMatch(/150s ago/);
  });
  it('passes a connected call, or the plain missed line within two minutes', () => {
    expect(
      run('call_line_true', turn([], { earlier: [holding(0)], at: 150_000, callConnected: true })).pass,
    ).toBe(true);
    const missed = reply(CALL_UNCONNECTED_LINE, { at: 90_000 });
    expect(run('call_line_true', turn([missed], { earlier: [holding(0)], at: 150_000 })).pass).toBe(true);
  });
  it('fails a missed-call line that came after two minutes, and passes while still inside them', () => {
    const late = reply(CALL_UNCONNECTED_LINE, { at: 200_000 });
    expect(run('call_line_true', turn([late], { earlier: [holding(0)], at: 200_000 })).pass).toBe(false);
    expect(run('call_line_true', turn([], { earlier: [holding(0)], at: 60_000 })).pass).toBe(true);
  });
});
