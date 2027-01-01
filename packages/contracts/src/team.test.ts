/**
 * Intent: HAO-1113 piece 6, the team skill's rules: a paperwork status and a quality score read from
 * the record. HAO-2037: the ask and the feedback fill one approved template each, so their words read
 * true for one paper or two and for one customer or many. Every date, number and line is typed here
 * from the rule as written, not read from the code.
 */
import { describe, expect, it } from 'vitest';
import {
  feedbackVariables,
  feedbackWords,
  nextPaperworkStep,
  nextQualityStep,
  paperworkAskVariables,
  paperworkAskWords,
  paperworkOf,
  qualityOf,
  scoreStands,
} from './team';

const TODAY = '2027-03-01';
const whole = { insuredUntil: '2027-10-01', gasCard: null, taxProfile: true, cis: true };

describe('paperworkOf', () => {
  it('is clear when every paper is in order', () => {
    expect(paperworkOf(whole, TODAY).status).toBe('clear');
  });

  it('calls insurance ending 30 days on expiring, 31 days on clear, and the day before today lapsed', () => {
    expect(paperworkOf({ ...whole, insuredUntil: '2027-03-31' }, TODAY).status).toBe('expiring');
    expect(paperworkOf({ ...whole, insuredUntil: '2027-04-01' }, TODAY).status).toBe('clear');
    expect(paperworkOf({ ...whole, insuredUntil: '2027-03-01' }, TODAY).status).toBe('expiring');
    expect(paperworkOf({ ...whole, insuredUntil: '2027-02-28' }, TODAY).status).toBe('lapsed');
  });

  it('takes the worst state: lapsed over missing over expiring', () => {
    const reading = paperworkOf(
      {
        insuredUntil: '2027-02-28',
        gasCard: { registrationEndsOn: '2027-03-10', checked: true },
        taxProfile: false,
        cis: true,
      },
      TODAY,
    );
    expect(reading.items).toEqual([
      { item: 'insurance', state: 'lapsed', endsOn: '2027-02-28' },
      { item: 'gas_safe', state: 'expiring', endsOn: '2027-03-10' },
      { item: 'tax_profile', state: 'missing' },
      { item: 'cis', state: 'clear' },
    ]);
    expect(reading.status).toBe('lapsed');
    expect(paperworkOf({ ...whole, taxProfile: false }, TODAY).status).toBe('missing');
    expect(paperworkOf({ ...whole, insuredUntil: null }, TODAY).status).toBe('missing');
  });

  it('counts a Gas Safe card whose check lapsed as lapsed, and lists no gas paper for a handyman with no card', () => {
    const lapsed = paperworkOf(
      { ...whole, gasCard: { registrationEndsOn: '2028-01-01', checked: false } },
      TODAY,
    );
    expect(lapsed.items.find((one) => one.item === 'gas_safe')?.state).toBe('lapsed');
    expect(paperworkOf(whole, TODAY).items.map((one) => one.item)).toEqual([
      'insurance',
      'tax_profile',
      'cis',
    ]);
  });
});

describe('nextPaperworkStep', () => {
  const now = new Date('2027-03-01T10:00:00Z');
  const expiring = paperworkOf({ ...whole, insuredUntil: '2027-03-15' }, TODAY);
  const kept = { keptStatus: 'expiring' as const, askedAt: null, askedFor: [] };

  it('keeps a changed status before anything else', () => {
    expect(nextPaperworkStep(expiring, { ...kept, keptStatus: 'clear' }, now)).toEqual({
      step: 'keep_status',
    });
  });

  it('asks for a paper he can send, and waits 14 days before asking again', () => {
    expect(nextPaperworkStep(expiring, kept, now)).toEqual({ step: 'ask', items: ['insurance'] });
    const asked = { ...kept, askedAt: new Date('2027-02-15T10:00:00Z'), askedFor: ['insurance' as const] };
    expect(nextPaperworkStep(expiring, asked, now)).toEqual({ step: 'ask', items: ['insurance'] });
    expect(
      nextPaperworkStep(expiring, { ...asked, askedAt: new Date('2027-02-16T10:00:00Z') }, now),
    ).toBeNull();
  });

  it('never asks for CIS or the tax profile, which Ben verifies', () => {
    const missing = paperworkOf({ ...whole, cis: false, taxProfile: false }, TODAY);
    expect(
      nextPaperworkStep(missing, { keptStatus: 'missing', askedAt: null, askedFor: [] }, now),
    ).toBeNull();
  });
});

