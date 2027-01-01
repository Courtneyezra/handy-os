/**
 * The two things the harness lacks for a landlord who joins on the website: the website's own pages,
 * built as the deployment builds them, and a WhatsApp message arriving. The message goes through the
 * real inbound path, then the worker's own handler for the work it queued, run here because nothing
 * hosts the worker.
 */
import { randomUUID } from 'node:crypto';
import { receiveMessage } from '@handy-os/comms';
import type { FakeProviders } from '@handy-os/comms/testing';
import type { Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { createFakePaymentProvider } from '@handy-os/money';
import { queueHandlers } from '@handy-os/worker';
import { readSiteConfig, useSiteConfig } from '../../apps/website/src/config';
import { buildSite } from '../../apps/website/src/site';
import { webOrigin } from './addresses';

/** Where the website believes the app lives. The spec's browser sends it on to the harness. */
export const WEBSITE_APP_ADDRESS = 'app.handy.example.invalid';
const PAGES = '/__e2e/website';

export function landlordJoinDoors(deps: {
  db: Database;
  business: SeededBusiness;
  providers: FakeProviders;
  now: () => Date;
}): (request: Request, url: URL) => Promise<Response | null> {
  let site: Promise<Map<string, string | Uint8Array>> | undefined;
  const build = () => {
    useSiteConfig(
      readSiteConfig({
        WEBSITE_ADDRESS: 'handy.example.invalid',
        SITE_ADDRESS: WEBSITE_APP_ADDRESS,
        WEBSITE_BRAND_NAME: 'Handy Example',
        WEBSITE_STREET_ADDRESS: '1 Example Street, Exampleton, NG1 1AA',
        WEBSITE_MAIN_NUMBER: '+447700900123',
        WEBSITE_BUSINESS_ID: deps.business.businessId,
      }),
    );
    return buildSite();
  };
  return async (request, url) => {
    if (url.pathname.startsWith(`${PAGES}/`)) {
      const path = url.pathname.slice(PAGES.length + 1);
      const body = (await (site ??= build())).get(path);
      if (body === undefined) return new Response(null, { status: 404 });
      const type = path.endsWith('.js') ? 'text/javascript' : path.endsWith('.html') ? 'text/html' : '';
      return new Response(typeof body === 'string' ? body : Buffer.from(body), {
        headers: type ? { 'content-type': `${type}; charset=utf-8` } : {},
      });
    }
    if (url.pathname === '/__e2e/whatsapp' && request.method === 'POST') {
      const { from, body } = (await request.json()) as { from: string; body: string };
      const arrived = await receiveMessage(
        deps.db,
        deps.business,
        {
          channel: 'whatsapp',
          from: `whatsapp:${from}`,
          to: `whatsapp:${deps.business.businessPhone}`,
          body,
          providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
        },
        { now: deps.now },
      );
      const { turnId } = arrived as { turnId: string };
      const handlers = queueHandlers({
        db: deps.db,
        providers: deps.providers,
        comms: { providers: deps.providers, now: deps.now },
        payments: createFakePaymentProvider(),
        webBaseUrl: webOrigin,
      });
      await handlers['landlord.join'](
        {
          id: randomUUID(),
          businessId: deps.business.businessId,
          type: 'landlord.join',
          payload: { turnId },
          attempt: 1,
        },
        deps.now(),
      );
      const replies = deps.providers.messaging.sent.filter((message) => message.to.endsWith(from));
      return Response.json({ replies: replies.map((message) => message.body) });
    }
    return null;
  };
}
