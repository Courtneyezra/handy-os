import { ProviderSendError } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';

export type WireEntry = Readonly<{
  channel: 'whatsapp' | 'sms' | 'email';
  attempt: number;
  request: { to: string };
}> &
  (
    | { event: 'submitted' }
    | { event: 'applied'; providerId: string }
    | { event: 'failed'; outcome: 'rejected' | 'unknown' }
  );

export function captureIncumbentMessages(prefix: string, record: (entry: WireEntry) => void) {
  const fake = createFakeProviders(prefix);
  let ordinal = 0;
  function capture<T extends { to: string }>(
    channel: WireEntry['channel'],
    send: (request: T) => Promise<{ id: string }>,
  ) {
    return async (request: T) => {
      const entry = { channel, attempt: ++ordinal, request };
      record({ ...entry, event: 'submitted' });
      try {
        const result = await send(request);
        record({ ...entry, event: 'applied', providerId: result.id });
        return result;
      } catch (error) {
        record({
          ...entry,
          event: 'failed',
          outcome: error instanceof ProviderSendError ? error.outcome : 'unknown',
        });
        throw error;
      }
    };
  }
  return {
    ...fake,
    messaging: {
      ...fake.messaging,
      sendWhatsApp: capture('whatsapp', fake.messaging.sendWhatsApp),
      sendSms: capture('sms', fake.messaging.sendSms),
    },
    email: { ...fake.email, sendEmail: capture('email', fake.email.sendEmail) },
  };
}
