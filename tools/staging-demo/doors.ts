/**
 * The doors the demo loop walks on staging: the web form, the quote link, Stripe's test-mode
 * payment, the demo handyman's routes and the record's own reads. Each one acts through the
 * product's own route and then waits for the product to show the stage reached.
 *
 * Nothing here is sent to a person: the customer is the invented pair the form admits
 * (STAGING_DEMO_CUSTOMER), which staging's providers refuse to message.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  formEnquiryPath,
  PICKS_QUOTE_PAGE_ROUTES,
  QUOTE_PAGE_ROUTES,
  QuotePicksView,
  QuoteWalletCheckoutStarted,
  STAGING_DEMO_CUSTOMER,
} from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import { JOURNEY_MEDIA_DIR } from '@handy-os/evals';
import { sql } from 'drizzle-orm';
import { Stuck, type DemoDoors } from './run';

export interface LiveEnv {
  businessId: string;
  webBaseUrl: string;
  db: Database;
  /** The demo handyman's Clerk user id (`STAGING_CLERK_CONTRACTOR_SUBJECT`). */
  handymanSubject: string;
  /** Staging's Clerk development secret key: it mints the demo handyman's session. */
  clerkSecretKey: string;
  /** Stripe test-mode secret key; refused earlier unless it starts `sk_test_`. */
  stripeSecretKey: string;
  fetch?: typeof fetch;
  /** Opens a hosted Stripe page in a browser and pays it with the 4242 test card. */
  payHostedPage: (url: string) => Promise<void>;
  timeoutMs?: number;
  everyMs?: number;
}

const rowsOf = <T>(result: unknown): T[] => (result as { rows: T[] }).rows;

