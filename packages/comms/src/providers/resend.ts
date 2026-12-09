/**
 * Resend, behind the email adapter: sending, and reading back a received email (Resend's
 * `email.received` webhook carries the id and no body). Plain `fetch`, handed in for tests.
 */
import { ProviderSendError, type EmailProvider, type ReceivedEmail } from './types';
import { createResendCustomerMediaProvider } from '../inbound-media';

export interface ResendConfig {
  apiKey: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  apiUrl?: string;
}

/** GET /emails/receiving/{id}, as Resend answers it. */
interface ResendReceived {
  id: string;
  from: string;
  to: string[];
  cc?: string[] | null;
  received_for?: string[] | null;
  subject: string | null;
  html: string | null;
  text: string | null;
  headers: Record<string, string> | null;
  message_id: string | null;
  created_at?: string | null;
  attachments?: Array<{
    id: string;
    filename: string | null;
    size: number;
    content_type: string;
    content_disposition: string | null;
  }> | null;
}

export function createResendProvider(config: ResendConfig): EmailProvider {
  if (!config.apiKey) throw new Error('the Resend provider needs an API key');
  const doFetch = config.fetch ?? globalThis.fetch;
  const base = (config.apiUrl ?? 'https://api.resend.com').replace(/\/$/, '');
  const attachmentReader = createResendCustomerMediaProvider({
    apiKey: config.apiKey,
    ...(config.fetch ? { fetch: config.fetch } : {}),
    ...(config.apiUrl ? { apiUrl: config.apiUrl } : {}),
  });
  const headers = { authorization: `Bearer ${config.apiKey}`, accept: 'application/json' };
  const signal = () => AbortSignal.timeout(config.timeoutMs ?? 15_000);

  return {
    async sendEmail(message) {
      const threading = {
        ...(message.inReplyTo ? { 'In-Reply-To': message.inReplyTo } : {}),
        ...(message.references?.length ? { References: message.references.join(' ') } : {}),
      };
      let response: Response;
      try {
        response = await doFetch(`${base}/emails`, {
          method: 'POST',
          headers: {
            ...headers,
            'content-type': 'application/json',
            ...(message.idempotencyKey ? { 'Idempotency-Key': message.idempotencyKey } : {}),
          },
          body: JSON.stringify({
            from: message.from,
            to: [message.to],
            subject: message.subject,
            text: message.text,
            ...(message.turnId ? { tags: [{ name: 'handy_turn_id', value: message.turnId }] } : {}),
            ...(Object.keys(threading).length ? { headers: threading } : {}),
          }),
          signal: signal(),
        });
      } catch (error) {
        throw new ProviderSendError(
          `Resend could not be reached: ${error instanceof Error ? error.message : String(error)}`,
          null,
        );
      }
      const answer = (await response.json().catch(() => ({}))) as { id?: string; message?: string };
      if (!response.ok || !answer.id)
        throw new ProviderSendError(
          answer.message ?? `Resend answered HTTP ${response.status}`,
          null,
          response.status,
        );
      return { id: answer.id };
    },

    async fetchReceived(emailId) {
      const response = await doFetch(`${base}/emails/receiving/${encodeURIComponent(emailId)}`, {
        headers,
        signal: signal(),
      });
      if (!response.ok) throw new Error(`Resend could not read a received email: HTTP ${response.status}`);
      const email = (await response.json()) as ResendReceived;
      const received: ReceivedEmail = {
        id: email.id,
        from: email.from,
        to: email.to ?? [],
        cc: email.cc ?? [],
        receivedFor: email.received_for ?? [],
        subject: email.subject,
        text: email.text,
        html: email.html,
        headers: email.headers ?? {},
        messageId: email.message_id || null,
        receivedAt: email.created_at ?? null,
        attachments: (email.attachments ?? []).map((a) => ({
          id: a.id,
          filename: a.filename,
          contentType: a.content_type,
          size: a.size,
          inline: a.content_disposition === 'inline',
        })),
      };
      return received;
    },

    async listReceived(after) {
      const query = new URLSearchParams({ limit: '100', ...(after ? { after } : {}) });
      const response = await doFetch(`${base}/emails/receiving?${query}`, { headers, signal: signal() });
      if (!response.ok) throw new Error(`Resend could not list received emails: HTTP ${response.status}`);
      const page = (await response.json()) as { data?: Array<{ id: string }>; has_more?: boolean };
      return { ids: (page.data ?? []).map((row) => row.id), hasMore: page.has_more === true };
    },

    readAttachment: (emailId, attachmentId) =>
      attachmentReader.read(`resend/emails/${emailId}/attachments/${attachmentId}`),
  };
}
