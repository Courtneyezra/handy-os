/**
 * The email conversation's signed journey, played from its file under packages/evals/journeys as
 * written: a customer who emails the business is answered by email, her answer by email stays on the
 * one conversation, and her price link reaches her by email. Her emails go through the real email
 * intake and the desk's replies through the one gate; the models are scripted, so this proves what the
 * Handy agent and its gates do with the signed words, not what a live model writes.
 *
 * Intent: email is a channel of the one Handy agent, as WhatsApp and SMS are (rulebook F1 and F5).
 */
import { describe, expect, it } from 'vitest';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { loadJourneys, playJourney } from '@handy-os/evals';
import { createV1Door } from './v1-door';

const journey = loadJourneys().journeys.find((j) => j.id === 'email-enquiry-quoted-by-email');

describe('the email conversation’s signed journey', () => {
  it('opens on an email and cites the email rule', () => {
    expect(journey?.start?.door).toBe('email');
    expect(journey?.rules).toContain('F5');
  });

  it('plays as signed', async () => {
    const isolated = await createTestDatabase();
    try {
      const seeded = (await seedTestBusinesses(isolated.db)).first;
      const report = await playJourney(
        createV1Door(isolated.db, seeded, isolated.admin, { quoteAsReply: true }),
        journey!,
      );
      expect(report.failures).toEqual([]);
    } finally {
      await isolated.close();
    }
  }, 180_000);
});
