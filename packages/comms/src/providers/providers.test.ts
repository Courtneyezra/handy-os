/**
 * The real adapters, against a `fetch` that is handed in: what they put on the wire and how they
 * read the answer. No network.
 */
import { describe, expect, it } from 'vitest';
import {
  createDeepgramCallTranscriber,
  createDeepgramVoiceNoteTranscriber,
  transcriptFromDeepgram,
} from './deepgram';
import { createResendProvider } from './resend';
import { createTwilioProvider } from './twilio';
import { ProviderSendError } from './types';
import { createTwilioVoiceProvider } from './voice';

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

  it('asks for the v3 typing indicator against a customer message with the existing sign-in, and only for a message sid', async () => {
    const { fetch, calls } = stubFetch(() => json(202, {}));
    const twilio = createTwilioProvider({ ...config, fetch });
    const sid = `SM${'a1'.repeat(16)}`;
    await twilio.showTyping!({ to: '+447700900401', messageId: sid });
    await twilio.showTyping!({ to: '+447700900401', messageId: 'not-a-sid' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://messaging.twilio.com/v3/Indicators/Typing.json');
    expect(calls[0]!.init.method).toBe('POST');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(
      `Basic ${Buffer.from('ACtest:token').toString('base64')}`,
    );
    // Twilio's published v3 schema (WhatsAppTypingIndicatorRequest) allows only `WHATSAPP`.
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ channel: 'WHATSAPP', messageId: sid });
    // Its own limit, apart from the send's: a fetch that never answers is cut off at it.
    await expect(
      createTwilioProvider({
        ...config,
        typingTimeoutMs: 1,
        fetch: (_url, init) =>
          new Promise((_resolve, reject) =>
            init!.signal!.addEventListener('abort', () => reject(new Error('aborted'))),
          ),
      }).showTyping!({ to: '+447700900401', messageId: sid }),
    ).rejects.toThrow('aborted');
  });

  it("fails the typing call when Twilio refuses it, naming the status and Twilio's error, for the caller to log", async () => {
    const refuse = (status: number, body: unknown) =>
      createTwilioProvider({ ...config, fetch: stubFetch(() => json(status, body)).fetch }).showTyping!({
        to: '+447700900401',
        messageId: `SM${'a1'.repeat(16)}`,
      });
    // The shape of Twilio's v3 error answer: its own code and message beside the status.
    await expect(
      refuse(400, {
        code: 20422,
        message: 'Invalid parameter',
        more_info: 'https://www.twilio.com/docs/errors/20422',
        status: 400,
      }),
    ).rejects.toThrow('Twilio typing indicator answered HTTP 400 (Twilio error 20422: Invalid parameter)');
    await expect(refuse(403, {})).rejects.toThrow(/^Twilio typing indicator answered HTTP 403$/);
  });

  it('rejects symbolic ContentSids before making any provider request', () => {
    const { fetch, calls } = stubFetch(() => json(201, { sid: 'SM124' }));
    const provider = createTwilioProvider({ ...config, fetch });
    expect(() =>
      provider.sendWhatsApp({
        from: '+447700900290',
        to: '+447700900401',
        body: 'Offer',
        template: { id: 'handy_handyman_notice' },
      }),
    ).toThrow('ContentSid');
    expect(calls).toHaveLength(0);
  });

  it('sends a template by its id and variables, not as free text', async () => {
    const { fetch, calls } = stubFetch(() => json(201, { sid: 'SM124' }));
    await createTwilioProvider({ ...config, fetch }).sendWhatsApp({
      from: '+447700900290',
      to: '+447700900401',
      body: 'Hi Karen, your quote is ready.',
      template: { id: 'HX00000000000000000000000000000002', variables: { '1': 'Karen' } },
    });
    const sent = Object.fromEntries(new URLSearchParams(String(calls[0]!.init.body)));
    expect(sent).toMatchObject({
      ContentSid: 'HX00000000000000000000000000000002',
      ContentVariables: '{"1":"Karen"}',
    });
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

  it('carries the opaque intent and channel in each status callback URL', async () => {
    const { fetch, calls } = stubFetch(() => json(201, { sid: 'SMcorrelated' }));
    const provider = createTwilioProvider({ ...config, fetch });
    const message = { from: '+447700900290', to: '+447700900401', body: 'Hello', turnId: 'synthetic-intent' };
    await provider.sendWhatsApp(message);
    await provider.sendSms(message);
    for (const [index, channel] of ['whatsapp', 'sms'].entries()) {
      const callback = new URL(new URLSearchParams(String(calls[index]!.init.body)).get('StatusCallback')!);
      expect(callback.searchParams.get('turnId')).toBe(message.turnId);
      expect(callback.searchParams.get('channel')).toBe(channel);
    }
  });

  it.each([200, 408, 409, 500, 503])(
    'preserves uncertainty for an ambiguous HTTP %i response',
    async (status) => {
      const provider = createTwilioProvider({ ...config, fetch: stubFetch(() => json(status, {})).fetch });
      await expect(
        provider.sendSms({ from: 'synthetic-from', to: 'synthetic-to', body: 'Hello' }),
      ).rejects.toMatchObject({ outcome: 'unknown' });
    },
  );
});

