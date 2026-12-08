/**
 * Pushover, behind the push adapter: one push notification to one person's devices. Plain `fetch`,
 * handed in for tests. The application token is a credential a host hands in from its environment
 * (`PUSHOVER_APP_TOKEN`); who is told is a setting (`call.alert_pushover_keys`).
 *
 * `sendPush` is a wire like the three `send*` methods of the messaging and email adapters: only the
 * staff alert (`../call-alert.ts`) calls it, and the lint refuses a call anywhere else.
 */
import { refuseProductionHost } from '@handy-os/contracts';

/** One push notification, as the alert builds it. Nothing here is stored. */
export interface PushMessage {
  /** The recipient's Pushover user key. */
  userKey: string;
  title: string;
  body: string;
  /** Opened when the notification is tapped. */
  url?: string;
  urlTitle?: string;
  /** Sent at high priority: it sounds through the recipient's quiet hours. */
  urgent?: boolean;
  /**
   * Sent at emergency priority: Pushover repeats it every `retrySeconds` until the recipient
   * acknowledges it or `expireSeconds` pass, and returns a receipt to read the answer with.
   */
  emergency?: { retrySeconds: number; expireSeconds: number };
}

export interface PushReceipt {
  /** The recipient tapped Acknowledge. */
  acknowledged: boolean;
  /** Pushover has stopped repeating it, acknowledged or not. */
  expired: boolean;
}

export interface PushProvider {
  /** `receipt` is set for an emergency message. */
  sendPush(message: PushMessage): Promise<{ id: string; receipt?: string }>;
  /**
   * Whether an emergency message was acknowledged. Pushover's acknowledgement callback is unsigned,
   * so the answer is read from the receipt, never taken from a request someone else could send.
   */
  readReceipt(receipt: string): Promise<PushReceipt>;
  /** Stop an emergency message repeating. A receipt already over is not an error. */
  cancelReceipt(receipt: string): Promise<void>;
}

export interface PushoverConfig {
  appToken: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  apiUrl?: string;
}

/** Pushover's limits on a message's parts, in characters. */
const TITLE_MAX = 250;
const BODY_MAX = 1024;
const URL_MAX = 512;
const URL_TITLE_MAX = 100;

export function createPushoverProvider(config: PushoverConfig): PushProvider {
  if (!config.appToken) throw new Error('the Pushover provider needs an application token');
  const doFetch = config.fetch ?? globalThis.fetch;
  const origin = (config.apiUrl ?? 'https://api.pushover.net').replace(/\/$/, '');
  const url = `${origin}/1/messages.json`;

  return {
    async sendPush(message) {
      const body = new URLSearchParams({
        token: config.appToken,
        user: message.userKey,
        title: message.title.slice(0, TITLE_MAX),
        message: message.body.slice(0, BODY_MAX) || message.title.slice(0, BODY_MAX),
        priority: message.emergency ? '2' : message.urgent ? '1' : '0',
      });
      // Pushover refuses an emergency retry under 30 s and an expiry over 3 hours.
      if (message.emergency) {
        body.set('retry', String(Math.max(30, Math.round(message.emergency.retrySeconds))));
        body.set(
          'expire',
          String(Math.min(10_800, Math.max(30, Math.round(message.emergency.expireSeconds)))),
        );
      }
      if (message.url && message.url.length <= URL_MAX) {
        body.set('url', message.url);
        if (message.urlTitle) body.set('url_title', message.urlTitle.slice(0, URL_TITLE_MAX));
      }
      let response: Response;
      try {
        response = await doFetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
          body: body.toString(),
          signal: AbortSignal.timeout(config.timeoutMs ?? 10_000),
        });
      } catch (error) {
        throw new Error(
          `Pushover could not be reached: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      const payload = (await response.json().catch(() => null)) as {
        status?: unknown;
        request?: unknown;
        receipt?: unknown;
        errors?: unknown;
      } | null;
      if (!response.ok || payload?.status !== 1)
        // Pushover's errors name the field at fault, never the token or the key's value.
        throw new Error(
          `Pushover refused the alert (${response.status}): ${
            Array.isArray(payload?.errors) ? payload.errors.join('; ').slice(0, 200) : 'no reason given'
          }`,
        );
      return {
        id: typeof payload.request === 'string' ? payload.request : '',
        ...(message.emergency && typeof payload.receipt === 'string' && payload.receipt
          ? { receipt: payload.receipt }
          : {}),
      };
    },
    async readReceipt(receipt) {
      const answer = await receiptCall(
        `/1/receipts/${encodeURIComponent(receipt)}.json?token=${encodeURIComponent(config.appToken)}`,
        'GET',
      );
      return { acknowledged: answer.acknowledged === 1, expired: answer.expired === 1 };
    },
    async cancelReceipt(receipt) {
      await receiptCall(
        `/1/receipts/${encodeURIComponent(receipt)}/cancel.json`,
        'POST',
        new URLSearchParams({ token: config.appToken }),
      );
    },
  };

  async function receiptCall(
    path: string,
    method: 'GET' | 'POST',
    body?: URLSearchParams,
  ): Promise<{ acknowledged?: unknown; expired?: unknown }> {
    let response: Response;
    try {
      response = await doFetch(`${origin}${path}`, {
        method,
        headers: {
          accept: 'application/json',
          ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        },
        ...(body ? { body: body.toString() } : {}),
        signal: AbortSignal.timeout(config.timeoutMs ?? 10_000),
      });
    } catch (error) {
      throw new Error(
        `Pushover could not be reached: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    const payload = (await response.json().catch(() => null)) as {
      status?: unknown;
      acknowledged?: unknown;
      expired?: unknown;
    } | null;
    if (!response.ok || payload?.status !== 1)
      throw new Error(`Pushover refused the receipt request (${response.status})`);
    return payload;
  }
}

export interface FakePushProvider extends PushProvider {
  /** Every push the wire accepted, in order. */
  readonly sent: PushMessage[];
  /** Refuse every push to this user key from now on. */
  failFor(userKey: string): void;
  /** The recipient of an emergency message taps Acknowledge. */
  acknowledge(receipt: string): void;
  /** Receipts cancelled through `cancelReceipt`. */
  readonly cancelled: string[];
}

/** An in-memory push provider for tests: it records what it was handed and fails when told to. */
export function createFakePushProvider(): FakePushProvider {
  refuseProductionHost('the fake push provider');
  const sent: PushMessage[] = [];
  const failing = new Set<string>();
  const acknowledged = new Set<string>();
  const cancelled: string[] = [];
  return {
    sent,
    failFor: (userKey) => void failing.add(userKey),
    acknowledge: (receipt) => void acknowledged.add(receipt),
    cancelled,
    async sendPush(message) {
      if (failing.has(message.userKey)) throw new Error('fake push refused');
      sent.push(message);
      return {
        id: `push-${sent.length}`,
        ...(message.emergency ? { receipt: `receipt${sent.length}` } : {}),
      };
    },
    async readReceipt(receipt) {
      return { acknowledged: acknowledged.has(receipt), expired: false };
    },
    async cancelReceipt(receipt) {
      cancelled.push(receipt);
    },
  };
}
