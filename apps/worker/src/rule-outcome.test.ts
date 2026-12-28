/**
 * Intent: HAO-1117 review, "the decision record counts what a rule did, not which callbacks returned".
 * The answers are the shapes the handlers return today: a reminder's `ReminderResult`, a Feed alert's
 * counts, a checkout's and a recovery's words.
 */
import { describe, expect, it } from 'vitest';
import { ruleActed } from './rule-outcome';

describe('what counts as a rule having acted', () => {
  it.each([
    ['a reminder skipped because the invoice was paid first', { sent: 0, skipped: 'not_open' }],
    ['a Feed alert that chose nobody', { alerted: 0, outcomes: {} }],
    ['a checkout nothing closed', 'unchanged'],
    ['a retired clock', 'retired'],
    ['a call summary the model gave up on', 'gave_up'],
    ['a call summary that is switched off', 'skipped'],
    ['a recovery that raised no card', 'skipped'],
    ['an action the handler refused', false],
    ['a call whose caller was already gone', 'gone'],
    ['a night offer that was stale', 'stale'],
    ['a weekly question with nobody to send it to', 'not_sendable'],
    ['a night visit charge with nothing held to give back', 'nothing'],
    ['a night visit refund the provider refused', 'refused'],
  ])('does not count %s', (_what, answer) => {
    expect(ruleActed(answer)).toBe(false);
  });

  it.each([
    ['a reminder that sent two notices', { sent: 2, skipped: null }],
    ['a Feed alert that told three handymen', { alerted: 3, outcomes: { sent: 3 } }],
    ['an expired checkout', 'expired'],
    ['a night visit charge given back', 'refunded'],
    ['a recovery that raised its card', 'raised'],
    ['a call that rang', 'rang'],
    ['a night offer that passed to the next handyman', 'passed'],
    ['a handler that finished and answered nothing', undefined],
  ])('counts %s', (_what, answer) => {
    expect(ruleActed(answer)).toBe(true);
  });
});
