/**
 * Ben's three steps on an Operate card, each a command on a commitment: take it, hand it on, or record
 * his decision. The route checks `approvals.decide` through `can`; a card the founder holds needs
 * `business.manage` as everywhere else. A take is written by the commitment record through `appendEvent`;
 * a hand-on and a decision go through the desk's own reassign and resolve, so every rule of today's desk
 * holds, and the record then follows the card in the same request.
 */
import {
  isOperateCard,
  partyActor,
  type ExceptionActionResult,
  type OperateAccepted,
} from '@handy-os/contracts';
import { schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import { can, type Principal } from '@handy-os/identity';
import { acknowledgeCommitment, syncCommitments } from '@handy-os/orchestration';
import { and, eq } from 'drizzle-orm';
import { callStillRequested } from '../views/operate';
import { DeskActionError } from './exceptions';

const { commitments, exceptions } = schema;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the commands hand to today's desk's own functions, so Operate has no second way to change a card. */
export interface OperateDeps {
  resolve: (exceptionKey: string, note: string) => Promise<ExceptionActionResult>;
  reassignToFounder: (exceptionKey: string) => Promise<ExceptionActionResult>;
}

async function openCard(scope: BusinessScope, principal: Principal, commitmentId: string) {
  if (!UUID.test(commitmentId)) throw new DeskActionError(404, 'not_found');
  const [row] = await scope.tx
    .select()
    .from(commitments)
    .where(and(eq(commitments.businessId, scope.businessId), eq(commitments.id, commitmentId)));
  if (!row) throw new DeskActionError(404, 'not_found');
  const [card] = await scope.tx
    .select()
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.id, row.sourceKey.slice('card:'.length)),
      ),
    );
  if (!card || card.resolvedAt || row.state === 'closed') throw new DeskActionError(409, 'stale');
  if (!isOperateCard(card)) throw new DeskActionError(400, 'bad_request');
  if (!(await callStillRequested(scope, card))) throw new DeskActionError(409, 'stale');
  if (card.assignee === 'founder' && !can(principal, 'business.manage'))
    throw new DeskActionError(403, 'forbidden');
  return { row, card };
}

const answer = (commitmentId: string, outcome: OperateAccepted['outcome']): OperateAccepted => ({
  commitmentId,
  outcome,
});

export async function acceptOperate(
  db: Database,
  principal: Principal,
  commitmentId: string,
  now: Date,
): Promise<OperateAccepted> {
  await withBusiness(db, principal, async (scope) => {
    await openCard(scope, principal, commitmentId);
    await acknowledgeCommitment(scope, { commitmentId, by: partyActor(principal.partyId), at: now });
  });
  return answer(commitmentId, 'accepted');
}

export async function handOnOperate(
  db: Database,
  principal: Principal,
  commitmentId: string,
  now: Date,
  deps: OperateDeps,
): Promise<OperateAccepted> {
  const { card } = await withBusiness(db, principal, (scope) => openCard(scope, principal, commitmentId));
  await deps.reassignToFounder(card.publicKey);
  await withBusiness(db, principal, (scope) => syncCommitments(scope, now));
  return answer(commitmentId, 'handed_on');
}

export async function decideOperate(
  db: Database,
  principal: Principal,
  commitmentId: string,
  note: string,
  now: Date,
  deps: OperateDeps,
): Promise<OperateAccepted> {
  const { card } = await withBusiness(db, principal, (scope) => openCard(scope, principal, commitmentId));
  await deps.resolve(card.publicKey, note);
  // The sweep would close the commitment and give the chat back within a minute; doing it here shows Ben the result now.
  await withBusiness(db, principal, (scope) => syncCommitments(scope, now));
  return answer(commitmentId, 'decided');
}
