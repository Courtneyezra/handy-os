/**
 * In-memory providers for tests and local development: they record what the gate handed them and
 * fail when told to. Nothing here touches a network.
 */
import { refuseProductionHost, type LineType } from '@handy-os/contracts';
import {
  ProviderSendError,
  type EmailMessage,
  type EmailProvider,
  type MessagingProvider,
  type Providers,
  type ReceivedEmail,
  type SmsMessage,
  type WhatsAppMessage,
} from './types';

export interface FakeMessagingProvider extends MessagingProvider {
  /** Every message a wire accepted, in order. */
  readonly sent: Array<
    | ({ channel: 'whatsapp' } & WhatsAppMessage & { id: string })
    | ({ channel: 'sms' } & SmsMessage & { id: string })
  >;
  /** Every send asked of the wire, in order, including those it refused or timed out on. */
  readonly attempted: Array<{ channel: 'whatsapp' | 'sms'; to: string; body: string }>;
  /** Refuse the next sends on a channel to a number with a provider error code (null: no code at all). */
  failNext(channel: 'whatsapp' | 'sms', to: string, code: number | null): void;
  /** Time out the next sends on a channel to a number: the provider may or may not have taken them. */
  loseNext(channel: 'whatsapp' | 'sms', to: string): void;
  /** Accept sends on a channel to a number again after `failNext` refused them. */
  recover(channel: 'whatsapp' | 'sms', to: string): void;
  /**
   * What a lookup says a number is. Unset test numbers read as mobile. `'error'` makes the lookup throw.
   */
  readonly lineTypes: Map<string, LineType | 'error'>;
  /** Every number a lookup was asked about, in order. */
  readonly lookedUp: string[];
  /** Every typing indicator asked for, in order. */
  readonly typing: Array<{ to: string; messageId: string }>;
  /** Every gap the gate waited before a later burst of a WhatsApp reply, in milliseconds. */
  readonly paced: number[];
}

export function createFakeMessagingProvider(
  idPrefix = '',
  onSent?: (message: FakeMessagingProvider['sent'][number]) => void | Promise<void>,
): FakeMessagingProvider {
  refuseProductionHost('the fake messaging provider');
  const sent: FakeMessagingProvider['sent'] = [];
  const attempted: FakeMessagingProvider['attempted'] = [];
  const failures = new Map<string, number | null>();
  const lineTypes = new Map<string, LineType | 'error'>();
  const lookedUp: string[] = [];
  const paced: number[] = [];
  const typing: Array<{ to: string; messageId: string }> = [];
  let n = 0;
  const lost = new Set<string>();
  const refuse = (channel: string, to: string) => {
    const key = `${channel}:${to}`;
    if (lost.has(key)) throw new ProviderSendError(`fake ${channel} timed out`, null, 408);
    if (!failures.has(key)) return;
    const code = failures.get(key) ?? null;
    throw new ProviderSendError(`fake ${channel} refused (${code ?? 'no code'})`, code, 400);
  };
  return {
    sent,
    attempted,
    lineTypes,
    lookedUp,
    paced,
    typing,
    async showTyping(request) {
      typing.push(request);
    },
    async pace(ms) {
      paced.push(ms);
    },
    failNext: (channel, to, code) => void failures.set(`${channel}:${to}`, code),
    loseNext: (channel, to) => void lost.add(`${channel}:${to}`),
    recover: (channel, to) => {
      failures.delete(`${channel}:${to}`);
      lost.delete(`${channel}:${to}`);
    },
    async lineType(phone) {
      lookedUp.push(phone);
      const set = lineTypes.get(phone);
      if (set === 'error') throw new Error('fake lookup could not be reached');
      if (set) return set;
      return 'mobile';
    },
    async sendWhatsApp(message) {
      attempted.push({ channel: 'whatsapp', to: message.to, body: message.body });
      refuse('whatsapp', message.to);
      // Twilio's rule for a template's values (error 21656).
      if (Object.values(message.template?.variables ?? {}).some((value) => /[\n\r\t]| {5}/.test(value)))
        throw new ProviderSendError('The ContentVariables Parameter is invalid', 21656, 400);
      const id = `SMfake${idPrefix}${String(++n).padStart(4, '0')}`;
      const receipt = { channel: 'whatsapp' as const, ...message, id };
      sent.push(receipt);
      await onSent?.(receipt);
      return { id };
    },
    async sendSms(message) {
      attempted.push({ channel: 'sms', to: message.to, body: message.body });
      refuse('sms', message.to);
      const id = `SMfake${idPrefix}${String(++n).padStart(4, '0')}`;
      const receipt = { channel: 'sms' as const, ...message, id };
      sent.push(receipt);
      await onSent?.(receipt);
      return { id };
    },
  };
}

