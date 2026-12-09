/**
 * The email log: mail the provider received for a staff address (`maintenance@`), kept for the desk
 * to read. Read only: nothing is forwarded, answered or turned into a customer's turn, and mail that
 * is also for a desk address still goes to the desk by `receiveEmail`.
 *
 * Mail is kept once by the provider's id for it, from the inbound webhook or from the first-run
 * import of what the provider already stores. Its attachments are copied into the object store as
 * `email_attachment` documents before the row is written, so a failed copy leaves nothing recorded
 * and the provider's retry reads the email again. Proved by email-log.test.ts.
 */
import { createHash, randomUUID } from 'node:crypto';
import { systemActor } from '@handy-os/contracts';
import {
  appendEvent,
  schema,
  withBusiness,
  writeSetting,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { parseEmail } from '@handy-os/identity';
import type { ObjectStore } from '@handy-os/money';
import { and, eq } from 'drizzle-orm';
import { emailText } from './inbound';
import { parseMailbox } from './prefilter';
import type { EmailProvider, ReceivedEmail } from './providers/types';
import { CommsSettingError } from './settings';

const { documents, emailLog, partyIdentifiers, parties, settings } = schema;

export const EMAIL_LOG_ADDRESSES_SETTING = 'comms.email_log_addresses';
export const EMAIL_LOG_IMPORTED_SETTING = 'comms.email_log_imported_at';
export const DEFAULT_EMAIL_LOG_ADDRESSES: readonly string[] = ['maintenance@handyservices.app'];
export const EMAIL_LOG_ACTOR = systemActor('email-log');

/** A file over this is named on the email but not copied. */
export const MAX_EMAIL_LOG_ATTACHMENT_BYTES = 10 * 1024 * 1024;
/** More files than this on one email are named but not copied. */
export const MAX_EMAIL_LOG_ATTACHMENTS = 10;
/** The first-run import reads at most this many stored emails, newest first. */
export const MAX_EMAIL_LOG_IMPORT = 500;

/** The staff addresses whose mail is kept: the setting, or `maintenance@` until one is set. */
export async function loadEmailLogAddresses(scope: BusinessScope): Promise<string[]> {
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, EMAIL_LOG_ADDRESSES_SETTING)));
  const value = row?.value;
  const listed = Array.isArray(value)
    ? value.flatMap((item) => (typeof item === 'string' ? [parseEmail(item)] : [])).filter((a) => a !== null)
    : [];
  return listed.length ? [...new Set(listed)] : [...DEFAULT_EMAIL_LOG_ADDRESSES];
}

/** Set the staff addresses whose mail is kept, whole: each a plain address, at least one. */
export async function setEmailLogAddresses(
  scope: BusinessScope,
  addresses: readonly string[],
  by: Parameters<typeof writeSetting>[1]['by'],
): Promise<{ changed: boolean }> {
  const checked = addresses.map((a) => (typeof a === 'string' ? parseEmail(a) : null));
  if (!checked.length || checked.some((a) => a === null))
    throw new CommsSettingError(EMAIL_LOG_ADDRESSES_SETTING, 'a list of plain email addresses is needed');
  const { changed } = await writeSetting(scope, {
    key: EMAIL_LOG_ADDRESSES_SETTING,
    value: [...new Set(checked)],
    by,
  });
  return { changed };
}

const addressesIn = (raw: readonly string[] | undefined): string[] =>
  (raw ?? []).flatMap((entry) => {
    const address = parseMailbox(entry).address;
    return address ? [address] : [];
  });

/** Every address the mail was sent or delivered to: To, Cc and the provider's `received_for`. */
export const recipientsOf = (email: ReceivedEmail): string[] => [
  ...new Set([...addressesIn(email.to), ...addressesIn(email.cc), ...addressesIn(email.receivedFor)]),
];

/** Whether the mail reached any listed address. */
export const sentToListedAddress = (email: ReceivedEmail, listed: readonly string[]): boolean =>
  recipientsOf(email).some((address) => listed.includes(address));

