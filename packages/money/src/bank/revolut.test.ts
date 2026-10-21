/**
 * The Revolut Business client against a fake of Revolut's API (no network): the refresh flow and its
 * signed assertion, a transfer that completes, one that is still pending after the settlement wait,
 * a declined one with the bank's word for it, a repeated key found again rather than sent twice, and
 * the sandbox refused on the production host.
 */
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ProductionHostRefusal } from '@handy-os/contracts';
import { bankPayoutProviderFromEnv } from './provider';
import {
  clientAssertion,
  createRevolutPayoutProvider,
  failureWord,
  REVOLUT_SANDBOX_BASE,
  RevolutApiError,
} from './revolut';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
const NOW = new Date('2026-10-23T07:00:00Z');
const BASE = {
  clientId: 'client-invented',
  privateKey: PEM,
  issuer: 'handy.invalid',
  accountId: 'acct-invented',
};
const TRANSFER = {
  idempotencyKey: 'payout:p-1:1',
  amountPence: 12345,
  currency: 'GBP' as const,
  payoutId: 'p-1',
  recipient: 'cp-invented',
};

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
}
type Answer = { status: number; body: unknown };

/** A fake of the API: each request is kept, and answered from the queue for its path. */
function fakeRevolut(answers: Record<string, Answer[]>) {
  const calls: Call[] = [];
  const fetchFake: typeof fetch = async (input, init) => {
    const url = String(input);
    const path = url.replace(/^https?:\/\/[^/]+\/api\/1\.0/, '').replace(/\?.*$/, '');
    const body = init?.body == null ? null : String(init.body);
    calls.push({
      url,
      method: init?.method ?? 'GET',
      headers: (init?.headers as Record<string, string>) ?? {},
      body,
    });
    const queue = answers[path] ?? [];
    const next = queue.shift();
    if (!next) return new Response('no answer recorded', { status: 500 });
    return new Response(typeof next.body === 'string' ? next.body : JSON.stringify(next.body), {
      status: next.status,
    });
  };
  return { calls, fetchFake };
}
const token = { status: 200, body: { access_token: 'tok-1', token_type: 'bearer', expires_in: 2399 } };
const provider = (
  fetchFake: typeof fetch,
  extra: Partial<Parameters<typeof createRevolutPayoutProvider>[0]> = {},
) =>
  createRevolutPayoutProvider({
    ...BASE,
    refreshToken: 'refresh-invented',
    fetch: fetchFake,
    now: () => NOW,
    settleWaitsMs: [0, 0],
    env: {},
    ...extra,
  });

