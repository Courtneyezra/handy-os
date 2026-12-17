import { LANDLORD_RECAP_API_PATH, LandlordRecapView } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import { businessOfInvitationToken } from '@handy-os/identity';
import { landlordRecapOfLink } from '@handy-os/orchestration';
import type { Env, Hono } from 'hono';

/** A recap link grants the recorded story, not access to the landlord's account. */
export function mountLandlordRecap<E extends Env>(app: Hono<E>, db: Database, now: () => Date): void {
  app.get(`${LANDLORD_RECAP_API_PATH}/:token`, async (c) => {
    const token = c.req.param('token');
    const businessId = businessOfInvitationToken(token);
    const view = businessId
      ? await withBusiness(db, { businessId }, (scope) => landlordRecapOfLink(scope, token, now()))
      : null;
    return new Response(JSON.stringify(view ? LandlordRecapView.parse(view) : { error: 'not_found' }), {
      status: view ? 200 : 404,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  });
}