export interface FakeEmailProvider extends EmailProvider {
  readonly sent: Array<EmailMessage & { id: string }>;
  /** The received emails `fetchReceived` can read, by id. */
  readonly inbox: Map<string, ReceivedEmail>;
  failNext(to: string): void;
  /** The attachments `readAttachment` can read, by `<emailId>/<attachmentId>`. */
  readonly attachments: Map<string, { bytes: Uint8Array; contentType: string }>;
  /** Make every read of received email fail, as when the provider is down. */
  unreadable: boolean;
}

export function createFakeEmailProvider(idPrefix = ''): FakeEmailProvider {
  refuseProductionHost('the fake email provider');
  const sent: FakeEmailProvider['sent'] = [];
  const inbox = new Map<string, ReceivedEmail>();
  const attachments = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const failures = new Set<string>();
  let n = 0;
  return {
    sent,
    inbox,
    attachments,
    unreadable: false,
    failNext: (to) => void failures.add(to),
    async sendEmail(message) {
      if (failures.has(message.to)) throw new ProviderSendError('fake email refused', null, 422);
      const id = `email-fake${idPrefix}-${String(++n).padStart(4, '0')}`;
      sent.push({ ...message, id });
      return { id };
    },
    async fetchReceived(emailId) {
      const email = this.unreadable ? undefined : inbox.get(emailId);
      if (!email) throw new Error(`fake email provider: received email ${emailId} could not be read`);
      return email;
    },
    async listReceived() {
      if (this.unreadable) throw new Error('fake email provider: received emails could not be listed');
      return { ids: [...inbox.keys()], hasMore: false };
    },
    async readAttachment(emailId, attachmentId) {
      const file = this.unreadable ? undefined : attachments.get(`${emailId}/${attachmentId}`);
      if (!file) throw new Error(`fake email provider: attachment ${attachmentId} could not be read`);
      return file;
    },
  };
}

export interface FakeProviders extends Providers {
  messaging: FakeMessagingProvider;
  email: FakeEmailProvider;
}

/** `idPrefix` keeps two fakes in one business from reusing the same delivery id. */
export const createFakeProviders = (
  idPrefix = '',
  onSent?: (message: FakeMessagingProvider['sent'][number]) => void | Promise<void>,
): FakeProviders => ({
  messaging: createFakeMessagingProvider(idPrefix, onSent),
  email: createFakeEmailProvider(idPrefix),
});

/**
 * `providers` while Twilio has suspended the account, as it does at a zero balance: it refuses every
 * WhatsApp and text with 20005 for as long as `suspended()` says. Email goes by another provider.
 */
export function withTwilioSuspended(providers: FakeProviders, suspended: () => boolean): FakeProviders {
  const refused =
    <M>(send: (message: M) => Promise<{ id: string }>) =>
    async (message: M) => {
      if (suspended()) throw new ProviderSendError('Account not active', 20005, 401);
      return send(message);
    };
  return {
    ...providers,
    messaging: {
      ...providers.messaging,
      sendWhatsApp: refused(providers.messaging.sendWhatsApp),
      sendSms: refused(providers.messaging.sendSms),
    },
  };
}

/**
 * A queued send's every try, `tries` of them one after another as its job makes them, with Twilio
 * refusing every WhatsApp and text (a suspended account, 20005) until the last. Answers what each try
 * returned, or the message it threw, and every WhatsApp and text that went.
 */
export async function triedThroughSuspension<T>(
  tries: number,
  send: (providers: FakeProviders) => Promise<T>,
): Promise<{ outcomes: Array<T | { threw: string }>; sent: FakeMessagingProvider['sent'] }> {
  let tried = 0;
  const providers = createFakeProviders(crypto.randomUUID());
  const suspended = withTwilioSuspended(providers, () => tried < tries);
  const outcomes: Array<T | { threw: string }> = [];
  while (tried < tries) {
    tried++;
    outcomes.push(
      await send(suspended).catch((error: unknown) => ({
        threw: error instanceof Error ? error.message : String(error),
      })),
    );
  }
  return { outcomes, sent: providers.messaging.sent };
}
