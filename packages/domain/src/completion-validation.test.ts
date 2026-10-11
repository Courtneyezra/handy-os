import { expect, it } from 'vitest';
import { validateCompletion } from './completion-validation';

const ready = {
  handymanSigned: true,
  customerSigned: true,
  customerHappy: true,
  openExceptions: 0,
  evidenceFailures: [],
};
it('passes both sign-offs and evidence without a desk approval input', () => {
  expect(validateCompletion(ready)).toEqual({ passed: true, failures: [] });
});
it.each([
  [{ handymanSigned: false }, 'handyman_sign_off'],
  [{ customerSigned: false }, 'customer_sign_off'],
  [{ customerHappy: false }, 'customer_not_happy'],
  [{ openExceptions: 1 }, 'open_exceptions'],
  [{ evidenceFailures: ['photo_finished'] }, 'photo_finished'],
] as const)(
  'holds missing sign-offs, unhappy verdicts, open exceptions and missing evidence',
  (patch, failure) => {
    expect(validateCompletion({ ...ready, ...patch })).toEqual({ passed: false, failures: [failure] });
  },
);