describe('the Resend adapter', () => {
  it('uses the supplied stable provider idempotency key', async () => {
    const { fetch, calls } = stubFetch(() => json(200, { id: 'email-correlated' }));
    await createResendProvider({ apiKey: 're_test', fetch }).sendEmail({
      from: 'hello@example.invalid',
      to: 'customer@example.invalid',
      subject: 'Hello',
      text: 'Hello',
      idempotencyKey: 'handy:synthetic-intent:email',
      turnId: 'synthetic-intent',
    });
    expect(calls[0]!.init.headers).toMatchObject({ 'Idempotency-Key': 'handy:synthetic-intent:email' });
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({
      tags: [{ name: 'handy_turn_id', value: 'synthetic-intent' }],
    });
  });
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
        cc: ['hello+k3f8q2rm@example.invalid'],
        received_for: ['hello+k3f8q2rm@example.invalid'],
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
      cc: ['hello+k3f8q2rm@example.invalid'],
      receivedFor: ['hello+k3f8q2rm@example.invalid'],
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

describe('the Twilio voice adapter', () => {
  it('places a call from the business number and asks which kind of answer it was', async () => {
    const { fetch, calls } = stubFetch(() => json(201, { sid: 'CAvoice0001' }));
    const voice = createTwilioVoiceProvider({ accountSid: 'ACtest', authToken: 'token', fetch });
    expect(
      await voice.placeCall({
        to: '+447700900100',
        from: '+447700900290',
        answerUrl: 'https://api.example.invalid/answer',
        statusCallbackUrl: 'https://api.example.invalid/status',
        timeoutSeconds: 25,
        machineDetection: true,
      }),
    ).toEqual({ sid: 'CAvoice0001' });
    const body = String(calls[0]?.init.body);
    expect(body).toContain('To=%2B447700900100');
    expect(body).toContain('From=%2B447700900290');
    expect(body).toContain('MachineDetection=Enable');
    for (const event of ['initiated', 'ringing', 'answered', 'completed']) {
      expect(body).toContain(`StatusCallbackEvent=${event}`);
    }
    const refused = createTwilioVoiceProvider({
      accountSid: 'ACtest',
      authToken: 'token',
      fetch: stubFetch(() => json(400, { message: 'no such number' })).fetch,
    });
    await expect(
      refused.placeCall({
        to: '+447700900100',
        from: '+447700900290',
        answerUrl: 'https://api.example.invalid/answer',
        statusCallbackUrl: 'https://api.example.invalid/status',
        timeoutSeconds: 25,
        machineDetection: true,
      }),
    ).rejects.toThrow(/no such number/);
  });

  // The ask: a call answered by Ben's voicemail is treated as missed, which ends the greeting's leg.
  it('hangs up one leg by its own id, and says when the provider would not', async () => {
    const { fetch, calls } = stubFetch(() => json(200, { sid: 'CAvoice0002', status: 'completed' }));
    const voice = createTwilioVoiceProvider({ accountSid: 'ACtest', authToken: 'token', fetch });
    await voice.endCall('CAvoice0002');
    expect(calls[0]?.url).toBe('https://api.twilio.com/2010-04-01/Accounts/ACtest/Calls/CAvoice0002.json');
    expect(calls[0]?.init.method).toBe('POST');
    expect(String(calls[0]?.init.body)).toBe('Status=completed');
    const refused = createTwilioVoiceProvider({
      accountSid: 'ACtest',
      authToken: 'token',
      fetch: stubFetch(() => json(404, { message: 'no such call' })).fetch,
    });
    await expect(refused.endCall('CAvoice0003')).rejects.toThrow(/no such call/);
  });
});

describe('the Twilio line type lookup', () => {
  it('asks Lookup v2 for line type intelligence and reads it down to four kinds', async () => {
    const answers: Record<string, unknown> = {
      '+447700900001': { line_type_intelligence: { type: 'mobile' } },
      '+441632960001': { line_type_intelligence: { type: 'landline' } },
      '+447700900002': { line_type_intelligence: { type: 'nonFixedVoip' } },
      '+447700900003': { line_type_intelligence: { type: 'tollFree' } },
      '+447700900004': { line_type_intelligence: null },
    };
    const { fetch, calls } = stubFetch((call) =>
      json(200, answers[decodeURIComponent(new URL(call.url).pathname.split('/').at(-1)!)]),
    );
    const twilio = createTwilioProvider({ accountSid: 'ACtest', authToken: 'token', fetch });
    expect(await Promise.all(Object.keys(answers).map((phone) => twilio.lineType(phone)))).toEqual([
      'mobile',
      'landline',
      'voip',
      'unknown',
      'unknown',
    ]);
    const url = new URL(calls[0]!.url);
    expect(url.origin).toBe('https://lookups.twilio.com');
    expect(url.pathname).toBe('/v2/PhoneNumbers/%2B447700900001');
    expect(url.searchParams.get('Fields')).toBe('line_type_intelligence');
    expect(calls[0]!.init.method).toBe('GET');
  });

  it('throws when Lookup does not answer, so the gate can fall back to the numbering plan', async () => {
    const { fetch } = stubFetch(() => json(503, {}));
    const twilio = createTwilioProvider({ accountSid: 'ACtest', authToken: 'token', fetch });
    await expect(twilio.lineType('+447700900001')).rejects.toThrow(/503/);
  });
});

describe('the Deepgram transcriber', () => {
  it('labels the two channels in the order the call was recorded', () => {
    expect(
      transcriptFromDeepgram(
        {
          results: {
            channels: [
              { alternatives: [{ transcript: 'On my way.' }] },
              { alternatives: [{ transcript: '  ' }] },
              { alternatives: [{ transcript: 'Thanks.' }] },
            ],
          },
        },
        ['Customer', 'Handyman'],
      ),
    ).toBe('[Customer]: On my way.\n[Speaker 3]: Thanks.');
    expect(transcriptFromDeepgram({ results: { channels: [] } })).toBeNull();
  });

  // Intent (HAO-269 change 6): a two-person call keeps its order. Deepgram reads each leg of the
  // recording as one channel, with every word timed on the recording's one clock.
  it('keeps a two-person call in the order it was spoken', () => {
    const leg = (...said: Array<[start: number, text: string]>) => ({
      alternatives: [
        {
          transcript: said.map(([, text]) => text).join(' '),
          words: said.flatMap(([from, text]) =>
            text.split(' ').map((word, i) => ({
              word: word.toLowerCase().replace(/[^a-z]/g, ''),
              punctuated_word: word,
              start: from + i * 0.3,
              end: from + i * 0.3 + 0.25,
            })),
          ),
        },
      ],
    });
    expect(
      transcriptFromDeepgram(
        {
          results: {
            channels: [
              leg([5, 'This week, if you can.'], [14, 'Yes, I will do it now']),
              // Ben pauses mid-thought with no full stop, and the customer's answer lands in the gap.
              leg(
                [0, 'Hello, it is Ben. When would suit you?'],
                [9, 'Could you send me a photo'],
                [18, 'Thanks'],
              ),
            ],
          },
        },
        ['Customer', 'Ben'],
      ),
    ).toBe(
      [
        '[Ben]: Hello, it is Ben. When would suit you?',
        '[Customer]: This week, if you can.',
        '[Ben]: Could you send me a photo',
        '[Customer]: Yes, I will do it now',
        '[Ben]: Thanks',
      ].join('\n'),
    );
  });

  it('sends the recording and uses the call’s own speaker labels', async () => {
    const { fetch, calls } = stubFetch(() =>
      json(200, { results: { channels: [{ alternatives: [{ transcript: 'Hello' }] }] } }),
    );
    const transcriber = createDeepgramCallTranscriber({
      apiKey: 'dg_test',
      fetch,
      speakers: ['Handyman', 'Customer'],
      readAudio: async () => ({ bytes: Uint8Array.from([1, 2, 3]), contentType: 'audio/wav' }),
    });
    expect(
      await transcriber.transcribe({
        bridgeId: 'bridge-1',
        recordingDocumentId: 'doc-1',
        speakers: ['Customer', 'Handyman'],
      }),
    ).toBe('[Customer]: Hello');
    expect(calls[0]?.url).toContain('/v1/listen?');
    expect(calls[0]?.url).toContain('multichannel=true');
    expect(calls[0]?.init.headers).toMatchObject({ authorization: 'Token dg_test' });
  });

  it('asks for Nova-3 in UK English with diarisation and the business’s keyterms (TECHNICAL-DECISIONS 12)', async () => {
    const { fetch, calls } = stubFetch(() =>
      json(200, { results: { channels: [{ alternatives: [{ transcript: 'Two fence panels' }] }] } }),
    );
    const transcriber = createDeepgramCallTranscriber({
      apiKey: 'dg_test',
      fetch,
      readAudio: async () => ({ bytes: Uint8Array.from([1, 2, 3]), contentType: 'audio/wav' }),
    });
    await transcriber.transcribe({
      bridgeId: 'bridge-1',
      recordingDocumentId: 'doc-1',
      keyterms: ['fence panel', 'gravel board'],
    });
    const url = new URL(calls[0]!.url);
    expect(url.searchParams.get('model')).toBe('nova-3');
    expect(url.searchParams.get('language')).toBe('en-GB');
    expect(url.searchParams.get('diarize')).toBe('true');
    expect(url.searchParams.get('multichannel')).toBe('true');
    expect(url.searchParams.getAll('keyterm')).toEqual(['fence panel', 'gravel board']);
  });
});

describe('the Deepgram voice-note transcriber (ruling 206)', () => {
  it('sends the voice note in its own format on one channel and returns its words with the seconds billed', async () => {
    const { fetch, calls } = stubFetch(() =>
      json(200, {
        metadata: { duration: 7.5 },
        results: { channels: [{ alternatives: [{ transcript: ' My tap is dripping. ' }] }] },
      }),
    );
    const transcribe = createDeepgramVoiceNoteTranscriber({ apiKey: 'dg_test', fetch });
    expect(
      await transcribe({ bytes: Uint8Array.from([1, 2, 3]), mime: 'audio/ogg', keyterms: ['artex'] }),
    ).toEqual({
      ok: true,
      text: 'My tap is dripping.',
      seconds: 7.5,
      model: 'nova-3',
      durationMs: expect.any(Number),
    });
    const url = new URL(calls[0]!.url);
    expect(url.searchParams.get('model')).toBe('nova-3');
    expect(url.searchParams.get('language')).toBe('en-GB');
    expect(url.searchParams.has('multichannel')).toBe(false);
    expect(url.searchParams.has('diarize')).toBe(false);
    expect(url.searchParams.getAll('keyterm')).toEqual(['artex']);
    expect(calls[0]?.init.headers).toMatchObject({
      authorization: 'Token dg_test',
      'content-type': 'audio/ogg',
    });
  });

  it('comes back with a reason, never words, when nobody spoke, the provider refuses or cannot be reached', async () => {
    const silent = stubFetch(() =>
      json(200, { results: { channels: [{ alternatives: [{ transcript: '' }] }] } }),
    );
    expect(
      await createDeepgramVoiceNoteTranscriber({ apiKey: 'dg_test', fetch: silent.fetch })({
        bytes: Uint8Array.from([1]),
        mime: 'audio/ogg',
      }),
    ).toEqual({ ok: false, reason: 'nobody spoke in the voice note' });
    const refused = stubFetch(() => json(401, { err_code: 'INVALID_AUTH' }));
    expect(
      await createDeepgramVoiceNoteTranscriber({ apiKey: 'dg_test', fetch: refused.fetch })({
        bytes: Uint8Array.from([1]),
        mime: 'audio/ogg',
      }),
    ).toEqual({ ok: false, reason: 'Deepgram refused the voice note (401)' });
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    expect(
      await createDeepgramVoiceNoteTranscriber({ apiKey: 'dg_test', fetch: down })({
        bytes: Uint8Array.from([1]),
        mime: 'audio/ogg',
      }),
    ).toEqual({ ok: false, reason: 'Deepgram could not be reached: TypeError' });
    expect(() => createDeepgramVoiceNoteTranscriber({ apiKey: '' })).toThrow(/API key/);
  });
});
