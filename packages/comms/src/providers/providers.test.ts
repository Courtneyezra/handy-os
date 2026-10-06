/**
 * The real adapters, against a `fetch` that is handed in: what they put on the wire and how they
 * read the answer. No network.
 */
import { describe, expect, it } from 'vitest';
import { createResendProvider } from './resend';
import { createTwilioProvider } from './twilio';
import { ProviderSendError } from './types';

interface Call {
  url: string;
  init: RequestInit;
}
function stubFetch(answer: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const call = { url: String(url), init };
    calls.push(call);
    return answer(call);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe('the Twilio adapter', () => {
  const config = {
    accountSid: 'ACtest',
    authToken: 'token',
    statusCallbackUrl: 'https://api.example.invalid/status',
  };

  it('sends a WhatsApp with the whatsapp: prefix on both numbers, and an SMS without', async () => {
    const { fetch, calls } = stubFetch(() => json(201, { sid: 'SM123' }));
    const twilio = createTwilioProvider({ ...config, fetch });
    expect(await twilio.sendWhatsApp({ from: '+447700900290', to: '+447700900401', body: 'Hello' })).toEqual({
      id: 'SM123',
    });
    expect(await twilio.sendSms({ from: '+447700900290', to: '+447700900401', body: 'Hello' })).toEqual({
      id: 'SM123',
    });
    expect(calls[0]!.url).toBe('https://api.twilio.com/2010-04-01/Accounts/ACtest/Messages.json');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(
      `Basic ${Buffer.from('ACtest:token').toString('base64')}`,
    );
    expect(Object.fromEntries(new URLSearchParams(String(calls[0]!.init.body)))).toEqual({
      From: 'whatsapp:+447700900290',
      To: 'whatsapp:+447700900401',
      Body: 'Hello',
      StatusCallback: 'https://api.example.invalid/status',
    });
    expect(Object.fromEntries(new URLSearchParams(String(calls[1]!.init.body)))).toMatchObject({
      From: '+447700900290',
      To: '+447700900401',
    });
  });

  it('sends a template by its id and variables, not as free text', async () => {
    const { fetch, calls } = stubFetch(() => json(201, { sid: 'SM124' }));
    await createTwilioProvider({ ...config, fetch }).sendWhatsApp({
      from: '+447700900290',
      to: '+447700900401',
      body: 'Hi Karen, your quote is ready.',
      template: { id: 'HXabc', variables: { '1': 'Karen' } },
    });
    const sent = Object.fromEntries(new URLSearchParams(String(calls[0]!.init.body)));
    expect(sent).toMatchObject({ ContentSid: 'HXabc', ContentVariables: '{"1":"Karen"}' });
    expect(sent).not.toHaveProperty('Body');
  });

  it('turns a refusal into an error carrying Twilio’s own code, and an unreachable API into one with none', async () => {
    const refused = createTwilioProvider({
      ...config,
      fetch: stubFetch(() => json(400, { code: 63003, message: 'no such address' })).fetch,
    });
    const error = await refused
      .sendWhatsApp({ from: '+447700900290', to: '+447700900401', body: 'x' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderSendError);
    expect(error).toMatchObject({ code: 63003, status: 400, message: 'no such address' });

    const down = createTwilioProvider({
      ...config,
      fetch: (async () => {
        throw new Error('connect ECONNREFUSED');
      }) as typeof globalThis.fetch,
    });
    expect(
      await down.sendSms({ from: '+447700900290', to: '+447700900401', body: 'x' }).catch((e: unknown) => e),
    ).toMatchObject({ code: null });
  });

  it('cannot be built without credentials', () => {
    expect(() => createTwilioProvider({ accountSid: 'ACtest', authToken: '' })).toThrow(/auth token/);
  });
});

describe('the Resend adapter', () => {
  it('sends an email on its thread', async () => {
    const { fetch, calls } = stubFetch(() => json(200, { id: 'email-1' }));
    const resend = createResendProvider({ apiKey: 're_test', fetch });
    const sent = await resend.sendEmail({
      from: 'Handy Services <hello@example.invalid>',
      to: 'karen@example.invalid',
      subject: 'Re: Gutters',
      text: 'Hello',
      inReplyTo: '<m1@example.invalid>',
      references: ['<m0@example.invalid>', '<m1@example.invalid>'],
    });
    expect(sent).toEqual({ id: 'email-1' });
    expect(calls[0]!.url).toBe('https://api.resend.com/emails');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      from: 'Handy Services <hello@example.invalid>',
      to: ['karen@example.invalid'],
      subject: 'Re: Gutters',
      text: 'Hello',
      headers: {
        'In-Reply-To': '<m1@example.invalid>',
        References: '<m0@example.invalid> <m1@example.invalid>',
      },
    });
  });

  it('reads a received email back, and throws when it cannot', async () => {
    const { fetch, calls } = stubFetch(() =>
      json(200, {
        id: 'e-1',
        from: 'Karen <karen@example.invalid>',
        to: ['hello@example.invalid'],
        subject: 'Gutters',
        text: 'Hi',
        html: null,
        headers: { 'Message-ID': '<m1@example.invalid>' },
        message_id: '<m1@example.invalid>',
        attachments: [
          {
            id: 'a-1',
            filename: 'gutter.jpg',
            size: 50_000,
            content_type: 'image/jpeg',
            content_disposition: 'attachment',
          },
        ],
      }),
    );
    const email = await createResendProvider({ apiKey: 're_test', fetch }).fetchReceived('e-1');
    expect(calls[0]!.url).toBe('https://api.resend.com/emails/receiving/e-1');
    expect(email).toMatchObject({
      id: 'e-1',
      messageId: '<m1@example.invalid>',
      attachments: [{ id: 'a-1', contentType: 'image/jpeg', inline: false }],
    });
    const down = createResendProvider({ apiKey: 're_test', fetch: stubFetch(() => json(500, {})).fetch });
    await expect(down.fetchReceived('e-1')).rejects.toThrow(/HTTP 500/);
    await expect(down.sendEmail({ from: 'a', to: 'b', subject: 'c', text: 'd' })).rejects.toBeInstanceOf(
      ProviderSendError,
    );
  });
});
