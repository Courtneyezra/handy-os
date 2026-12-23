import { EVENT_REGISTRY, isUuid, partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import type { BusinessContext, BusinessScope, Database } from '@handy-os/db';
import { can, liveTenanciesOf, loadPrincipal } from '@handy-os/identity';
import { and, eq, gt, gte, lte, ne } from 'drizzle-orm';
import {
  lockUrgentReport,
  readUrgentDuties,
  URGENT_QUALIFIED,
  VERIFICATION_CHECKED,
  VERIFICATION_INTERVAL_MS,
  VERIFICATION_TAKEN_OVER,
} from './r15-incumbent-custody';

const { conversations, events, partyIdentifiers, turns } = schema;
const verifierActor = systemActor('r15_offline_verifier');

type Access = {
  db: Database;
  business: BusinessContext;
  readerId: string;
  reportId: string;
  at: Date;
};

async function capable(scope: BusinessScope, partyId: string) {
  if (!isUuid(partyId)) return false;
  const principal = await loadPrincipal(scope, partyId);
  return !!principal && can(principal, 'desk.view_all') && can(principal, 'approvals.decide');
}

async function lockedDuty(scope: BusinessScope, access: Access, qualificationId: string) {
  if (!isUuid(access.reportId)) return 'not_found' as const;
  await lockUrgentReport(scope, access.reportId);
  const [duty] = await readUrgentDuties(scope, access.at, access.reportId);
  if (!duty) return 'not_found' as const;
  if (duty.evidenceId !== qualificationId || duty.disposition) return 'stale' as const;
  return duty;
}

/**
 * Offline candidate only. At or after the next check's due time an unresolved duty records that
 * check and escalates to the capable backup the caller names. The escalation moves nothing.
 */
export async function checkVerification(
  access: Access,
  input: { qualificationId: string; backupPartyId: string },
) {
  return withBusiness(access.db, access.business, async (scope) => {
    const reader = await loadPrincipal(scope, access.readerId);
    if (!reader || !can(reader, 'desk.view_all')) return 'forbidden';
    const duty = await lockedDuty(scope, access, input.qualificationId);
    if (typeof duty === 'string') return duty;
    const { nextCheck, nextCheckAt, startedAt } = duty.verification ?? {};
    if (!nextCheck || !nextCheckAt || !startedAt) return 'not_verifying';
    if (access.at.getTime() < Date.parse(nextCheckAt)) return 'not_due';
    if (!(await capable(scope, input.backupPartyId))) return 'incapable_backup';
    if (input.backupPartyId === duty.currentHolder) return 'backup_holds_duty';
    await appendEvent(scope, {
      type: VERIFICATION_CHECKED,
      subjectId: duty.reportId,
      actor: verifierActor,
      idempotencyKey: `${VERIFICATION_CHECKED}:${duty.reportId}:${nextCheck}`,
      occurredAt: access.at,
      payload: {
        qualificationId: duty.evidenceId,
        check: nextCheck,
        dueAt: nextCheckAt,
        backupPartyId: input.backupPartyId,
      },
    });
    return {
      check: nextCheck,
      nextCheckAt: new Date(Date.parse(startedAt) + (nextCheck + 1) * VERIFICATION_INTERVAL_MS).toISOString(),
    };
  });
}

/** Only a backup an outstanding escalation names, still authorised, becomes the holder, and only by this. */
export async function takeOverVerification(access: Access, input: { qualificationId: string }) {
  return withBusiness(access.db, access.business, async (scope) => {
    if (!(await capable(scope, access.readerId))) return 'forbidden';
    const duty = await lockedDuty(scope, access, input.qualificationId);
    if (typeof duty === 'string') return duty;
    if (duty.currentHolder === access.readerId) return 'already_held';
    const escalation = duty.verification?.checks
      .filter((check) => check.escalatedTo === access.readerId && !check.takenOverAt)
      .at(-1);
    if (!escalation) return 'not_escalated';
    await appendEvent(scope, {
      type: VERIFICATION_TAKEN_OVER,
      subjectId: duty.reportId,
      actor: partyActor(access.readerId),
      idempotencyKey: `${VERIFICATION_TAKEN_OVER}:${duty.reportId}:${escalation.check}`,
      occurredAt: access.at,
      payload: { qualificationId: duty.evidenceId, check: escalation.check, holderId: access.readerId },
    });
    return 'taken_over';
  });
}

async function inboundTurn(scope: BusinessScope, turnId: string, at: Date) {
  if (!isUuid(turnId)) return null;
  const [turn] = await scope.tx
    .select({
      id: turns.id,
      conversationId: turns.conversationId,
      occurredAt: turns.occurredAt,
      senderId: conversations.partyId,
      identifierPartyId: partyIdentifiers.partyId,
      provenAt: partyIdentifiers.provenAt,
      erasedAt: partyIdentifiers.erasedAt,
    })
    .from(turns)
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .leftJoin(
      partyIdentifiers,
      and(
        eq(partyIdentifiers.businessId, turns.businessId),
        eq(partyIdentifiers.id, turns.partyIdentifierId),
      ),
    )
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.id, turnId),
        eq(turns.direction, 'inbound'),
        lte(turns.occurredAt, at),
      ),
    );
  return turn && !turn.erasedAt ? turn : null;
}

