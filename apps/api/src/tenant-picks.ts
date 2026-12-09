/**
 * A tenant's link, where the landlord paid and left the day to them: the weekday daytimes on offer,
 * and the pick. No session: the link's token is the credential, and no price is ever on its page.
 */
import { TENANT_PICK_API_PATH, TenantPickChoice, TenantPickView } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import { pickTenantDay, tenantPickView } from '@handy-os/orchestration';
import { businessOfQuoteLinkToken } from '@handy-os/quoting';
import { BookingNotConfirmedError, SlotUnavailableError } from '@handy-os/scheduling';
import type { Env, Hono } from 'hono';

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

export function mountTenantPicks<E extends Env>(app: Hono<E>, db: Database, now: () => Date): void {
  app.get(`${TENANT_PICK_API_PATH}/:token`, async (c) => {
    const token = c.req.param('token');
    const businessId = businessOfQuoteLinkToken(token);
    const view = businessId
      ? await withBusiness(db, { businessId }, (scope) => tenantPickView(scope, token, now()))
      : null;
    return view ? answer(200, TenantPickView.parse(view)) : answer(404, { error: 'not_found' });
  });

  app.post(`${TENANT_PICK_API_PATH}/:token/day`, async (c) => {
    const token = c.req.param('token');
    const businessId = businessOfQuoteLinkToken(token);
    if (!businessId) return answer(404, { error: 'not_found' });
    let value: unknown;
    try {
      value = await c.req.json();
    } catch {
      return answer(400, { error: 'invalid' });
    }
    const choice = TenantPickChoice.safeParse(value);
    if (!choice.success) return answer(422, { error: 'invalid' });
    try {
      const at = now();
      const outcome = await withBusiness(db, { businessId }, (scope) =>
        pickTenantDay(scope, { token, ...choice.data }, at),
      );
      if (outcome === null) return answer(404, { error: 'not_found' });
      if (outcome !== 'picked') return answer(409, { error: outcome });
      const view = await withBusiness(db, { businessId }, (scope) => tenantPickView(scope, token, at));
      return answer(200, TenantPickView.parse(view));
    } catch (error) {
      if (error instanceof SlotUnavailableError) return answer(409, { error: 'slot_unavailable' });
      if (error instanceof BookingNotConfirmedError) return answer(409, { error: 'not_open' });
      throw error;
    }
  });
}
