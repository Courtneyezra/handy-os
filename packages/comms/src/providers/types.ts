/**
 * The adapters every provider sits behind. The outbound gate and the inbound handlers know these
 * interfaces and nothing of Twilio or Resend; the tests run on the in-memory fakes (./fakes), so no
 * credential and no network is ever needed.
 *
 * The three `send*` methods are the wire. Only the outbound gate calls them, and the lint refuses a
 * call anywhere else (eslint.config.mjs).
 */
import type { LineType } from '@handy-os/contracts';

export type { LineType };

/** A send error. Only an explicit rejection proves that the provider did not accept the request. */
export class ProviderSendError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ProviderSendError';
  }

  get outcome(): 'rejected' | 'unknown' {
    return this.status !== undefined &&
      this.status >= 400 &&
      this.status < 500 &&
      this.status !== 408 &&
      this.status !== 409
      ? 'rejected'
      : 'unknown';
  }
}

/** At gate input: a registry purpose or configured invoice SID. At provider output: a resolved SID. */
export interface TemplateRef {
  id: string;
  variables?: Readonly<Record<string, string>>;
}

export interface WhatsAppMessage {
  /** Opaque local intent identity, carried in the signed delivery callback URL. */
  turnId?: string;
  /** E.164, the business's own number. */
  from: string;
  /** E.164. */
  to: string;
  /** The words; for a template, its rendered text. */
  body: string;
  template?: TemplateRef;
}

export interface SmsMessage {
  turnId?: string;
  from: string;
  to: string;
  body: string;
}

export interface MessagingProvider {
  sendWhatsApp(message: WhatsAppMessage): Promise<{ id: string }>;
  sendSms(message: SmsMessage): Promise<{ id: string }>;
  /**
   * What kind of line an E.164 number is, read from the provider (Twilio Lookup). Not a send: the
   * gate asks it before any SMS (PRD requirement 4, "line type checked first"). Throws when the
   * provider cannot answer.
   */
  lineType(phone: string): Promise<LineType>;
  /**
   * How the wire waits between the bursts of one WhatsApp reply. A real provider leaves it out and
   * the gate waits on a timer; a fake answers at once and keeps what it was asked to wait.
   */
  pace?(ms: number): Promise<void>;
  /**
   * Shows the customer "typing" on WhatsApp against their message, which also marks it read. Twilio
   * keeps it up to 25 seconds or until a reply is delivered; calling again extends it. A provider
   * without the feature leaves it out. Two callers: `showTyping` in the comms package, which checks
   * the gate's conditions first and never throws, and the gate itself between the bubbles of a
   * reply it has already authorized.
   */
  showTyping?(request: { to: string; messageId: string }): Promise<void>;
}

export interface EmailMessage {
  /** Opaque intent identity returned in signed Resend event tags. */
  turnId?: string;
  /** Provider-supported request key; never authority to resend an uncertain send. */
  idempotencyKey?: string;
  /** The business's mailbox, with its display name: `Handy Services <hello@example.invalid>`. */
  from: string;
  to: string;
  subject: string;
  text: string;
  /** The Message-ID this answers and the thread before it, so the reply stays on the thread. */
  inReplyTo?: string | null;
  references?: readonly string[];
}

export interface ReceivedAttachment {
  id: string;
  filename: string | null;
  contentType: string;
  size: number;
  /** Shown in the body rather than attached: usually a signature's logo. */
  inline: boolean;
}

/** One received email, read back from the provider: its webhook carries the id and no body. */
export interface ReceivedEmail {
  id: string;
  from: string;
  to: readonly string[];
  cc?: readonly string[];
  /**
   * The addresses the mail was delivered for, from its `Received` headers: where a blind copy or a
   * forward names the business's mailbox though To and Cc do not.
   */
  receivedFor?: readonly string[];
  subject: string | null;
  text: string | null;
  html: string | null;
  headers: Readonly<Record<string, string>>;
  /** The email's own Message-ID header. */
  messageId: string | null;
  /** When the provider received it (ISO), when it says. */
  receivedAt?: string | null;
  attachments: readonly ReceivedAttachment[];
}

export interface EmailProvider {
  sendEmail(message: EmailMessage): Promise<{ id: string }>;
  /** Throws when the provider cannot be read, so the webhook can answer non-2xx and be retried. */
  fetchReceived(emailId: string): Promise<ReceivedEmail>;
  /**
   * The ids of the emails the provider already stores, newest first, a page at a time from `after`.
   * Absent on a provider that cannot list them.
   */
  listReceived?(after?: string): Promise<{ ids: string[]; hasMore: boolean }>;
  /** One received email's attachment, read back from the provider. Absent on a provider that cannot. */
  readAttachment?(emailId: string, attachmentId: string): Promise<{ bytes: Uint8Array; contentType: string }>;
}

export interface Providers {
  messaging: MessagingProvider;
  email: EmailProvider;
}
