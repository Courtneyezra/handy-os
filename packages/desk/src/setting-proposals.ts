/**
 * Founder setting changes waiting for their co-sign (the captain's answer D8): the record of what was
 * asked for, by whom and why, and how it ended. One waits per setting; asking again withdraws the one
 * before. Whether a person may co-sign, and making the change live, belong to the caller (the settings
 * page's edits); this file keeps the record and its events.
 */
import { randomUUID } from 'node:crypto';
import type { Actor, FounderSettingSigner, SettingProposalStatus } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, asc, eq } from 'drizzle-orm';

const { settingProposals } = schema;

export type CosignSigner = Exclude<FounderSettingSigner, 'founder'>;

export interface SettingProposal {
  id: string;
  settingId: string;
  signer: CosignSigner;
  edit: unknown;
  base: unknown;
  preview: unknown;
  reason: string | null;
  status: SettingProposalStatus;
  proposedBy: string;
  proposedAt: Date;
  decidedBy: string | null;
  decidedAt: Date | null;
}

const columns = {
  id: settingProposals.id,
  settingId: settingProposals.settingId,
  signer: settingProposals.signer,
  edit: settingProposals.edit,
  base: settingProposals.base,
  preview: settingProposals.preview,
  reason: settingProposals.reason,
  status: settingProposals.status,
  proposedBy: settingProposals.proposedBy,
  proposedAt: settingProposals.proposedAt,
  decidedBy: settingProposals.decidedBy,
  decidedAt: settingProposals.decidedAt,
};

/** Every change waiting for a co-sign, oldest first. */
export async function listPendingProposals(scope: BusinessScope): Promise<SettingProposal[]> {
  return scope.tx
    .select(columns)
    .from(settingProposals)
    .where(and(eq(settingProposals.businessId, scope.businessId), eq(settingProposals.status, 'pending')))
    .orderBy(asc(settingProposals.proposedAt));
}

/** One proposal, locked for a decision; null when the business has none by that id. */
export async function lockProposal(scope: BusinessScope, id: string): Promise<SettingProposal | null> {
  const [row] = await scope.tx
    .select(columns)
    .from(settingProposals)
    .where(and(eq(settingProposals.businessId, scope.businessId), eq(settingProposals.id, id)))
    .for('update');
  return row ?? null;
}

/** End a waiting proposal: co-signed and made live, declined, withdrawn by a newer one, or gone stale. */
export async function closeProposal(
  scope: BusinessScope,
  proposal: Pick<SettingProposal, 'id' | 'settingId'>,
  status: Exclude<SettingProposalStatus, 'pending'>,
  by: Actor,
  at: Date = new Date(),
): Promise<void> {
  await scope.tx
    .update(settingProposals)
    .set({ status, decidedBy: by, decidedAt: at })
    .where(
      and(
        eq(settingProposals.businessId, scope.businessId),
        eq(settingProposals.id, proposal.id),
        eq(settingProposals.status, 'pending'),
      ),
    );
  await appendEvent(scope, {
    type: 'setting.proposal_decided',
    actor: by,
    subjectId: proposal.id,
    payload: { settingId: proposal.settingId, status },
    idempotencyKey: `setting.proposal_decided:${proposal.id}`,
    occurredAt: at,
  });
}

/** Ask for a change to wait for its co-sign, withdrawing any change already waiting on the same setting. */
export async function proposeSettingChange(
  scope: BusinessScope,
  input: {
    settingId: string;
    signer: CosignSigner;
    edit: unknown;
    base: unknown;
    preview: unknown;
    reason: string | null;
    by: Actor;
    at?: Date;
  },
): Promise<string> {
  const at = input.at ?? new Date();
  const [waiting] = await scope.tx
    .select({ id: settingProposals.id, settingId: settingProposals.settingId })
    .from(settingProposals)
    .where(
      and(
        eq(settingProposals.businessId, scope.businessId),
        eq(settingProposals.settingId, input.settingId),
        eq(settingProposals.status, 'pending'),
      ),
    )
    .for('update');
  if (waiting) await closeProposal(scope, waiting, 'withdrawn', input.by, at);
  const id = randomUUID();
  await scope.tx.insert(settingProposals).values({
    id,
    businessId: scope.businessId,
    settingId: input.settingId,
    signer: input.signer,
    edit: input.edit,
    base: input.base,
    preview: input.preview,
    reason: input.reason,
    proposedBy: input.by,
    proposedAt: at,
  });
  await appendEvent(scope, {
    type: 'setting.proposed',
    actor: input.by,
    subjectId: id,
    payload: { settingId: input.settingId, signer: input.signer },
    idempotencyKey: `setting.proposed:${id}`,
    occurredAt: at,
  });
  return id;
}
