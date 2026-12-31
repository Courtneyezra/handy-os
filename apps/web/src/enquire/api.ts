/**
 * The web form's one post, as the page calls it.
 *
 * Nobody is signed in. The business id in the address is which business the enquiry joins. The
 * answer is held to `FormEnquiryAccepted` before the page says it went.
 */
import { FormEnquiryAccepted, formEnquiryPath, type FormEnquiryRequest } from '@handy-os/contracts';

/** A post the API refused, or an answer that was not what the contract promises. */
export class EnquiryFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly fields: string[],
  ) {
    super(`the enquiry form's API answered ${status} ${code}`);
    this.name = 'EnquiryFailure';
  }
}

export interface EnquiryClient {
  /** Send the form. The same submission id again is the same send. */
  submit(request: FormEnquiryRequest): Promise<FormEnquiryAccepted>;
}

export interface EnquiryClientOptions {
  businessId: string;
  /** The API's origin; the web app's own when not given. */
  baseUrl?: string;
  fetch?: typeof fetch;
}

export function createEnquiryClient({
  businessId,
  baseUrl = '',
  fetch: request = fetch,
}: EnquiryClientOptions): EnquiryClient {
  return {
    async submit(body) {
      const post = (sent: FormEnquiryRequest) =>
        request(`${baseUrl}${formEnquiryPath(businessId)}`, {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify(sent),
        });
      let response: Response;
      try {
        response = await post(body);
        // A route deployed before the reminder box refuses its field with a 422: the enquiry goes again
        // without it, so a rollout or rollback loses no request, and with no choice on it no reminder follows.
        if (response.status === 422 && body.noReminders !== undefined) {
          response = await post({ ...body, noReminders: undefined });
        }
      } catch {
        throw new EnquiryFailure(0, 'unreachable', []);
      }
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const record = payload && typeof payload === 'object' ? payload : {};
        const code = 'error' in record && typeof record.error === 'string' ? record.error : 'error';
        const fields =
          'fields' in record && Array.isArray(record.fields)
            ? record.fields.filter((field): field is string => typeof field === 'string')
            : [];
        throw new EnquiryFailure(response.status, code, fields);
      }
      const parsed = FormEnquiryAccepted.safeParse(payload);
      if (!parsed.success) throw new EnquiryFailure(0, 'unexpected_answer', []);
      return parsed.data;
    },
  };
}