/**
 * Failed both SPF and DKIM: the receiving server's `Authentication-Results` names a result and
 * neither passed. Mail that carries no such result is not marked, since nothing says it failed.
 */
export function failedSenderChecks(email: ReceivedEmail): boolean {
  const entry = Object.entries(email.headers).find(([key]) => key.toLowerCase() === 'authentication-results');
  if (!entry) return false;
  const results = entry[1];
  const passed = (method: string) => new RegExp(`\\b${method}\\s*=\\s*pass\\b`, 'i').test(results);
  return !passed('spf') && !passed('dkim');
}

export type EmailLogOutcome = 'kept' | 'duplicate' | 'not_listed';

export interface EmailLogDeps {
  email: Pick<EmailProvider, 'readAttachment'>;
  store: ObjectStore;
  now?: () => Date;
}

/**
 * Keep a received email in the log when it was sent to a listed address, once by the provider's id.
 * Throws when an attachment cannot be read or stored: nothing is recorded, so a retry starts over.
 */
export async function keepStaffEmail(
  db: Database,
  context: BusinessContext,
  email: ReceivedEmail,
  source: 'webhook' | 'import',
  deps: EmailLogDeps,
): Promise<EmailLogOutcome> {
  const state = await withBusiness(db, context, async (scope) => {
    if (!sentToListedAddress(email, await loadEmailLogAddresses(scope))) return 'not_listed' as const;
    const [seen] = await scope.tx
      .select({ id: emailLog.id })
      .from(emailLog)
      .where(and(eq(emailLog.businessId, scope.businessId), eq(emailLog.providerEmailId, email.id)));
    return seen ? ('duplicate' as const) : ('new' as const);
  });
  if (state !== 'new') return state;

  const copied: Array<{
    documentId: string | null;
    filename: string | null;
    contentType: string;
    size: number;
    storageKey?: string;
    hash?: string;
  }> = [];
  for (const [index, attachment] of email.attachments.entries()) {
    const named = {
      filename: attachment.filename,
      contentType: attachment.contentType,
      size: attachment.size,
    };
    if (
      index >= MAX_EMAIL_LOG_ATTACHMENTS ||
      attachment.size > MAX_EMAIL_LOG_ATTACHMENT_BYTES ||
      !deps.email.readAttachment ||
      deps.store.durability !== 'stored'
    ) {
      copied.push({ documentId: null, ...named });
      continue;
    }
    const file = await deps.email.readAttachment(email.id, attachment.id);
    if (file.bytes.length > MAX_EMAIL_LOG_ATTACHMENT_BYTES) {
      copied.push({ documentId: null, ...named });
      continue;
    }
    const documentId = randomUUID();
    const storageKey = `${context.businessId}/email-log/${email.id}/${attachment.id}`;
    await deps.store.put(storageKey, file.bytes, file.contentType || attachment.contentType);
    copied.push({
      documentId,
      ...named,
      contentType: file.contentType || attachment.contentType,
      size: file.bytes.length,
      storageKey,
      hash: createHash('sha256').update(file.bytes).digest('hex'),
    });
  }

  const sender = parseMailbox(email.from);
  const receivedAt =
    email.receivedAt && !Number.isNaN(Date.parse(email.receivedAt))
      ? new Date(email.receivedAt)
      : (deps.now ?? (() => new Date()))();
  const unverified = failedSenderChecks(email);
  return withBusiness(db, context, async (scope) => {
    const [seen] = await scope.tx
      .select({ id: emailLog.id })
      .from(emailLog)
      .where(and(eq(emailLog.businessId, scope.businessId), eq(emailLog.providerEmailId, email.id)));
    if (seen) return 'duplicate';
    const [holder] = sender.address
      ? await scope.tx
          .select({ partyId: partyIdentifiers.partyId })
          .from(partyIdentifiers)
          .innerJoin(
            parties,
            and(
              eq(parties.businessId, partyIdentifiers.businessId),
              eq(parties.id, partyIdentifiers.partyId),
            ),
          )
          .where(
            and(
              eq(partyIdentifiers.businessId, scope.businessId),
              eq(partyIdentifiers.kind, 'email'),
              eq(partyIdentifiers.value, sender.address),
            ),
          )
      : [];
    const partyId = holder?.partyId ?? null;
    for (const file of copied) {
      if (!file.documentId || !file.storageKey) continue;
      await scope.tx.insert(documents).values({
        id: file.documentId,
        businessId: scope.businessId,
        kind: 'email_attachment',
        storageKey: file.storageKey,
        durability: deps.store.durability,
        contentHash: file.hash ?? null,
        retentionClass: 'conversation',
        partyId,
      });
      await appendEvent(scope, {
        type: 'document.recorded',
        actor: EMAIL_LOG_ACTOR,
        subjectId: file.documentId,
        payload: { kind: 'email_attachment' },
        idempotencyKey: `document.recorded:${file.documentId}`,
      });
    }
    const id = randomUUID();
    await scope.tx.insert(emailLog).values({
      id,
      businessId: scope.businessId,
      providerEmailId: email.id,
      fromAddress: sender.address ?? email.from,
      fromName: sender.name,
      toAddresses: addressesIn(email.to),
      ccAddresses: addressesIn(email.cc),
      subject: email.subject,
      bodyText: emailText(email) || null,
      messageId: email.messageId,
      receivedAt,
      unverified,
      source,
      partyId,
      attachments: copied.map(({ documentId, filename, contentType, size }) => ({
        documentId,
        filename,
        contentType,
        size,
      })),
    });
    await appendEvent(scope, {
      type: 'email_log.kept',
      actor: EMAIL_LOG_ACTOR,
      subjectId: id,
      payload: { source, unverified },
      idempotencyKey: `email_log.kept:${email.id}`,
      ...(partyId ? { partyId } : {}),
    });
    return 'kept';
  });
}

