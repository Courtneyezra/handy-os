/**
 * Staging reaches only the people on its allowlist: an SMS, a WhatsApp, an email or a placed call
 * to anyone else is refused before the provider is asked. Reading a received email is not a send,
 * so it passes through.
 */
import type { StagingAllowlist } from '@handy-os/contracts';
import { ProviderSendError, type Providers } from './types';
import type { VoiceProvider } from './voice';

const refused = () => new ProviderSendError('staging refuses a recipient not on its allowlist', null);

/**
 * Whether staging may reach this phone, by SMS, WhatsApp or a call leg. The office's SIP address
 * (`call.office_sip`) is held to the same list, compared whole: unlisted, staging does not ring it.
 */
export function stagingPhoneAllowed(allow: StagingAllowlist): (phone: string) => boolean {
  return (phone) => allow.phones.includes(phone);
}

export function stagingProviders(providers: Providers, allow: StagingAllowlist): Providers {
  const phone = stagingPhoneAllowed(allow);
  return {
    messaging: {
      sendSms: async (message) => {
        if (!phone(message.to)) throw refused();
        return providers.messaging.sendSms(message);
      },
      sendWhatsApp: async (message) => {
        if (!phone(message.to)) throw refused();
        return providers.messaging.sendWhatsApp(message);
      },
      ...(providers.messaging.showTyping
        ? {
            showTyping: async (request: { to: string; messageId: string }) => {
              if (!phone(request.to)) throw refused();
              return providers.messaging.showTyping!(request);
            },
          }
        : {}),
      lineType: (number) => providers.messaging.lineType(number),
    },
    email: {
      sendEmail: async (message) => {
        if (!allow.emails.includes(message.to.trim().toLowerCase())) throw refused();
        return providers.email.sendEmail(message);
      },
      fetchReceived: (emailId) => providers.email.fetchReceived(emailId),
      ...(providers.email.listReceived
        ? { listReceived: (after?: string) => providers.email.listReceived!(after) }
        : {}),
      ...(providers.email.readAttachment
        ? { readAttachment: (emailId: string, id: string) => providers.email.readAttachment!(emailId, id) }
        : {}),
    },
  };
}

export function stagingVoice(voice: VoiceProvider, allow: StagingAllowlist): VoiceProvider {
  const phone = stagingPhoneAllowed(allow);
  return {
    placeCall: async (request) => {
      if (!phone(request.to)) throw refused();
      return voice.placeCall(request);
    },
    // A leg being ended was one this process dialled, so its number has passed the list already.
    endCall: (sid) => voice.endCall(sid),
  };
}
