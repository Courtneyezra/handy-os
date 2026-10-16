/** Synthetic quote-review proof: engine-priced offer and licensed stock photos in the memory store. */
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { appendEvent, schema, withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { systemActor } from '@handy-os/contracts';
import type { ObjectStore } from '@handy-os/money';
import { draftQuoteFromIntake } from '@handy-os/quoting';
import { createFakeModel, createFakeRunner } from '@handy-os/quoting/testing';

export async function seedQuoteReviewFixtures(
  db: Database,
  business: SeededBusiness,
  input: { offeredJobId: string; draftJobId: string; photos: ObjectStore },
) {
  // Dashboard fixtures carry a generic priced line already. Revise this synthetic scope so the
  // engine drafts the door work instead of returning that scope's idempotent placeholder.
  await withBusiness(db, business, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ scopeVersion: 2 })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, input.offeredJobId)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      subjectId: input.offeredJobId,
      jobId: input.offeredJobId,
      actor: systemActor('synthetic-quote-review'),
      payload: { scopeVersion: 2 },
      idempotencyKey: `synthetic-quote-scope:${input.offeredJobId}`,
    });
  });
  await draftQuoteFromIntake(
    db,
    business,
    {
      jobId: input.offeredJobId,
      intakeLines: [
        {
          lineId: 'doors',
          title: 'Hang three internal doors',
          category: 'door_fitting',
          assumptions: ['The frames are sound.', 'The doors are supplied.', 'No changes to the openings.'],
          notIncluded: ['Painting the doors.'],
        },
        { lineId: 'handles', title: 'Fit handles and latches', category: 'carpentry' },
      ],
    },
    {
      llm: createFakeModel({ priceFor: (id) => (id === 'doors' ? 30_000 : 7_500) }),
      runner: createFakeRunner(async (call) => {
        await call('submit_build', {
          lines: [
            { lineIndex: 0, time: { minutes: 240, confidence: 'high' } },
            { lineIndex: 1, time: { minutes: 60, confidence: 'high' } },
          ],
        });
      }),
      retryDelayMs: 0,
    },
  );
  // CC0 tap photograph and public-domain grout photograph; sources in journeys/media/README.md.
  // They are labelled as job photos, never evidence for a particular assumption or fix.
  for (const file of ['dripping-tap.jpg', 'mould-on-grout.jpg']) {
    const bytes = await readFile(new URL(`../../packages/evals/journeys/media/${file}`, import.meta.url));
    const id = randomUUID();
    const storageKey = `synthetic-quote-review/${input.draftJobId}/${file}`;
    await input.photos.put(storageKey, bytes, 'image/jpeg');
    await withBusiness(db, business, async (scope) => {
      await scope.tx.insert(schema.documents).values({
        id,
        businessId: scope.businessId,
        jobId: input.draftJobId,
        kind: 'customer_photo',
        storageKey,
        durability: 'local_only',
        retentionClass: 'job_record',
      });
      await appendEvent(scope, {
        type: 'document.recorded',
        subjectId: id,
        jobId: input.draftJobId,
        actor: systemActor('synthetic-quote-review'),
        payload: { kind: 'customer_photo' },
        idempotencyKey: `synthetic-photo:${id}`,
      });
    });
  }
}