describe('Revolut Business client (no network)', () => {
  it('signs the client assertion with the certificate key, as Revolut reads it', () => {
    const jwt = clientAssertion(BASE, NOW);
    const [header, payload, signature] = jwt.split('.') as [string, string, string];
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' });
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    expect(claims).toEqual({
      iss: 'handy.invalid',
      sub: 'client-invented',
      aud: 'https://revolut.com',
      exp: Math.floor(NOW.getTime() / 1000) + 300,
    });
    expect(typeof claims.exp).toBe('number');
    const ok = createVerify('RSA-SHA256')
      .update(`${header}.${payload}`)
      .verify(publicKey, Buffer.from(signature, 'base64url'));
    expect(ok).toBe(true);
  });

  it('refreshes once, sends the payout as a /pay under the run’s key, and reports it paid when it completes', async () => {
    const { calls, fetchFake } = fakeRevolut({
      '/auth/token': [token],
      '/pay': [{ status: 200, body: { id: 'tx-1', state: 'pending', created_at: '2026-10-23T07:00:01Z' } }],
      '/transaction/tx-1': [
        {
          status: 200,
          body: {
            id: 'tx-1',
            type: 'transfer',
            state: 'completed',
            completed_at: '2026-10-23T07:00:04Z',
            legs: [{ amount: -123.45, currency: 'GBP' }],
          },
        },
      ],
    });
    const bank = provider(fetchFake);
    const transfer = await bank.sendPayout(TRANSFER);
    expect(transfer).toEqual({
      reference: 'tx-1',
      status: 'succeeded',
      amountPence: 12345,
      failure: null,
      succeededAt: new Date('2026-10-23T07:00:04Z'),
    });
    const [auth, pay, poll] = calls as [Call, Call, Call];
    expect(auth.url).toBe('https://b2b.revolut.com/api/1.0/auth/token');
    const form = new URLSearchParams(auth.body ?? '');
    expect(form.get('grant_type')).toBe('refresh_token');
    expect(form.get('refresh_token')).toBe('refresh-invented');
    expect(form.get('client_id')).toBe('client-invented');
    expect(form.get('client_assertion_type')).toBe('urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
    expect(form.get('client_assertion')).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(pay.method).toBe('POST');
    expect(pay.headers.Authorization).toBe('Bearer tok-1');
    expect(JSON.parse(pay.body ?? '')).toEqual({
      request_id: 'payout:p-1:1',
      account_id: 'acct-invented',
      receiver: { counterparty_id: 'cp-invented' },
      amount: 123.45,
      currency: 'GBP',
      reference: 'Handy payout p-1',
    });
    expect(poll.url).toBe('https://b2b.revolut.com/api/1.0/transaction/tx-1');
    // A second transfer reuses the token.
    await bank.getPayout('tx-1').catch(() => null);
    expect(calls.filter((c) => c.url.endsWith('/auth/token'))).toHaveLength(1);
  });

  it('reports a transfer still in flight after the settlement wait, and a declined one with the bank’s word', async () => {
    const pending = { id: 'tx-2', state: 'pending' };
    const { fetchFake } = fakeRevolut({
      '/auth/token': [token],
      '/pay': [
        { status: 200, body: { ...pending, state: 'created' } },
        { status: 200, body: { id: 'tx-3', state: 'declined', reason_code: 'Insufficient Funds' } },
      ],
      '/transaction/tx-2': [
        { status: 200, body: pending },
        { status: 200, body: pending },
      ],
    });
    const bank = provider(fetchFake);
    expect(await bank.sendPayout(TRANSFER)).toMatchObject({
      reference: 'tx-2',
      status: 'pending',
      failure: null,
    });
    expect(await bank.sendPayout({ ...TRANSFER, idempotencyKey: 'payout:p-1:2' })).toMatchObject({
      reference: 'tx-3',
      status: 'failed',
      failure: 'insufficient_funds',
      succeededAt: null,
    });
    expect(failureWord('ERR-42', 'failed')).toBe('err_42');
    expect(failureWord(undefined, 'declined')).toBe('declined');
    expect(failureWord('42', 'failed')).toBe('failed');
    expect(failureWord('anything', 'completed')).toBeNull();
  });

  it('finds the first transfer again when the same key is refused as a duplicate', async () => {
    const { calls, fetchFake } = fakeRevolut({
      '/auth/token': [token],
      '/pay': [{ status: 400, body: { message: 'Duplicate request_id' } }],
      '/transactions': [
        {
          status: 200,
          body: [
            {
              id: 'tx-first',
              state: 'completed',
              completed_at: '2026-10-16T07:00:04Z',
              request_id: 'payout:p-1:1',
            },
          ],
        },
      ],
    });
    const transfer = await provider(fetchFake).sendPayout(TRANSFER);
    expect(transfer).toMatchObject({ reference: 'tx-first', status: 'succeeded', amountPence: 12345 });
    const lookup = calls.find((c) => c.url.includes('/transactions?'))!;
    const query = new URL(lookup.url).searchParams;
    expect(query.get('request_id')).toBe('payout:p-1:1');
    expect(query.get('from')).toBe('2026-10-10T07:00:00.000Z');
  });

  it('surfaces any other refusal as the bank’s answer, never a guess', async () => {
    const { fetchFake } = fakeRevolut({
      '/auth/token': [token],
      '/pay': [{ status: 403, body: { message: 'forbidden' } }],
    });
    await expect(provider(fetchFake).sendPayout(TRANSFER)).rejects.toBeInstanceOf(RevolutApiError);
    const { fetchFake: unauth } = fakeRevolut({ '/auth/token': [{ status: 401, body: 'bad assertion' }] });
    await expect(provider(unauth).sendPayout(TRANSFER)).rejects.toThrow(/auth\/token answered 401/);
    await expect(provider(fetchFake).sendPayout({ ...TRANSFER, amountPence: 0 })).rejects.toThrow(/positive/);
  });

  it('is read from the environment, and the sandbox is refused on the production host', () => {
    const env = {
      BANK_PAYOUT_PROVIDER: 'revolut',
      BANK_PAYOUT_API_KEY: 'refresh-invented',
      REVOLUT_CLIENT_ID: 'client-invented',
      REVOLUT_PRIVATE_KEY: PEM.replace(/\n/g, '\\n'),
      REVOLUT_ISSUER: 'handy.invalid',
      REVOLUT_ACCOUNT_ID: 'acct-invented',
    };
    expect(bankPayoutProviderFromEnv(env)?.name).toBe('revolut');
    expect(() => bankPayoutProviderFromEnv({ ...env, REVOLUT_ACCOUNT_ID: '' })).toThrow(/REVOLUT_ACCOUNT_ID/);
    expect(bankPayoutProviderFromEnv({ ...env, REVOLUT_API_BASE: REVOLUT_SANDBOX_BASE })?.name).toBe(
      'revolut',
    );
    expect(() =>
      bankPayoutProviderFromEnv({ ...env, REVOLUT_API_BASE: REVOLUT_SANDBOX_BASE, HANDY_HOST: 'production' }),
    ).toThrow(ProductionHostRefusal);
  });
});