/**
 * On the first production run, keep the listed addresses' mail the provider already stores, newest
 * first, up to `MAX_EMAIL_LOG_IMPORT`. It writes its marker (`EMAIL_LOG_IMPORTED_SETTING`) only when
 * every email was read, so a run that was cut short starts over; what was kept is not kept twice.
 * Returns how many it kept, or null when it had already run or the provider cannot list.
 */
export async function importStoredEmails(
  db: Database,
  context: BusinessContext,
  deps: EmailLogDeps & {
    email: Pick<EmailProvider, 'readAttachment' | 'listReceived' | 'fetchReceived'>;
    /** Told of an email that could not be read or kept; the import goes on to the next. */
    onFailure?: (error: unknown) => void;
    /** A pause between the provider's reads, to stay inside its rate limit. */
    pause?: () => Promise<void>;
  },
): Promise<number | null> {
  const list = deps.email.listReceived?.bind(deps.email);
  if (!list) return null;
  const done = await withBusiness(db, context, async (scope) => {
    const [row] = await scope.tx
      .select({ id: settings.id })
      .from(settings)
      .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, EMAIL_LOG_IMPORTED_SETTING)));
    return !!row;
  });
  if (done) return null;
  const ids: string[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await list(after);
    ids.push(...page.ids);
    if (!page.hasMore || !page.ids.length || ids.length >= MAX_EMAIL_LOG_IMPORT) break;
    after = page.ids.at(-1);
  }
  let kept = 0;
  let failed = false;
  for (const id of ids.slice(0, MAX_EMAIL_LOG_IMPORT)) {
    try {
      await deps.pause?.();
      const received = await deps.email.fetchReceived(id);
      if ((await keepStaffEmail(db, context, received, 'import', deps)) === 'kept') kept += 1;
    } catch (error) {
      failed = true;
      deps.onFailure?.(error);
    }
  }
  if (!failed)
    await withBusiness(db, context, (scope) =>
      writeSetting(scope, {
        key: EMAIL_LOG_IMPORTED_SETTING,
        value: (deps.now ?? (() => new Date()))().toISOString(),
        by: EMAIL_LOG_ACTOR,
      }),
    );
  return kept;
}