export function liveDoors(env: LiveEnv): DemoDoors {
  const f = env.fetch ?? fetch;
  const business = env.businessId;
  const web = env.webBaseUrl.replace(/\/$/, '');
  const timeoutMs = env.timeoutMs ?? 8 * 60_000;
  const everyMs = env.everyMs ?? 5_000;
  const read = async <T>(query: ReturnType<typeof sql>) =>
    rowsOf<T>(await withBusiness(env.db, { businessId: business }, (scope) => scope.tx.execute(query)));

  async function until<T>(
    what: string,
    look: () => Promise<T | null | undefined | false>,
    limitMs = timeoutMs,
  ): Promise<T> {
    const stop = Date.now() + limitMs;
    for (;;) {
      const found = await look();
      if (found) return found;
      if (Date.now() > stop)
        throw new Stuck(`nothing showed ${what} within ${Math.round(limitMs / 1000)} seconds`);
      await new Promise((resolve) => setTimeout(resolve, everyMs));
    }
  }

  async function call(path: string, init: RequestInit & { json?: unknown } = {}, expected = [200, 201]) {
    const res = await f(`${web}${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', ...init.headers },
      ...(init.json === undefined ? {} : { body: JSON.stringify(init.json) }),
    });
    const text = await res.text();
    if (!expected.includes(res.status))
      throw new Stuck(
        `staging API answered ${res.status}${text.includes('"sender not allowlisted"') ? ': sender not allowlisted' : ''}`,
      );
    return text ? (JSON.parse(text) as unknown) : null;
  }

  const state: { jobId?: string; token?: string; handyman?: string; auth?: Record<string, string> } = {};

  const jobOfToday = (since: Date) =>
    read<{ job_id: string; token: string | null }>(sql`
      select j.id as job_id, l.token
      from jobs j
      join party_identifiers i on i.business_id = j.business_id and i.party_id = j.customer_party_id
        and i.kind = 'phone_e164' and i.value = ${STAGING_DEMO_CUSTOMER.phone}
      left join quotes q on q.business_id = j.business_id and q.job_id = j.id
      left join quote_links l on l.business_id = q.business_id and l.quote_id = q.id
      where j.business_id = ${business} and j.created_at >= ${since.toISOString()}
      order by j.created_at desc limit 1`);

  async function clerkToken(): Promise<string> {
    if (!env.clerkSecretKey || !env.handymanSubject)
      throw new Stuck(
        'CLERK_SECRET_KEY and STAGING_CLERK_CONTRACTOR_SUBJECT are not set, so the demo handyman cannot be acted for',
      );
    const clerk = async (path: string, body: unknown) => {
      const res = await f(`https://api.clerk.com/v1${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${env.clerkSecretKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Stuck(`Clerk ${path} answered ${res.status}`);
      return (await res.json()) as Record<string, string>;
    };
    const session = await clerk('/sessions', { user_id: env.handymanSubject });
    return (await clerk(`/sessions/${session.id}/tokens`, {})).jwt!;
  }

  const asHandyman = async (key: keyof typeof API_ROUTES, body?: unknown, documentId?: string) => {
    const path = API_ROUTES[key].path
      .replace(':jobId', state.jobId!)
      .replace(':documentId', documentId ?? '');
    state.auth ??= { authorization: `Bearer ${await clerkToken()}`, [BUSINESS_HEADER]: business };
    return call(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: state.auth,
      json: body ?? undefined,
    });
  };

  return {
    async enquiry(context) {
      await call(
        formEnquiryPath(business),
        {
          method: 'POST',
          json: {
            submissionId: randomUUID(),
            name: context.name,
            phone: STAGING_DEMO_CUSTOMER.phone,
            email: STAGING_DEMO_CUSTOMER.email,
            postcode: 'NG1 5FS',
            message:
              'Hello, the cold tap in my kitchen has started dripping and the handle is loose. Could someone fix it? I am at 14 Invented Row, Nottingham NG1 5FS.',
          },
        },
        [200, 201],
      );
      return 'the web form took the enquiry';
    },
    async scoped(context) {
      const [row] = await until('the desk opening a job', async () => {
        const rows = await jobOfToday(context.startedAt);
        return rows.length ? rows : null;
      });
      state.jobId = row!.job_id;
      return `job ${row!.job_id} opened`;
    },
    async priced(context) {
      // The link is made only once the price's send wait is over (`quoting.send_wait`, at most 8
      // minutes unless the founder lengthened it), so this step allows that wait on top.
      const [row] = await until(
        'Handy’s price on the job',
        async () => {
          const rows = (await jobOfToday(context.startedAt)).filter((r) => r.token);
          return rows.length ? rows : null;
        },
        timeoutMs + 8 * 60_000,
      );
      state.token = row!.token!;
      return 'a quote with its link is on the job';
    },
    async quote_link() {
      const picks = QuotePicksView.parse(
        await call(PICKS_QUOTE_PAGE_ROUTES.picks.replace(':token', state.token!)),
      );
      if (picks.mode !== 'instant' || !picks.instant)
        throw new Stuck('the quote page offers a guide range, not a price to book');
      return `the link shows ${picks.instant.days.length} bookable days`;
    },
    async paid_and_booked() {
      const picks = QuotePicksView.parse(
        await call(PICKS_QUOTE_PAGE_ROUTES.picks.replace(':token', state.token!)),
      );
      const day = picks.instant?.days[0];
      if (!day) throw new Stuck('no bookable day on the quote page');
      const started = QuoteWalletCheckoutStarted.parse(
        await call(PICKS_QUOTE_PAGE_ROUTES.bookInstant.replace(':token', state.token!), {
          method: 'POST',
          json: { day: day.day, slot: day.slots[0], paymentOption: 'deposit_then_balance', wallet: true },
        }),
      );
      const intent = started.clientSecret.split('_secret_')[0]!;
      const res = await f(`https://api.stripe.com/v1/payment_intents/${intent}/confirm`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${env.stripeSecretKey}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ payment_method: 'pm_card_visa', return_url: web }).toString(),
      });
      if (!res.ok) throw new Stuck(`Stripe test-mode confirm answered ${res.status}`);
      state.handyman = await until(
        'the demo handyman holding the job',
        async () =>
          (
            await read<{ contractor_party_id: string }>(sql`
            select contractor_party_id from assignments
            where business_id = ${business} and job_id = ${state.jobId} and role = 'lead' and released_at is null`)
          )[0]?.contractor_party_id,
      );
      return `paid ${started.amountPence} pence in test mode; booked for ${day.day}`;
    },
    async on_my_way() {
      await asHandyman('jobProgress', { step: 'on_my_way' });
      return 'the handyman is on his way';
    },
    async arrived() {
      await asHandyman('jobProgress', { step: 'arrived' });
      return 'the handyman has arrived';
    },
    async completed() {
      const tasks = await read<{ id: string }>(
        sql`select id from tasks where business_id = ${business} and job_id = ${state.jobId}`,
      );
      const bytes = readFileSync(`${JOURNEY_MEDIA_DIR}/dripping-tap.jpg`);
      for (const task of tasks)
        for (const kind of ['before', 'after']) {
          const upload = API_ROUTES.jobFileUpload.response.parse(
            await asHandyman('jobFileUpload', {
              kind,
              taskId: task.id,
              contentType: 'image/jpeg',
              byteLength: bytes.byteLength,
              sha256: createHash('sha256').update(bytes).digest('hex'),
            }),
          );
          if (!('uploadUrl' in upload)) throw new Stuck('the store did not ask for a new photo');
          const put = await f(upload.uploadUrl, {
            method: 'PUT',
            headers: { 'content-type': 'image/jpeg' },
            body: bytes,
          });
          if (!put.ok) throw new Stuck(`the photo upload answered ${put.status}`);
          await asHandyman('jobFileStored', {}, upload.documentId);
        }
      await asHandyman('jobComplete', { verdict: 'happy', nothingToReport: true });
      await call(QUOTE_PAGE_ROUTES.completion.replace(':token', state.token!), {
        method: 'POST',
        json: { verdict: 'happy' },
      });
      return `${tasks.length} tasks photographed, completed and signed off`;
    },
    async balance_paid() {
      const [invoice] = await until('a balance invoice', async () => {
        const rows = await read<{ url: string | null }>(sql`
          select balance_pay_url as url from invoices
          where business_id = ${business} and job_id = ${state.jobId} and balance_provider_reference is not null`);
        return rows.length ? rows : null;
      });
      if (!invoice!.url) throw new Stuck('the balance invoice has no payment page');
      await env.payHostedPage(invoice!.url);
      await until('the balance paid', async () => {
        const rows = await read<{ status: string }>(
          sql`select status from invoices where business_id = ${business} and job_id = ${state.jobId}`,
        );
        return rows.length > 0 && rows.every((r) => r.status === 'paid');
      });
      return 'the balance is paid in test mode';
    },
    async aftercare() {
      // Aftercare asks a day after a job is done, so this stage reads yesterday's demo job.
      const [row] = await read<{ n: number }>(sql`
        select count(*)::int as n from events e join jobs j on j.business_id = e.business_id and j.id = e.job_id
        join parties p on p.business_id = j.business_id and p.id = j.customer_party_id
        where e.business_id = ${business} and e.type = 'agent.decided' and e.payload->>'tool' = 'check_in_after_job'
          and p.display_name like 'Demo loop %'`);
      if (!row?.n) throw new Stuck('aftercare has not yet decided a check-in on any earlier demo job');
      return `aftercare has decided ${row.n} check-in(s) on earlier demo jobs`;
    },
  };
}
