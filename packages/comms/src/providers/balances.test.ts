/**
 * The Twilio and Deepgram balance readers (HAO-753 piece 1), against answers shaped as the providers
 * document them: Twilio's Balance.json and Deepgram's project list and balances. No network.
 */
import { describe, expect, it } from 'vitest';
import { BalanceReadError, readDeepgramBalance, readTwilioBalance } from './balances';

function stub(answers: Record<string, () => Response>) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(url), headers: init.headers as Record<string, string> });
    const path = Object.keys(answers).find((key) => String(url).endsWith(key));
    return path ? answers[path]!() : new Response('{}', { status: 404 });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const twilio = { accountSid: 'ACtest', authToken: 'token' };

describe('Twilio balance', () => {
  it('reads the balance and its currency with the account credentials', async () => {
    const { fetch, calls } = stub({
      '/Accounts/ACtest/Balance.json': () =>
        json(200, { account_sid: 'ACtest', balance: '19.80', currency: 'gbp' }),
    });
    expect(await readTwilioBalance({ ...twilio, fetch })).toEqual({ amount: 19.8, currency: 'GBP' });
    expect(calls[0]!.url).toBe('https://api.twilio.com/2010-04-01/Accounts/ACtest/Balance.json');
    expect(calls[0]!.headers.authorization).toBe(`Basic ${Buffer.from('ACtest:token').toString('base64')}`);
  });

  it('throws the refusal with Twilio’s own code for a suspended account', async () => {
    const { fetch } = stub({
      '/Balance.json': () => json(401, { code: 20005, message: 'Account not active', status: 401 }),
    });
    const error = await readTwilioBalance({ ...twilio, fetch }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BalanceReadError);
    expect(error).toMatchObject({ code: 20005, status: 401 });
  });

  it('throws, never reads zero, when the answer has no balance', async () => {
    const { fetch } = stub({ '/Balance.json': () => json(200, { currency: 'USD' }) });
    await expect(readTwilioBalance({ ...twilio, fetch })).rejects.toThrow('no balance');
  });
});

describe('Deepgram balance', () => {
  const projects = { projects: [{ project_id: 'prj-test', name: 'Handy' }] };
  const key = { apiKey: 'dg-key' };

  it('adds up the dollar balances of the key’s first project', async () => {
    const { fetch, calls } = stub({
      '/v1/projects': () => json(200, projects),
      '/v1/projects/prj-test/balances': () =>
        json(200, {
          balances: [
            { balance_id: 'b1', amount: 100.5, units: 'usd' },
            { balance_id: 'b2', amount: 11.9, units: 'usd' },
          ],
        }),
    });
    expect(await readDeepgramBalance({ ...key, fetch })).toEqual({ amount: 112.4, currency: 'USD' });
    expect(calls.map((call) => call.headers.authorization)).toEqual(['Token dg-key', 'Token dg-key']);
  });

  it('throws when the key may not read billing, rather than reading zero', async () => {
    const { fetch } = stub({
      '/v1/projects': () => json(200, projects),
      '/balances': () => json(403, { err_code: 'INSUFFICIENT_PERMISSIONS' }),
    });
    await expect(readDeepgramBalance({ ...key, fetch })).rejects.toMatchObject({ status: 403 });
  });

  it('throws on an empty balance list, which it cannot tell from an exhausted account', async () => {
    const { fetch } = stub({
      '/v1/projects': () => json(200, projects),
      '/balances': () => json(200, { balances: [] }),
    });
    await expect(readDeepgramBalance({ ...key, fetch })).rejects.toThrow('no balances');
  });

  it('throws on a balance that is not in dollars', async () => {
    const { fetch } = stub({
      '/v1/projects': () => json(200, projects),
      '/balances': () => json(200, { balances: [{ amount: 5, units: 'hour' }] }),
    });
    await expect(readDeepgramBalance({ ...key, fetch })).rejects.toThrow('not dollars');
  });
});
