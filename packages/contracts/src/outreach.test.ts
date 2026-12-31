/**
 * Intent: the captain's direction that the agent messages prospects itself and a person gets the call only
 * once the stage is ready (HAO-1113 piece 7), with the journeys he ticked on HAO-1128: win back past customers,
 * a partner such as a letting agent, and a customer referring a friend.
 */
import { describe, expect, it } from 'vitest';
import {
  nextOutreachStep,
  OUTREACH_TIMING,
  outreachStage,
  outreachWords,
  type OutreachFacts,
} from './outreach';

const at = (iso: string) => new Date(iso);
const facts = (over: Partial<OutreachFacts>): OutreachFacts => ({
  kind: 'partner',
  messagedAt: [],
  repliedAt: null,
  askedForCall: false,
  wonJob: false,
  handedOverAt: null,
  closedReason: null,
  ...over,
});

describe('where a prospect stands', () => {
  it('reads each stage from what the record holds', () => {
    expect(outreachStage(facts({}))).toBe('new');
    expect(outreachStage(facts({ messagedAt: [at('2026-12-01T09:00:00Z')] }))).toBe('messaged');
    expect(
      outreachStage(facts({ messagedAt: [at('2026-12-01T09:00:00Z'), at('2026-12-06T09:00:00Z')] })),
    ).toBe('followed_up');
    expect(outreachStage(facts({ closedReason: 'no_reply' }))).toBe('closed');
  });

  it('is ready for a call when a partner or a referral asked to be rung, and only replied for a past customer or a reply wanting email', () => {
    const replied = {
      messagedAt: [at('2026-12-01T09:00:00Z')],
      repliedAt: at('2026-12-02T10:00:00Z'),
      askedForCall: true,
    };
    expect(outreachStage(facts({ kind: 'partner', ...replied, askedForCall: false }))).toBe('replied');
    expect(outreachStage(facts({ kind: 'partner', ...replied }))).toBe('ready');
    expect(outreachStage(facts({ kind: 'referral', ...replied }))).toBe('ready');
    expect(outreachStage(facts({ kind: 'win_back', ...replied }))).toBe('replied');
  });
});

describe('the next step', () => {
  const sent = at('2026-12-01T09:00:00Z');
  const day = (n: number) => new Date(sent.getTime() + n * 86_400_000);

  it('sends the first message to a new prospect, then waits out the quiet days before the follow-up', () => {
    expect(nextOutreachStep(facts({}), sent)).toEqual({ step: 'message', number: 1 });
    expect(
      nextOutreachStep(facts({ messagedAt: [sent] }), day(OUTREACH_TIMING.followUpAfterDays - 1)),
    ).toBeNull();
    expect(nextOutreachStep(facts({ messagedAt: [sent] }), day(OUTREACH_TIMING.followUpAfterDays))).toEqual({
      step: 'message',
      number: 2,
    });
  });

  it('closes a silent prospect a week after the follow-up, and never a day sooner', () => {
    const both = [sent, day(5)];
    expect(nextOutreachStep(facts({ messagedAt: both }), day(11))).toBeNull();
    expect(nextOutreachStep(facts({ messagedAt: both }), day(12))).toEqual({
      step: 'close',
      reason: 'no_reply',
    });
  });

  it('hands a ready prospect to a person once, and asks a past customer’s reply of nobody', () => {
    const replied = { messagedAt: [sent], repliedAt: day(1), askedForCall: true };
    expect(nextOutreachStep(facts({ kind: 'referral', ...replied }), day(1))).toEqual({
      step: 'hand_over_call',
    });
    expect(
      nextOutreachStep(facts({ kind: 'referral', ...replied, handedOverAt: day(1) }), day(2)),
    ).toBeNull();
    expect(nextOutreachStep(facts({ kind: 'win_back', ...replied }), day(1))).toBeNull();
    expect(nextOutreachStep(facts({ kind: 'partner', ...replied, askedForCall: false }), day(1))).toBeNull();
  });

  it('closes a prospect as won as soon as a job opens, even one a person was about to ring', () => {
    expect(nextOutreachStep(facts({ kind: 'win_back', messagedAt: [sent], wonJob: true }), day(2))).toEqual({
      step: 'close',
      reason: 'won',
    });
    expect(
      nextOutreachStep(
        facts({ messagedAt: [sent], repliedAt: day(1), askedForCall: true, wonJob: true }),
        day(1),
      ),
    ).toEqual({
      step: 'close',
      reason: 'won',
    });
  });

  it('does nothing for a closed file', () => {
    expect(nextOutreachStep(facts({ closedReason: 'stopped', messagedAt: [sent] }), day(30))).toBeNull();
  });
});

describe('the fixed words', () => {
  it('greet by first name, say who we are and always offer a way to stop', () => {
    for (const kind of ['win_back', 'partner', 'referral'] as const)
      for (const step of [1, 2] as const) {
        const { subject, body } = outreachWords(kind, step, 'Dana');
        expect(subject.length).toBeGreaterThan(0);
        expect(body.startsWith("Hi Dana, it's Handy Services.")).toBe(true);
        expect(body).toContain("If you'd rather not hear from us, just say so and we won't write again.");
      }
    expect(outreachWords('win_back', 1, null).body.startsWith("Hi there, it's Handy Services.")).toBe(true);
  });

  it('promise no price, no discount and never say a machine wrote them', () => {
    for (const kind of ['win_back', 'partner', 'referral'] as const) {
      const text = outreachWords(kind, 1, 'Dana').body;
      expect(text).not.toMatch(/£|\d%|discount|free\b|\bAI\b|\bbot\b/i);
    }
  });
});
