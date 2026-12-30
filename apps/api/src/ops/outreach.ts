/**
 * A person names a partner or a friend a customer asked us to contact. That is all a person does for
 * outreach before the call: the Handy agent does the messaging from here (`apps/worker/src/outreach.ts`).
 * A staff member who may reply to customers may name one; the prospect's file starts under their name.
 */
import { partyActor } from '@handy-os/contracts';
import { addProspect } from '@handy-os/orchestration';
import { opsWrite, type OpsContext } from './serve';

export function mountOutreach(ctx: OpsContext): void {
  opsWrite(ctx, 'outreachProspect', ({ scope, principal, now, body }) =>
    addProspect(scope, body as Parameters<typeof addProspect>[1], partyActor(principal.partyId), now),
  );
}
