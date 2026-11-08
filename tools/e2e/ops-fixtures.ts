/** Synthetic reviewed cases: promotion reads the real decision log, without model calls. */
import { randomUUID } from 'node:crypto';
import { partyActor, systemActor } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { createCaseFile, recordAgentDecision, reviewAgentDecision } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';

export async function seedLadderPromotion(db: Database, business: SeededBusiness) {
  await withBusiness(db, business, async (scope) => {
    // Promotion counts distinct reviewed cases, not repeated decisions on one case.
    for (let index = 0; index < 100; index++) {
      const at = new Date(Date.parse('2026-10-01T08:00:00Z') + index * 60_000);
      const { file } = openConversation(
        { personId: business.parties.customer, text: 'Synthetic out-of-scope enquiry.' },
        { now: () => at, newId: () => randomUUID() },
      );
      await createCaseFile(scope, {
        file,
        conversationId: business.conversationId,
        partyId: business.parties.customer,
        jobId: null,
        by: systemActor('iphone-ops-fixture'),
      });
      const decision = await recordAgentDecision(scope, {
        caseFileId: file.id,
        agent: 'lead',
        action: 'transition.not_serviceable',
        arguments: { category: 'plumbing_minor' },
        rationale: 'This synthetic work is outside the service catalogue.',
        autonomy: 'approve',
        at,
        idempotencyKey: `iphone-promotion:${index}`,
      });
      await reviewAgentDecision(scope, {
        caseFileId: file.id,
        decisionEventId: decision.id,
        verdict: 'approved',
        by: partyActor(business.parties.operator),
        at: new Date(at.getTime() + 30_000),
      });
    }
  });
}
