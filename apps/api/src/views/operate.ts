/**
 * Operate's read: the open commitments a person is accountable for, drawn from the commitment record as
 * the screen-view contract. Operate decides the card kinds in `OPERATE_KINDS`; the rest of what needs a
 * person is counted and stays on today's desk. A card outside the rulebook's short list of reasons for
 * Ben (`BEN_SHORT_LIST`) is counted as routine work that reached him, never hidden.
 *
 * The view holds ids, fixed words and the screen-view obligation: no customer's words, no suggested
 * reply and no price. A chat held for a complaint says so, and its suggested reply stays out.
 */
import {
  benReasonOf,
  checkScreenView,
  COMMITMENT_NEXT_ACTIONS,
  isOperateCard,
  OPERATE_ACTIONS,
  type OperateItem,
  type OperateView,
  type ScreenSubject,
} from '@handy-os/contracts';
import type { BusinessScope } from '@handy-os/db';
import { routineWorkReachedBen } from '@handy-os/evals';
import { callRequestOf } from '@handy-os/orchestration';
import type { Principal } from '@handy-os/identity';
import {
  benEntries,
  chatOf,
  openComplaintChats,
  readCommitments,
  toScreenObligation,
} from '@handy-os/orchestration';
import { ACCOUNTABLE_WORD, dueLabelOf, jobTitles, roleOf, SUBJECT_WORD, subjectOf } from './oversee';

const DAY_MS = 24 * 60 * 60 * 1000;
/** What a prospect's call is called on Operate, where its chat is not a customer's conversation. */
const PROSPECT_CALL = 'Prospect call';

/**
 * Whether this card is Operate's to show and act on. A prospect's call needs the prospect's own latest
 * reply to still ask for it: a quoted, withdrawn or email-only reply, or a card raised under an earlier
 * rule, is not a call for a person.
 */
export async function callStillRequested(
  scope: BusinessScope,
  card: { kind: string; reason: string; context: unknown },
): Promise<boolean> {
  if (card.kind !== 'held') return true;
  const partyId = (card.context as { prospectPartyId?: unknown }).prospectPartyId;
  return typeof partyId === 'string' && (await callRequestOf(scope, partyId)) !== null;
}

export async function operateView(
  scope: BusinessScope,
  principal: Pick<Principal, 'partyId' | 'roles'>,
  now: Date,
): Promise<OperateView> {
  const role = roleOf(principal);
  const entries = await benEntries(scope);
  const closedToday = (await readCommitments(scope)).filter(
    (row) =>
      row.accountableRole === 'operator' &&
      row.state === 'closed' &&
      row.closedAt &&
      now.getTime() - row.closedAt.getTime() < DAY_MS,
  ).length;
  const routineReachedBen = routineWorkReachedBen(entries.map((e) => ({ id: e.card.id, ...e.asked }))).length;
  const decided = [];
  for (const e of entries)
    if (isOperateCard(e.card) && (await callStillRequested(scope, e.card))) decided.push(e);
  const mine = decided.sort((a, b) => a.commitment.dueAt.getTime() - b.commitment.dueAt.getTime());
  const onTodaysDesk = entries.length - mine.length;

  const chatsOnHold = await openComplaintChats(scope);
  const titles = await jobTitles(scope, [
    ...new Set(mine.flatMap(({ commitment }) => (commitment.jobId ? [commitment.jobId] : []))),
  ]);
  const subjects = new Map<string, ScreenSubject>();
  const items: OperateItem[] = [];
  for (const { commitment: row, card, asked } of mine) {
    if (!isOperateCard(card)) continue;
    const { ref, kind, word } = subjectOf(row);
    if (!subjects.has(ref.id))
      subjects.set(ref.id, {
        ...ref,
        kind,
        label:
          card.kind === 'held' ? PROSPECT_CALL : (kind === 'job' && titles.get(ref.id)) || SUBJECT_WORD[word],
        facts: {},
      });
    const chat = card.kind === 'complaint' ? await chatOf(scope, card) : null;
    const quiet = !!chat && chatsOnHold.has(chat);
    const obligation = toScreenObligation(row);
    delete obligation.closingEvidence;
    items.push({
      commitmentId: row.id,
      kind: card.kind,
      reason: card.reason,
      rule: benReasonOf(asked)?.rule ?? 'none',
      obligation: {
        ...obligation,
        accountableLabel: ACCOUNTABLE_WORD[row.accountableRole] ?? row.accountableRole,
        dueLabel: dueLabelOf(row),
      },
      handyPaused: quiet,
      suggestionHidden: quiet,
      ...(card.kind === 'held'
        ? {
            callGuidance:
              'Ring the prospect from your own phone: taking the call does not dial, and a logged call is not a booking',
          }
        : {}),
      actions: [
        ...(row.acknowledgement === 'acknowledged'
          ? []
          : [{ id: 'accept' as const, label: OPERATE_ACTIONS.accept }]),
        { id: 'hand_on' as const, label: OPERATE_ACTIONS.hand_on },
        { id: 'decide' as const, label: OPERATE_ACTIONS.decide },
      ],
    });
  }

  const checked = checkScreenView(
    {
      surface: 'desk',
      role,
      business: scope.businessId,
      subjects: [...subjects.values()],
      obligations: items.map((item) => item.obligation),
    },
    {
      business: scope.businessId,
      role,
      readable: [...subjects.values()].map(({ business, id }) => ({ business, id })),
      approvedCopy: [
        PROSPECT_CALL,
        ...Object.values(SUBJECT_WORD),
        ...Object.values(COMMITMENT_NEXT_ACTIONS),
      ],
    },
  );
  if (!checked.ok)
    throw new Error(
      `the operate view is refused: ${checked.issues.map((i) => `${i.code} at ${i.at}`).join('; ')}`,
    );
  return {
    business: scope.businessId,
    subjects: checked.view.subjects,
    items,
    onTodaysDesk,
    routineReachedBen,
    closedToday,
  };
}
