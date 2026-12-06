import { describe, expect, it } from 'vitest';
import { createFakeProviders } from './fakes';
import { stagingProviders, stagingVoice } from './staging';
import { ProviderSendError } from './types';
import { createFakeVoiceProvider } from './voice-fakes';

const allow = { phones: ['+447700900101'], emails: ['founder@example.invalid'] };
const from = '+447700900100';

describe('staging providers', () => {
  it('sends to an allowlisted phone or email and refuses everyone else before the provider', async () => {
    const fakes = createFakeProviders();
    const staging = stagingProviders(fakes, allow);
    await staging.messaging.sendSms({ from, to: '+447700900101', body: 'hi' });
    await staging.messaging.sendWhatsApp({ from, to: '+447700900101', body: 'hi' });
    await staging.email.sendEmail({
      from: 'Handy <desk@example.invalid>',
      to: 'Founder@Example.invalid',
      subject: 's',
      text: 't',
    });
    await expect(staging.messaging.sendSms({ from, to: '+447700900102', body: 'hi' })).rejects.toThrow(
      ProviderSendError,
    );
    await expect(staging.messaging.sendWhatsApp({ from, to: '+447700900102', body: 'hi' })).rejects.toThrow(
      ProviderSendError,
    );
    await expect(
      staging.email.sendEmail({
        from: 'Handy <desk@example.invalid>',
        to: 'someone@example.invalid',
        subject: 's',
        text: 't',
      }),
    ).rejects.toThrow(ProviderSendError);
    expect(fakes.messaging.sent.map((sent) => sent.to)).toEqual(['+447700900101', '+447700900101']);
    expect(fakes.email.sent.map((sent) => sent.to)).toEqual(['Founder@Example.invalid']);
  });

  it('shows typing only to an allowlisted phone', async () => {
    const fakes = createFakeProviders();
    const staging = stagingProviders(fakes, allow);
    await staging.messaging.showTyping!({ to: '+447700900101', messageId: 'SMa' });
    await expect(staging.messaging.showTyping!({ to: '+447700900102', messageId: 'SMb' })).rejects.toThrow(
      ProviderSendError,
    );
    expect(fakes.messaging.typing).toEqual([{ to: '+447700900101', messageId: 'SMa' }]);
  });

  it('still reads a received email from anyone', async () => {
    const fakes = createFakeProviders();
    const email = {
      id: 'em_1',
      from: 'stranger@example.invalid',
      to: ['desk@example.invalid'],
      subject: 'A job',
      text: 'Can you fix a tap?',
      html: null,
      headers: {},
      messageId: null,
      attachments: [],
    };
    fakes.email.inbox.set('em_1', email);
    expect(await stagingProviders(fakes, allow).email.fetchReceived('em_1')).toEqual(email);
  });

  it('places a call only to an allowlisted phone', async () => {
    const voice = createFakeVoiceProvider();
    const staging = stagingVoice(voice, allow);
    const request = {
      from,
      answerUrl: 'https://api.example.invalid/answer',
      statusCallbackUrl: 'https://api.example.invalid/status',
      timeoutSeconds: 25,
      machineDetection: true,
    };
    await staging.placeCall({ ...request, to: '+447700900101' });
    await expect(staging.placeCall({ ...request, to: '+447700900102' })).rejects.toThrow(ProviderSendError);
    expect(voice.placed.map((placed) => placed.to)).toEqual(['+447700900101']);
  });
});
