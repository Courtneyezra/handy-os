/** The quote page's client: the link is the credential, and every answer is held to the contract. */
import { QUOTE_PAGE_ROUTES, QuotePageView, type QuoteCheckoutRequest } from '@handy-os/contracts';
import { describe, expect, it } from 'vitest';
import { createQuoteClient, QuoteFailure } from './api';

const TOKEN = 'quote-token-1';
const VIEW = QuotePageView.parse({
  state: 'open',
  business: { name: 'Handy Services', vatNumber: 'GB000000009', whatsapp: '+447700900123' },
  customerFirstName: 'Test',
  handymanName: 'Sam',
  jobTitle: 'Fix the tap',
  quote: null,
  priceLockedUntil: null,
  canRefresh: false,
  dates: [],
  checkout: null,
  booking: null,
  extraWork: null,
});

interface Call {
  url: string;
  method: string;
  body: string | undefined;
  headers: Record<string, string>;
}

const answering = (response: () => Response | Promise<Response>) => {
  const calls: Call[] = [];
  const fake = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(url),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
      headers: init?.headers as Record<string, string>,
    });
    return response();
  }) as typeof fetch;
  return { fetch: fake, calls };
};

const failure = (work: Promise<unknown>) =>
  work.then(
    () => {
      throw new Error('expected the quote page’s request to fail');
    },
    (thrown: unknown) => {
      expect(thrown).toBeInstanceOf(QuoteFailure);
      return thrown as QuoteFailure;
    },
  );

const clientFor = (fetch: typeof globalThis.fetch) =>
  createQuoteClient({ token: TOKEN, baseUrl: 'https://api.example.invalid', fetch });

describe('the quote page’s client', () => {
  it('opens with a post, then reads with a get, and carries no session', async () => {
    const api = answering(() => Response.json(VIEW));
    const client = clientFor(api.fetch);
    expect(await client.open()).toEqual(VIEW);
    expect(await client.view()).toEqual(VIEW);
    expect(api.calls).toEqual([
      {
        url: `https://api.example.invalid${QUOTE_PAGE_ROUTES.open.replace(':token', TOKEN)}`,
        method: 'POST',
        body: undefined,
        headers: { accept: 'application/json' },
      },
      {
        url: `https://api.example.invalid${QUOTE_PAGE_ROUTES.view.replace(':token', TOKEN)}`,
        method: 'GET',
        body: undefined,
        headers: { accept: 'application/json' },
      },
    ]);
  });

  it('asks for the payment with the date, the part of the day and which way they are paying', async () => {
    const started = {
      clientSecret: 'pi_invented_secret_invented',
      amountPence: 6900,
      holdExpiresAt: '2026-10-06T10:20:00.000Z',
    };
    const api = answering(() => Response.json(started));
    const request: QuoteCheckoutRequest = {
      day: '2026-10-07',
      slot: 'am',
      paymentOption: 'deposit_then_balance',
    };
    expect(await clientFor(api.fetch).checkout(request)).toEqual(started);
    expect(api.calls[0]).toMatchObject({
      url: `https://api.example.invalid${QUOTE_PAGE_ROUTES.checkout.replace(':token', TOKEN)}`,
      method: 'POST',
      body: JSON.stringify(request),
      headers: { accept: 'application/json', 'content-type': 'application/json' },
    });
  });

  it('asks for an expired quote again with a post, and answers the page as it then stands', async () => {
    const api = answering(() => Response.json(VIEW));
    expect(await clientFor(api.fetch).refresh()).toEqual(VIEW);
    expect(api.calls).toEqual([
      {
        url: `https://api.example.invalid${QUOTE_PAGE_ROUTES.refresh.replace(':token', TOKEN)}`,
        method: 'POST',
        body: undefined,
        headers: { accept: 'application/json' },
      },
    ]);
  });

  it('cancels the payment in progress with a post, and answers the page as it then stands', async () => {
    const api = answering(() => Response.json(VIEW));
    expect(await clientFor(api.fetch).cancel()).toEqual(VIEW);
    expect(api.calls[0]).toMatchObject({
      url: `https://api.example.invalid${QUOTE_PAGE_ROUTES.cancel.replace(':token', TOKEN)}`,
      method: 'POST',
    });
  });

  it('answers the extra work found on site with a post, and answers the page as it then stands', async () => {
    const api = answering(() => Response.json(VIEW));
    const client = clientFor(api.fetch);
    const extraWorkId = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
    expect(await client.acceptExtraWork({ extraWorkId })).toEqual(VIEW);
    expect(await client.declineExtraWork({ extraWorkId })).toEqual(VIEW);
    expect(await client.concern({ reason: 'not_right' })).toEqual(VIEW);
    expect(api.calls.map((call) => [call.url, call.method, call.body])).toEqual([
      [
        `https://api.example.invalid${QUOTE_PAGE_ROUTES.acceptExtraWork.replace(':token', TOKEN)}`,
        'POST',
        JSON.stringify({ extraWorkId }),
      ],
      [
        `https://api.example.invalid${QUOTE_PAGE_ROUTES.declineExtraWork.replace(':token', TOKEN)}`,
        'POST',
        JSON.stringify({ extraWorkId }),
      ],
      [
        `https://api.example.invalid${QUOTE_PAGE_ROUTES.concern.replace(':token', TOKEN)}`,
        'POST',
        JSON.stringify({ reason: 'not_right' }),
      ],
    ]);
  });

  it('encodes the token, and turns a refusal into the API’s status and word', async () => {
    const refused = answering(() => Response.json({ error: 'not_found' }, { status: 404 }));
    const client = createQuoteClient({ token: 'a b', fetch: refused.fetch });
    const thrown = await failure(client.view());
    expect([thrown.status, thrown.code]).toEqual([404, 'not_found']);
    expect(refused.calls[0]?.url).toBe('/public/v1/quotes/a%20b');

    const wordless = answering(() => new Response('bad gateway', { status: 502 }));
    const other = await failure(clientFor(wordless.fetch).open());
    expect([other.status, other.code]).toEqual([502, 'error']);
  });

  it('fails rather than hand the page an answer the contract does not promise, or none at all', async () => {
    const wrong = answering(() => Response.json({ state: 'open' }));
    const thrown = await failure(clientFor(wrong.fetch).view());
    expect([thrown.status, thrown.code]).toEqual([0, 'unexpected_answer']);

    const down = answering(() => Promise.reject(new TypeError('fetch failed')));
    const unreachable = await failure(clientFor(down.fetch).view());
    expect([unreachable.status, unreachable.code]).toEqual([0, 'unreachable']);
  });
});

it('recognises a successful needs-confirmation response before parsing payment or price', async () => {
  const api = answering(() => Response.json({ needsConfirmation: true }));
  const client = clientFor(api.fetch);
  expect(
    await failure(client.checkout({ day: '2026-10-07', slot: 'am', paymentOption: 'deposit_then_balance' })),
  ).toMatchObject({ status: 200, code: 'needs_confirmation' });
  expect(await failure(client.price!({ declined: [] }))).toMatchObject({
    status: 200,
    code: 'needs_confirmation',
  });
});
