/**
 * Synthetic scoping proof (PRD.md requirements 11 and 12): invented customers whose enquiry jobs are
 * held at the scoping gate, each with a conversation Ben can take and a held card on his queue.
 */
import { randomUUID } from 'node:crypto';
import { ensureConversation } from '@handy-os/comms';
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { createCaseFile, openEnquiryJob, raiseException, setStage } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { createParty } from '@handy-os/identity';

const by = systemActor('iphone-fixture');

/** One invented customer's enquiry, its case at scoping with a job type and a location, and its held card. */
export async function seedScopingCase(
  db: Database,
  business: SeededBusiness,
  input: { name: string; now: Date },
): Promise<string> {
  return withBusiness(db, business, async (scope) => {
    const partyId = await createParty(scope, { displayName: input.name, createdFrom: 'staff', by });
    const { conversationId } = await ensureConversation(scope, partyId, by);
    const { jobId } = await openEnquiryJob(scope, { customerPartyId: partyId, by });
    const { file } = openConversation(
      { personId: partyId, text: 'The kitchen tap leaks at the base and I cannot tell what kind it is.' },
      {
        now: () => input.now,
        newId: (prefix) => (prefix === 'case' ? randomUUID() : `${prefix}_${randomUUID()}`),
      },
    );
    file.job.type = 'kitchen tap leak';
    file.job.location = 'NG9 2AB';
    const moved = setStage(file, 'scoping', 'synthetic fixture', { now: () => input.now });
    if (!moved.ok) throw new Error(moved.reason);
    await createCaseFile(scope, { file, conversationId, partyId, jobId, by });
    await raiseException(scope, {
      jobId,
      conversationId,
      kind: 'held',
      reason: 'scoping_stalled',
      context: {},
      key: `held:scoping_stalled:${file.id}`,
      by,
      at: input.now,
    });
    return jobId;
  });
}
