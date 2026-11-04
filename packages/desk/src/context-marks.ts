import { setStaffPicture } from './customer-picture';
/**
 * Ben's mark on a case's customer context reading (./customer-context.ts): right, or wrong with what
 * it should have read. The marks are the reading's precision measure, and tailored presentation is
 * switched on only once they show it is precise (the segmentation design, §7.1).
 */
import type {
  Actor,
  ContextNeed,
  ContextProperty,
  ContextVerdict,
  CustomerContextView,
} from '@handy-os/contracts';
import { appendEvent, type BusinessScope } from '@handy-os/db';
import { CUSTOMER_CONTEXT_RULES } from '@handy-os/domain';
import { randomUUID } from 'node:crypto';
import {
  customerContextView,
  readCaseContext,
  type ContextMark,
  type CustomerContextBlock,
} from './customer-context';
import { caseFileOfJob, saveCaseFile } from './database-store';

export type MarkContextOutcome =
  { ok: true; view: CustomerContextView } | { ok: false; reason: 'no_reading' | 'reading_moved_on' };

/**
 * Ben marks the job's case's current reading right or wrong. A wrong mark with the values it should
 * have read puts them on the case as `staff_set` signals, which override the evidence, and the case
 * is read again. Null when the job has no case.
 */
export async function markCustomerContext(
  scope: BusinessScope,
  input: {
    jobId: string;
    reading: number;
    verdict: ContextVerdict;
    property?: ContextProperty;
    need?: ContextNeed;
    by: Actor;
    at: Date;
  },
): Promise<MarkContextOutcome | null> {
  const held = await caseFileOfJob(scope, input.jobId);
  if (!held) return null;
  const { file } = held;
  const reading = file.context?.reading;
  if (!reading) return { ok: false, reason: 'no_reading' };
  if (reading.n !== input.reading) return { ok: false, reason: 'reading_moved_on' };
  const block: CustomerContextBlock = file.context!;
  const at = input.at.toISOString();
  const mark: ContextMark = {
    id: `ctxmark_${randomUUID()}`,
    reading: reading.n,
    verdict: input.verdict,
    ...(input.verdict === 'wrong' && input.property ? { property: input.property } : {}),
    ...(input.verdict === 'wrong' && input.need ? { need: input.need } : {}),
    by: input.by,
    at,
  };
  block.marks.push(mark);
  for (const value of [mark.property, mark.need]) {
    if (!value) continue;
    const axis = (CUSTOMER_CONTEXT_RULES.property as readonly string[]).includes(value) ? 'property' : 'need';
    // A later correction on the same axis replaces an earlier one.
    block.signals = block.signals.filter(
      (s) =>
        s.kind !== 'staff_set' ||
        typeof s.value !== 'string' ||
        !(CUSTOMER_CONTEXT_RULES[axis] as readonly string[]).includes(s.value),
    );
    block.signals.push({
      id: `ctx_staff_${axis}_${mark.id}`,
      kind: 'staff_set',
      value,
      quote: null,
      source: { kind: 'staff', markId: mark.id },
      confidence: 1,
      by: input.by,
      at,
    });
  }
  if (mark.property)
    setStaffPicture(
      file,
      { dimension: 'property', value: mark.property, basis: 'staff_set' },
      { now: () => input.at },
    );
  if (mark.property || mark.need) readCaseContext(file, { now: () => input.at });
  const saved = await saveCaseFile(scope, held, { by: input.by, now: input.at });
  await appendEvent(scope, {
    type: 'case.context_marked',
    actor: input.by,
    subjectId: file.id,
    payload: {
      reading: mark.reading,
      verdict: mark.verdict,
      ...(mark.property ? { property: mark.property } : {}),
      ...(mark.need ? { need: mark.need } : {}),
    },
    idempotencyKey: `case.context_marked:${file.id}:${saved.revision}`,
    occurredAt: input.at,
    partyId: held.partyId,
    jobId: input.jobId,
  });
  return { ok: true, view: customerContextView(file) };
}
