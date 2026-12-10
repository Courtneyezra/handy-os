/** The Pushover adapter: what it posts, what it treats as refused, and that it never reads the environment. */
import { describe, expect, it } from 'vitest';
import { createPushoverProvider } from './pushover';

const KEY = 'u'.repeat(30);

function recorded(answer: () => Response | Promise<Response>) {
  const calls: { url: string; body: URLSearchParams; headers: Record<string, string> }[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      body: new URLSearchParams(String(init?.body ?? '')),
      headers: init?.headers as Record<string, string>,
    });
    return answer();
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}
const ok = () => Response.json({ status: 1, request: 'req-1' });

describe('the Pushover adapter', () => {
  it('refuses to be built without a token', () => {
    expect(() => createPushoverProvider({ appToken: '' })).toThrow('application token');
  });

  it('posts one message to one user with the title, the words, the link and the priority', async () => {
    const { calls, fetch } = recorded(ok);
    const provider = createPushoverProvider({ appToken: 'app-token-example', fetch });
    expect(
      await provider.sendPush({
        userKey: KEY,
        title: 'Call: Test Customer',
        body: 'Fix the dripping kitchen tap\nBeing scoped',
        url: 'https://app.handy.example.invalid/jobs/1',
        urlTitle: 'Open on the desk',
        urgent: true,
      }),
    ).toEqual({ id: 'req-1' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.pushover.net/1/messages.json');
    expect(Object.fromEntries(calls[0]!.body)).toEqual({
      token: 'app-token-example',
      user: KEY,
      title: 'Call: Test Customer',
      message: 'Fix the dripping kitchen tap\nBeing scoped',
      priority: '1',
      url: 'https://app.handy.example.invalid/jobs/1',
      url_title: 'Open on the desk',
    });
    // The token travels in the body, never in the address.
    expect(calls[0]!.url).not.toContain('app-token-example');
  });

  it('sends at normal priority with no link when there is none, and keeps to the provider’s lengths', async () => {
    const { calls, fetch } = recorded(ok);
    const provider = createPushoverProvider({
      appToken: 'app-token-example',
      fetch,
      apiUrl: 'https://push.example.invalid/',
    });
    await provider.sendPush({ userKey: KEY, title: 'T'.repeat(400), body: 'B'.repeat(2000) });
    const sent = calls[0]!.body;
    expect(calls[0]!.url).toBe('https://push.example.invalid/1/messages.json');
    expect(sent.get('priority')).toBe('0');
    expect(sent.has('url')).toBe(false);
    expect(sent.get('title')).toHaveLength(250);
    expect(sent.get('message')).toHaveLength(1024);
    // A link too long for the provider is left out, not cut into one that opens something else.
    await provider.sendPush({
      userKey: KEY,
      title: 'T',
      body: 'B',
      url: `https://x.invalid/${'a'.repeat(600)}`,
    });
    expect(calls[1]!.body.has('url')).toBe(false);
  });

  it('throws when the provider refuses or cannot be reached, without the token in the error', async () => {
    const refused = createPushoverProvider({
      appToken: 'app-token-example',
      fetch: recorded(() =>
        Response.json({ status: 0, errors: ['user identifier is invalid'] }, { status: 400 }),
      ).fetch,
    });
    await expect(refused.sendPush({ userKey: KEY, title: 'T', body: 'B' })).rejects.toThrow(
      'Pushover refused the alert (400): user identifier is invalid',
    );
    const down = createPushoverProvider({
      appToken: 'app-token-example',
      fetch: (() => Promise.reject(new Error('socket hang up'))) as typeof globalThis.fetch,
    });
    const failure = await down
      .sendPush({ userKey: KEY, title: 'T', body: 'B' })
      .catch((error: Error) => error);
    expect(String(failure)).toContain('Pushover could not be reached: socket hang up');
    expect(String(failure)).not.toContain('app-token-example');
    // A 200 that does not say it took the message is not a delivery.
    const odd = createPushoverProvider({
      appToken: 'app-token-example',
      fetch: recorded(() => Response.json({ status: 0 })).fetch,
    });
    await expect(odd.sendPush({ userKey: KEY, title: 'T', body: 'B' })).rejects.toThrow('refused');
  });

  it('posts an emergency message with its repeat and expiry, and returns the receipt to read the answer with', async () => {
    const { calls, fetch } = recorded(() => Response.json({ status: 1, request: 'req-2', receipt: 'rcpt1' }));
    const provider = createPushoverProvider({ appToken: 'app-token-example', fetch });
    expect(
      await provider.sendPush({
        userKey: KEY,
        title: 'Ready to call Robin?',
        body: 'Tap Acknowledge',
        emergency: { retrySeconds: 30, expireSeconds: 120 },
      }),
    ).toEqual({ id: 'req-2', receipt: 'rcpt1' });
    expect(calls[0]!.body.get('priority')).toBe('2');
    expect(calls[0]!.body.get('retry')).toBe('30');
    expect(calls[0]!.body.get('expire')).toBe('120');
    // Pushover refuses a repeat under 30 s and an expiry over three hours: the adapter keeps inside both.
    await provider.sendPush({
      userKey: KEY,
      title: 'T',
      body: 'B',
      emergency: { retrySeconds: 5, expireSeconds: 999_999 },
    });
    expect(calls[1]!.body.get('retry')).toBe('30');
    expect(calls[1]!.body.get('expire')).toBe('10800');
  });

  it('reads whether an emergency message was acknowledged from its receipt, and can stop it repeating', async () => {
    const { calls, fetch } = recorded(() =>
      Response.json({ status: 1, request: 'req-3', acknowledged: 1, expired: 0 }),
    );
    const provider = createPushoverProvider({ appToken: 'app-token-example', fetch });
    expect(await provider.readReceipt('rcpt1')).toEqual({ acknowledged: true, expired: false });
    expect(calls[0]!.url).toBe('https://api.pushover.net/1/receipts/rcpt1.json?token=app-token-example');
    await provider.cancelReceipt('rcpt1');
    expect(calls[1]!.url).toBe('https://api.pushover.net/1/receipts/rcpt1/cancel.json');
    expect(calls[1]!.body.get('token')).toBe('app-token-example');

    const waiting = createPushoverProvider({
      appToken: 'app-token-example',
      fetch: recorded(() => Response.json({ status: 1, acknowledged: 0, expired: 0 })).fetch,
    });
    expect(await waiting.readReceipt('rcpt1')).toEqual({ acknowledged: false, expired: false });
    const refused = createPushoverProvider({
      appToken: 'app-token-example',
      fetch: recorded(() => Response.json({ status: 0, errors: ['receipt not found'] }, { status: 400 }))
        .fetch,
    });
    const failure = await refused.readReceipt('nope').catch((error: Error) => error);
    expect(String(failure)).toContain('Pushover refused the receipt request (400)');
    expect(String(failure)).not.toContain('app-token-example');
  });
});