/**
 * The chosen evidence and review rules at the incumbent's boundary, in the order they are checked.
 * It records nothing. The incumbent binds an incident only to its report's conversation, whose
 * inbound turns are all the reporter's, so it holds no independent corroboration bound to the
 * incident, and no answer here is a qualified disposition.
 */
export async function reviewNoVisitEvidence(
  access: Access,
  input: { qualificationId: string; accountTurnId?: string; corroborationTurnId?: string },
) {
  return withBusiness(access.db, access.business, async (scope) => {
    if (!(await capable(scope, access.readerId))) return 'forbidden';
    const duty = await lockedDuty(scope, access, input.qualificationId);
    if (typeof duty === 'string') return duty;
    const startedAt = duty.verification?.startedAt;
    if (!startedAt) return 'not_verifying';
    if (!input.accountTurnId) return 'missing_account';
    const account = await inboundTurn(scope, input.accountTurnId, access.at);
    if (account?.senderId === access.readerId) return 'self_review';
    const report = await inboundTurn(scope, duty.reportId, access.at);
    const attestor = account && (await loadPrincipal(scope, account.senderId));
    const home = account && (await liveTenanciesOf(scope, account.senderId));
    if (
      !account ||
      !report ||
      account.conversationId !== report.conversationId ||
      account.identifierPartyId !== account.senderId ||
      !account.provenAt ||
      account.provenAt > account.occurredAt ||
      !attestor ||
      !can(attestor, 'issues.report') ||
      !home?.some((tenancy) => tenancy.propertyId === duty.propertyId)
    )
      return 'unbound_account';
    if (account.occurredAt < new Date(startedAt)) return 'not_current';
    const laterReports = await scope.tx
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.type, URGENT_QUALIFIED),
          ne(events.subjectId, duty.reportId),
          gte(events.occurredAt, new Date(startedAt)),
          lte(events.occurredAt, access.at),
        ),
      );
    if (
      laterReports.some(
        ({ payload }) =>
          EVENT_REGISTRY[URGENT_QUALIFIED].payload.parse(payload).propertyId === duty.propertyId,
      )
    )
      return 'contradicted';
    const [newer] = await scope.tx
      .select({ id: turns.id })
      .from(turns)
      .where(
        and(
          eq(turns.businessId, scope.businessId),
          eq(turns.conversationId, report.conversationId),
          eq(turns.direction, 'inbound'),
          gt(turns.occurredAt, account.occurredAt),
          lte(turns.occurredAt, access.at),
        ),
      )
      .limit(1);
    if (newer) return 'newer_account';
    if (!input.corroborationTurnId) return 'missing_corroboration';
    const corroboration = await inboundTurn(scope, input.corroborationTurnId, access.at);
    if (corroboration?.conversationId === report.conversationId) return 'not_independent';
    return 'unbound_corroboration';
  });
}