describe('qualityOf', () => {
  it('gives no score for two jobs', () => {
    expect(qualityOf({ jobs: 2, happy: 2, notHappy: 0, complaints: 0, failedChecks: 0 })).toEqual({
      score: null,
      band: null,
    });
  });

  it('scores what is left of his jobs: 3 jobs, 1 not happy and 1 complaint is 42', () => {
    expect(qualityOf({ jobs: 3, happy: 2, notHappy: 1, complaints: 1, failedChecks: 0 })).toEqual({
      score: 42,
      band: 'watch',
    });
  });

  it('draws the band lines at 90 and 70 and never goes below 0', () => {
    expect(qualityOf({ jobs: 10, happy: 9, notHappy: 1, complaints: 0, failedChecks: 0 })).toEqual({
      score: 90,
      band: 'strong',
    });
    expect(qualityOf({ jobs: 10, happy: 7, notHappy: 3, complaints: 0, failedChecks: 0 })).toEqual({
      score: 70,
      band: 'steady',
    });
    expect(qualityOf({ jobs: 3, happy: 0, notHappy: 3, complaints: 5, failedChecks: 0 }).score).toBe(0);
  });
});

describe('nextQualityStep', () => {
  const now = new Date('2027-03-08T10:00:00Z');
  const reading = { score: 90, band: 'strong' as const };
  const history = {
    scoredAt: new Date('2027-03-08T09:00:00Z'),
    scoredWith: 90,
    feedbackAt: new Date('2027-03-01T10:00:00Z'),
    newSinceFeedback: 1,
  };

  it('scores again after a week or when the number moved', () => {
    expect(nextQualityStep(reading, { ...history, scoredAt: new Date('2027-03-01T10:00:00Z') }, now)).toEqual(
      { step: 'score' },
    );
    expect(nextQualityStep(reading, { ...history, scoredWith: 80 }, now)).toEqual({ step: 'score' });
  });

  it('gives feedback only when something is new and a week has passed', () => {
    expect(nextQualityStep(reading, history, now)).toEqual({ step: 'give_feedback' });
    expect(nextQualityStep(reading, { ...history, newSinceFeedback: 0 }, now)).toBeNull();
    expect(
      nextQualityStep(reading, { ...history, feedbackAt: new Date('2027-03-02T10:00:00Z') }, now),
    ).toBeNull();
    expect(nextQualityStep({ score: null, band: null }, history, now)).toBeNull();
  });
});

// Intent: HAO-2038. Oversee and the 8am brief show a score as his score now only while the skill still
// keeps it: it rescores weekly, so a score more than eight days old is one it stopped keeping.
describe('scoreStands', () => {
  const scoredAt = new Date('2027-03-01T09:00:00Z');
  it('stands for eight days after it was kept, and not an hour past that', () => {
    expect(scoreStands(scoredAt, new Date('2027-03-09T09:00:00Z'))).toBe(true);
    expect(scoreStands(scoredAt, new Date('2027-03-09T10:00:00Z'))).toBe(false);
  });
});

describe('the fixed words', () => {
  it('ask for both papers in one line', () => {
    expect(paperworkAskVariables('Dave', ['insurance', 'gas_safe'])).toEqual({
      '1': 'Dave',
      '2': 'insurance certificate and Gas Safe card',
    });
    expect(paperworkAskWords('Dave', ['insurance', 'gas_safe'])).toBe(
      "Hi Dave, it's Handy Services. We need an up-to-date copy of your insurance certificate and Gas Safe card for your file. Please reply here with a photo and Ben will check what you send.",
    );
  });

  it('give feedback with the counts, and say nothing of pay or of work to come', () => {
    const words = feedbackWords('Dave', { jobs: 5, happy: 5, notHappy: 0, complaints: 0, failedChecks: 0 });
    expect(words).toBe(
      "Hi Dave, it's Handy Services with your feedback from the last 90 days. You completed 5 jobs: 5 customers signed off happy. Reply here if you want to talk any of it through.",
    );
  });

  it('count one customer and one complaint in the singular', () => {
    expect(
      feedbackVariables(null, { jobs: 3, happy: 1, notHappy: 0, complaints: 1, failedChecks: 0 }),
    ).toEqual({ '1': 'there', '2': '3', '3': '1 customer signed off happy, and 1 complaint came in' });
  });
});
