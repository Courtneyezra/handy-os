import { knownName, MAINTENANCE_REMINDER_TEMPLATE } from '@handy-os/contracts';
import {
  APPROVED_TEMPLATES,
  APPROVED_TEMPLATE_SETTING,
  CONTENT_SID,
  PROPOSED_TEMPLATES,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq } from 'drizzle-orm';
import type { TemplateRef } from './providers/types';

/**
 * Resolve templates inside the gate's business transaction, before checking the window.
 * Callers name registry purposes, not ContentSids; configured invoice SIDs are the exception.
 * `comms.approved_templates` maps purposes to SID strings or `{ id }` overrides for the same
 * approved copy and slot mapping. Missing name/job/time slots use grammatical neutral values;
 * a link or a handyman's name must be supplied. Marketing classification comes from the registry, not the sender.
 */
/** Whether the seasonal reminder template is approved and configured, read as a send reads it. */
export async function reminderTemplateConfigured(scope: BusinessScope): Promise<boolean> {
  return !!(await resolveApprovedTemplate(scope, {
    id: MAINTENANCE_REMINDER_TEMPLATE,
    variables: { '1': 'x', '2': 'x' },
  }));
}

export async function resolveApprovedTemplate(scope: BusinessScope, ref: TemplateRef, toPartyId?: string) {
  const rows = await scope.tx
    .select({ key: schema.settings.key, value: schema.settings.value })
    .from(schema.settings)
    .where(eq(schema.settings.businessId, scope.businessId));
  const configured = rows.find((row) => row.key === APPROVED_TEMPLATE_SETTING)?.value;
  const overrides =
    configured && typeof configured === 'object' && !Array.isArray(configured)
      ? (configured as Record<string, unknown>)
      : {};
  // Proposed copy (the handyman notice, the call-first lines) sends only once approved and configured.
  const pendingNotice = Object.hasOwn(PROPOSED_TEMPLATES, ref.id);
  const noticeConfig = overrides[ref.id];
  if (
    pendingNotice &&
    (!noticeConfig ||
      typeof noticeConfig !== 'object' ||
      !('approved' in noticeConfig) ||
      noticeConfig.approved !== true ||
      !('id' in noticeConfig))
  )
    return null;
  const purpose = APPROVED_TEMPLATES[ref.id] || pendingNotice ? ref.id : undefined;
  if (!purpose) {
    // Invoice templates have their own existing business configuration and fixed field mapping.
    const invoice = rows.find(
      (row) =>
        ['invoice.whatsapp_template', 'invoice.reminder_whatsapp_template'].includes(row.key) &&
        row.value &&
        typeof row.value === 'object' &&
        'id' in row.value &&
        row.value.id === ref.id,
    );
    if (invoice && CONTENT_SID.test(ref.id))
      return { template: ref, body: null, category: 'utility' as const };
    return null;
  }
  const approved = pendingNotice ? { ...PROPOSED_TEMPLATES[ref.id]!, id: '' } : APPROVED_TEMPLATES[purpose]!;
  const override = overrides[purpose];
  const id =
    typeof override === 'string'
      ? override
      : override && typeof override === 'object' && 'id' in override
        ? override.id
        : approved.id;
  if (pendingNotice && (typeof id !== 'string' || !CONTENT_SID.test(id))) return null;
  if (typeof id !== 'string' || !CONTENT_SID.test(id))
    throw new TypeError(`Invalid approved ContentSid for ${purpose}`);
  const variables: Record<string, string> = {};
  const said = toPartyId ? await customerWordsOf(scope, toPartyId) : new Set<string>();
  for (const [slot, kind] of Object.entries(approved.variables)) {
    const supplied = ref.variables?.[slot];
    const trimmed = typeof supplied === 'string' ? supplied.trim() : '';
    // WhatsApp refuses a value with a line break, a tab or a long run of spaces (Twilio error 21656).
    // The customer's-words check comes first: a line break is one of its signs.
    const value =
      kind === 'job' &&
      !quotesCustomer(approved.body, slot) &&
      carriesCustomerWords(trimmed, said, isTopic(approved.body, slot))
        ? ''
        : trimmed.replace(/\s+/g, ' ');
    variables[slot] =
      kind === 'name'
        ? (knownName(value) ?? 'there')
        : value && !['undefined', 'null', 'unknown'].includes(value.toLowerCase())
          ? value
          : kind === 'job'
            ? 'your job'
            : kind === 'time'
              ? 'shortly'
              : '';
    if (!variables[slot]) throw new TypeError(`Approved template ${purpose} needs ${kind}`);
  }
  return {
    template: { id, variables },
    body: approved.body.replace(/\{\{(\d+)\}\}/g, (_, slot: string) => variables[slot]!),
    category: approved.category,
  };
}

/** How many of the customer's latest messages a job slot is checked against. */
const RECENT_CUSTOMER_MESSAGES = 50;
/** The most words a job's title runs to: "your light shade", not a paragraph. */
const MAX_TOPIC_WORDS = 10;

const normalised = (text: string) =>
  text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[\s"'\u2018\u2019\u201c\u201d.,!?]+|[\s"'\u2018\u2019\u201c\u201d.,!?]+$/g, '');

/**
 * A slot whose approved copy quotes the customer, in quotation marks ("We got your message:
 * \"{{2}}\""): the customer's words are what it is for, and the copy says they are theirs.
 */
const quotesCustomer = (body: string, slot: string) => body.includes(`"{{${slot}}}"`);

/**
 * A slot the copy reads as the job's topic ("you asked us about {{2}}", "your quote for {{2}}"),
 * which takes a title. A slot that stands alone (the handyman notice's "{{1}}" line) may be a
 * sentence of the business's own.
 */
const isTopic = (body: string, slot: string) =>
  new RegExp(`\\b(?:about|for|up|of) \\{\\{${slot}\\}\\}`).test(body);

/** The customer's recent messages, as a job slot is compared with them. */
async function customerWordsOf(scope: BusinessScope, partyId: string): Promise<Set<string>> {
  const rows = await scope.tx
    .select({ body: schema.turns.body })
    .from(schema.turns)
    .innerJoin(
      schema.conversations,
      and(
        eq(schema.conversations.businessId, schema.turns.businessId),
        eq(schema.conversations.id, schema.turns.conversationId),
      ),
    )
    .where(
      and(
        eq(schema.turns.businessId, scope.businessId),
        eq(schema.conversations.partyId, partyId),
        eq(schema.turns.direction, 'inbound'),
      ),
    )
    .orderBy(desc(schema.turns.createdAt))
    .limit(RECENT_CUSTOMER_MESSAGES);
  return new Set(rows.map((row) => normalised(row.body)).filter(Boolean));
}

/**
 * A job slot names the job ("your light shade"); it never carries the customer's own message. The
 * reopening template went out with a customer's words in it ("you asked us about It's wired in. It
 * will need connecting"), which is not a truthful filling of the slot (rulings 49 and 58: the
 * approved wording unchanged, and a template whose variables cannot be filled truthfully is not
 * used so). A topic slot's value shaped like a message (a sentence break, a line break, more words
 * than a title), or any job slot's value that is one of the customer's messages word for word,
 * reads as the neutral "your job".
 */
export function carriesCustomerWords(value: string, said: ReadonlySet<string>, topic = true): boolean {
  if (!value) return false;
  if (topic && (/[\n\r]/.test(value) || /[.!?]\s+\S/.test(value) || /[?]/.test(value))) return true;
  if (topic && value.split(/\s+/).length > MAX_TOPIC_WORDS) return true;
  const plain = normalised(value);
  return plain.split(' ').length > 2 && said.has(plain);
}
