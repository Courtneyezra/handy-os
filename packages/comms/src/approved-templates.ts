import {
  APPROVED_TEMPLATES,
  APPROVED_TEMPLATE_SETTING,
  CONTENT_SID,
  PROPOSED_TEMPLATES,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { eq } from 'drizzle-orm';
import type { TemplateRef } from './providers/types';

/**
 * Resolve templates inside the gate's business transaction, before checking the window.
 * Callers name registry purposes, not ContentSids; configured invoice SIDs are the exception.
 * `comms.approved_templates` maps purposes to SID strings or `{ id }` overrides for the same
 * approved copy and slot mapping. Missing name/job/time slots use grammatical neutral values;
 * a link or a handyman's name must be supplied. Marketing classification comes from the registry, not the sender.
 */
export async function resolveApprovedTemplate(scope: BusinessScope, ref: TemplateRef) {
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
  for (const [slot, kind] of Object.entries(approved.variables)) {
    const supplied = ref.variables?.[slot];
    const value = typeof supplied === 'string' ? supplied.trim() : '';
    variables[slot] =
      value && !['undefined', 'null', 'unknown'].includes(value.toLowerCase())
        ? value
        : kind === 'name'
          ? 'there'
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
