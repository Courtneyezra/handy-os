/** The typed client: what it sends, and what it makes of each kind of answer. */
import { BUSINESS_HEADER } from '@handy-os/contracts';
import { describe, expect, it } from 'vitest';
import { BUSINESS_ID, meAs } from '../test/fixtures';
import { ApiFailure, createApiClient, pathOf, queryOf } from './client';

const session = { businessId: BUSINESS_ID, getToken: async () => 'token-1' };
const answering = (response: () => Response | Promise<Response>) => {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const fake = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), headers: init?.headers as Record<string, string> });
    return response();
  }) as typeof fetch;
  return { fetch: fake, calls };
};
const failure = (work: Promise<unknown>) =>
  work.then(
    () => {
      throw new Error('expected the read to fail');
    },
    (thrown: unknown) => thrown as ApiFailure,
  );

describe('the API client', () => {
  it('asks the route’s path with the credential and the business, and gives back the contract’s shape', async () => {
    const me = meAs('contractor');
    const api = answering(() => Response.json({ ...me, somethingNewer: true }));
    const client = createApiClient({ session, baseUrl: 'https://api.example.invalid', fetch: api.fetch });
    // A field this build has not learnt is dropped, not an error.
    expect(await client.get('me')).toEqual(me);
    expect(api.calls).toEqual([
      {
        url: 'https://api.example.invalid/v1/me',
        headers: {
          authorization: 'Bearer token-1',
          [BUSINESS_HEADER]: BUSINESS_ID,
          accept: 'application/json',
        },
      },
    ]);
  });

  it('posts a body as JSON and keeps a read free of that header', async () => {
    const calls: Array<{ method?: string; headers: Record<string, string>; body?: string }> = [];
    const request = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        method: init?.method,
        headers: init?.headers as Record<string, string>,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      return Response.json({
        outcome: 'blocked',
        explanations: ['Take the price out. Only the price on the quote can be sent.'],
        presets: [{ id: 'on_my_way', label: 'On my way', body: 'On my way.' }],
      });
    }) as typeof fetch;
    const client = createApiClient({ session, fetch: request });
    const sent = await client.post(
      'handymanMessage',
      { jobId: 'job-1' },
      { text: '£60', idempotencyKey: 'k1' },
    );
    expect(sent.outcome).toBe('blocked');
    expect(calls).toEqual([
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer token-1',
          [BUSINESS_HEADER]: BUSINESS_ID,
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ text: '£60', idempotencyKey: 'k1' }),
      },
    ]);
  });

  it('fills in a route’s parameters, and refuses to ask without one', () => {
    expect(pathOf('jobSheet', { jobId: 'a b' })).toBe('/v1/jobs/a%20b');
    expect(() => pathOf('jobSheet')).toThrow(/needs a jobId/);
    expect(pathOf('deskExceptions')).toBe('/v1/desk/exceptions');
  });

  it('is nobody, without asking, when there is no credential or no business', async () => {
    const api = answering(() => Response.json({}));
    for (const nobody of [
      { businessId: null, getToken: async () => 'token-1' },
      { businessId: BUSINESS_ID, getToken: async () => null },
    ]) {
      const thrown = await failure(createApiClient({ session: nobody, fetch: api.fetch }).get('me'));
      expect(thrown).toBeInstanceOf(ApiFailure);
      expect([thrown.status, thrown.code]).toEqual([401, 'unauthenticated']);
    }
    expect(api.calls).toEqual([]);
  });

  it('turns a refusal into a failure carrying the API’s status and word', async () => {
    const refused = answering(() => Response.json({ error: 'forbidden' }, { status: 403 }));
    const thrown = await failure(createApiClient({ session, fetch: refused.fetch }).get('deskJobs'));
    expect([thrown.status, thrown.code]).toEqual([403, 'forbidden']);

    const wordless = answering(() => new Response('<html>bad gateway</html>', { status: 502 }));
    const other = await failure(createApiClient({ session, fetch: wordless.fetch }).get('deskJobs'));
    expect([other.status, other.code]).toEqual([502, 'error']);
  });

  it('fails rather than hand a screen an answer the contract does not promise, or none at all', async () => {
    const wrong = answering(() => Response.json({ jobs: [{ title: 'no id, no stage' }] }));
    const thrown = await failure(createApiClient({ session, fetch: wrong.fetch }).get('deskJobs'));
    expect([thrown.status, thrown.code]).toEqual([0, 'unexpected_answer']);

    const down = answering(() => Promise.reject(new TypeError('fetch failed')));
    const unreachable = await failure(createApiClient({ session, fetch: down.fetch }).get('deskJobs'));
    expect([unreachable.status, unreachable.code]).toEqual([0, 'unreachable']);
  });

  it('sends only the query a route’s contract names', async () => {
    expect(queryOf('deskTown', { since: '42', other: 'x' })).toBe('?since=42');
    expect(queryOf('deskTown')).toBe('');
    expect(queryOf('deskJobs', { since: '42' })).toBe('');
    const api = answering(() => Response.json({ jobs: [] }));
    const client = createApiClient({ session, fetch: api.fetch });
    await client.get('deskJobs', undefined, { since: '42' });
    expect(api.calls.map((call) => call.url)).toEqual(['/v1/desk/jobs']);
  });
});
