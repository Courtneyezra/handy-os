/**
 * Twilio, behind the messaging adapter: WhatsApp and SMS from the business number, and the line type
 * of a number from Lookup v2, over Twilio's REST API with plain `fetch`. Nothing in the tests reaches
 * it: `fetch` is handed in.
 */
import { CONTENT_SID, type LineType } from '@handy-os/contracts';
import { ProviderSendError, type MessagingProvider } from './types';

/** Lookup v2's `line_type_intelligence.type`, read down to the four kinds the gate decides on. */
export function lineTypeFromLookup(body: unknown): LineType {
  const type =
    body && typeof body === 'object'
      ? (body as { line_type_intelligence?: { type?: unknown } | null }).line_type_intelligence?.type
      : undefined;
  if (type === 'mobile') return 'mobile';
  if (type === 'landline') return 'landline';
  if (type === 'fixedVoip' || type === 'nonFixedVoip') return 'voip';
  return 'unknown';
}

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  /** Where Twilio reports each message's delivery: the signed message-status webhook. */
  statusCallbackUrl?: string;
  fetch?: typeof fetch;
  /** A hung connection fails rather than holding a send open. */
  timeoutMs?: number;
  apiUrl?: string;
  /** Lookup's own host. */
  lookupUrl?: string;
  /** The messaging host that serves the v3 typing indicator. */
  messagingUrl?: string;
  /** The typing call's own limit: it shows nothing useful once Twilio's 25 s display would have run on, and it is never worth the 15 s a send waits. */
  typingTimeoutMs?: number;
}

/** A Twilio message sid: the id of a WhatsApp message the customer sent us. */
const MESSAGE_SID = /^(SM|MM)[0-9a-f]{32}$/i;

export function createTwilioProvider(config: TwilioConfig): MessagingProvider {
  if (!config.accountSid || !config.authToken)
    throw new Error('the Twilio provider needs an account sid and an auth token');
  const doFetch = config.fetch ?? globalThis.fetch;
  const url = `${(config.apiUrl ?? 'https://api.twilio.com').replace(/\/$/, '')}/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/Messages.json`;
  const authorization = `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64')}`;

  const post = async (
    fields: Record<string, string>,
    turnId?: string,
    channel?: string,
  ): Promise<{ id: string }> => {
    if (config.statusCallbackUrl) {
      const callback = new URL(config.statusCallbackUrl);
      if (turnId) {
        callback.searchParams.set('turnId', turnId);
        callback.searchParams.set('channel', channel!);
      }
      fields.StatusCallback = callback.toString();
    }
    let response: Response;
    try {
      response = await doFetch(url, {
        method: 'POST',
        headers: { authorization, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields).toString(),
        signal: AbortSignal.timeout(config.timeoutMs ?? 15_000),
      });
    } catch (error) {
      throw new ProviderSendError(
        `Twilio could not be reached: ${error instanceof Error ? error.message : String(error)}`,
        null,
      );
    }
    const answer = (await response.json().catch(() => ({}))) as {
      sid?: string;
      code?: number;
      message?: string;
    };
    if (!response.ok || !answer.sid)
      throw new ProviderSendError(
        answer.message ?? `Twilio answered HTTP ${response.status}`,
        typeof answer.code === 'number' ? answer.code : null,
        response.status,
      );
    return { id: answer.sid };
  };

  return {
    sendWhatsApp: (message) => {
      if (message.template && !CONTENT_SID.test(message.template.id))
        throw new TypeError('WhatsApp templates require a real Twilio ContentSid');
      return post(
        {
          From: `whatsapp:${message.from}`,
          To: `whatsapp:${message.to}`,
          ...(message.template
            ? {
                ContentSid: message.template.id,
                ContentVariables: JSON.stringify(message.template.variables ?? {}),
              }
            : { Body: message.body }),
        },
        message.turnId,
        'whatsapp',
      );
    },
    sendSms: (message) =>
      post({ From: message.from, To: message.to, Body: message.body }, message.turnId, 'sms'),
    showTyping: async ({ messageId }) => {
      if (!MESSAGE_SID.test(messageId)) return;
      const response = await doFetch(
        `${(config.messagingUrl ?? 'https://messaging.twilio.com').replace(/\/$/, '')}/v3/Indicators/Typing.json`,
        {
          method: 'POST',
          headers: { authorization, 'content-type': 'application/json' },
          // Upper case: Twilio's v3 schema allows only `WHATSAPP`. Its documentation's parameter
          // table shows `whatsapp`, and every call sending that was answered HTTP 400.
          body: JSON.stringify({ channel: 'WHATSAPP', messageId }),
          signal: AbortSignal.timeout(config.typingTimeoutMs ?? 2_000),
        },
      );
      if (!response.ok) {
        const answer = ((await response.json().catch(() => null)) ?? {}) as {
          code?: unknown;
          message?: unknown;
        };
        const reason = [
          typeof answer.code === 'number' ? `error ${answer.code}` : '',
          typeof answer.message === 'string' ? answer.message : '',
        ]
          .filter(Boolean)
          .join(': ');
        throw new Error(
          `Twilio typing indicator answered HTTP ${response.status}${reason ? ` (Twilio ${reason})` : ''}`,
        );
      }
    },
    lineType: async (phone) => {
      const lookup = `${(config.lookupUrl ?? 'https://lookups.twilio.com').replace(/\/$/, '')}/v2/PhoneNumbers/${encodeURIComponent(phone)}?Fields=line_type_intelligence`;
      const response = await doFetch(lookup, {
        method: 'GET',
        headers: { authorization },
        signal: AbortSignal.timeout(config.timeoutMs ?? 15_000),
      });
      if (!response.ok) throw new Error(`Twilio Lookup answered HTTP ${response.status}`);
      return lineTypeFromLookup(await response.json());
    },
  };
}
