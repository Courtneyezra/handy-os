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
}

export interface PushProvider {
  sendPush(message: PushMessage): Promise<{ id: string }>;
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
  const url = `${(config.apiUrl ?? 'https://api.pushover.net').replace(/\/$/, '')}/1/messages.json`;

  return {
    async sendPush(message) {
      const body = new URLSearchParams({
        token: config.appToken,
        user: message.userKey,
        title: message.title.slice(0, TITLE_MAX),
        message: message.body.slice(0, BODY_MAX) || message.title.slice(0, BODY_MAX),
        priority: message.urgent ? '1' : '0',
      });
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
        errors?: unknown;
      } | null;
      if (!response.ok || payload?.status !== 1)
        // Pushover's errors name the field at fault, never the token or the key's value.
        throw new Error(
          `Pushover refused the alert (${response.status}): ${
            Array.isArray(payload?.errors) ? payload.errors.join('; ').slice(0, 200) : 'no reason given'
          }`,
        );
      return { id: typeof payload.request === 'string' ? payload.request : '' };
    },
  };
}

export interface FakePushProvider extends PushProvider {
  /** Every push the wire accepted, in order. */
  readonly sent: PushMessage[];
  /** Refuse every push to this user key from now on. */
  failFor(userKey: string): void;
}

/** An in-memory push provider for tests: it records what it was handed and fails when told to. */
export function createFakePushProvider(): FakePushProvider {
  refuseProductionHost('the fake push provider');
  const sent: PushMessage[] = [];
  const failing = new Set<string>();
  return {
    sent,
    failFor: (userKey) => void failing.add(userKey),
    async sendPush(message) {
      if (failing.has(message.userKey)) throw new Error('fake push refused');
      sent.push(message);
      return { id: `push-${sent.length}` };
    },
  };
}
