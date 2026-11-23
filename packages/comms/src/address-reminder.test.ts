/**
 * The reminders a customer who has paid and not yet given her address hears (the founder's decision
 * of 23 Nov 2026): people first, the one thing we need, her link, light emojis, no price, signed
 * Handy Services. Whether one goes at all is proved on the API's door
 * (`apps/api/src/address-after-payment.test.ts`).
 */
import { describe, expect, it } from 'vitest';
import { addressReminderKey, addressReminderWords } from './address-reminder';

const LINK = 'https://app.example.invalid/q/tok123';

describe('addressReminderWords', () => {
  it('asks an hour on where we are coming, naming who is coming and the job', () => {
    expect(
      addressReminderWords({
        round: 'soon',
        firstName: 'Priya',
        handyman: 'Joel',
        job: 'kitchen tap',
        link: LINK,
      }),
    ).toBe(
      [
        'Hi Priya 👋 Thanks for booking your kitchen tap. One quick thing so *Joel* can be confirmed: where are we coming?',
        `Add it here, with any parking or access notes. It takes a few seconds:\n👉 ${LINK}`,
        'Handy Services',
      ].join('\n\n'),
    );
  });

  it('says the next morning that it is still needed, and reads without a name, a handyman or a job', () => {
    const words = addressReminderWords({
      round: 'morning',
      firstName: null,
      handyman: null,
      job: null,
      link: LINK,
    });
    expect(words.split('\n\n')[0]).toBe(
      'Morning ☀️ We still need the address for your job before your handyman can be confirmed.',
    );
    expect(words.endsWith('\n\nHandy Services')).toBe(true);
  });

  it('carries no price', () => {
    const words = addressReminderWords({
      round: 'soon',
      firstName: 'Priya',
      handyman: 'Joel',
      job: null,
      link: LINK,
    });
    expect(words).not.toMatch(/£\d/);
  });

  it('sends each round once a job', () => {
    expect(addressReminderKey('job-1', 'soon')).not.toBe(addressReminderKey('job-1', 'morning'));
  });
});
