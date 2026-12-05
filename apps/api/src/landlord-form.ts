/**
 * The form behind a landlord's link, apart from the routes: no session, because the link's token is
 * the credential. It says which business, and its hash which landlord; one replaced or run out
 * answers as one never made. It adds homes and tenants to that landlord and picks the days of their
 * homes' visits, and reads nobody else's.
 */
import {
  AddHomeListRequest,
  AddHomeRequest,
  HomeAddedView,
  HomeListView,
  LandlordBookVisitRequest,
  LandlordFormView,
  LANDLORD_FORM_API_PATH,
  partyActor,
  VisitDoneView,
} from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import { businessOfLandlordLink, LandlordRefusedError, landlordOfLink } from '@handy-os/identity';
import { HomeVisitNotFoundError, HomeVisitRefused } from '@handy-os/scheduling';
import type { Env, Hono } from 'hono';
import type { z } from 'zod';
import { bookOwnVisit, newHome, newHomeList, type LandlordDeps, type LandlordWriter } from './landlords';
import { landlordForm } from './views/landlords';

/** The largest body the form takes: the longest pasted list, with room for its encoding. */
const MAX_BYTES = 64 * 1024;

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

export function mountLandlordForm<E extends Env>(app: Hono<E>, db: Database, deps: LandlordDeps): void {
  const opened = async (token: string) => {
    const businessId = businessOfLandlordLink(token);
    if (!businessId) return null;
    const landlord = await withBusiness(db, { businessId }, (scope) =>
      landlordOfLink(scope, token, deps.now?.() ?? new Date()),
    );
    if (!landlord) return null;
    const writer: LandlordWriter = {
      context: { businessId },
      by: partyActor(landlord.partyId),
      createdFrom: 'web_form',
    };
    return { landlord, writer };
  };
  const notFound = () => answer(404, { error: 'not_found' });

  app.get(`${LANDLORD_FORM_API_PATH}/:token`, async (c) => {
    const link = await opened(c.req.param('token'));
    if (!link) return notFound();
    const view = await withBusiness(db, link.writer.context, (scope) =>
      landlordForm(scope, link.landlord, deps.now?.() ?? new Date()),
    );
    return answer(200, LandlordFormView.parse(view));
  });

  const post = <T>(
    name: string,
    body: z.ZodType<T>,
    response: z.ZodType,
    run: (writer: LandlordWriter, landlordId: string, request: T) => Promise<unknown>,
  ) =>
    app.post(`${LANDLORD_FORM_API_PATH}/:token/${name}`, async (c) => {
      const link = await opened(c.req.param('token') ?? '');
      if (!link) return notFound();
      if (!/^application\/json\b/i.test(c.req.header('content-type') ?? ''))
        return answer(415, { error: 'unsupported_media_type' });
      if (Number(c.req.header('content-length') ?? 0) > MAX_BYTES) return answer(413, { error: 'too_large' });
      const text = await c.req.text();
      if (Buffer.byteLength(text) > MAX_BYTES) return answer(413, { error: 'too_large' });
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        return answer(400, { error: 'invalid' });
      }
      const parsed = body.safeParse(value);
      if (!parsed.success) return answer(400, { error: 'invalid' });
      try {
        return answer(200, response.parse(await run(link.writer, link.landlord.id, parsed.data)));
      } catch (error) {
        if (error instanceof LandlordRefusedError || error instanceof HomeVisitRefused)
          return answer(422, { error: error.refusal });
        if (error instanceof HomeVisitNotFoundError) return notFound();
        throw error;
      }
    });
  post('homes', AddHomeRequest, HomeAddedView, (writer, id, request) =>
    newHome(db, writer, id, request, deps),
  );
  post('visits', LandlordBookVisitRequest, VisitDoneView, (writer, id, request) =>
    bookOwnVisit(db, writer, id, request, deps),
  );
  post('list', AddHomeListRequest, HomeListView, (writer, id, request) =>
    newHomeList(db, writer, id, request, deps),
  );
}
