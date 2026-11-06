/**
 * The privacy notice's one read, as the page calls it. Nobody is signed in and nothing in the
 * address names anyone: the API answers for the business the deployment serves. The answer is held
 * to `PrivacyNoticeView` before the page prints a word of it.
 */
import { PRIVACY_NOTICE_ROUTE, PrivacyNoticeView } from '@handy-os/contracts';

/** A read the API refused, or an answer that was not what the contract promises. */
export class PrivacyNoticeFailure extends Error {
  constructor(readonly status: number) {
    super(`the privacy notice's API answered ${status}`);
    this.name = 'PrivacyNoticeFailure';
  }
}

export interface PrivacyClient {
  notice(): Promise<PrivacyNoticeView>;
}

export interface PrivacyClientOptions {
  /** The API's origin; the web app's own when not given. */
  baseUrl?: string;
  fetch?: typeof fetch;
}

export function createPrivacyClient({
  baseUrl = '',
  fetch: request = fetch,
}: PrivacyClientOptions = {}): PrivacyClient {
  return {
    async notice() {
      let response: Response;
      try {
        response = await request(`${baseUrl}${PRIVACY_NOTICE_ROUTE}`, {
          headers: { accept: 'application/json' },
        });
      } catch {
        throw new PrivacyNoticeFailure(0);
      }
      if (!response.ok) throw new PrivacyNoticeFailure(response.status);
      const parsed = PrivacyNoticeView.safeParse(await response.json().catch(() => null));
      if (!parsed.success) throw new PrivacyNoticeFailure(0);
      return parsed.data;
    },
  };
}
