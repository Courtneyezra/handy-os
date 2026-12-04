/**
 * THE WAITING NOTICE: Ben is told when a customer is waiting on him.
 *
 * In approval mode the lead agent's reply is held on Ben's desk until he approves it, and a card
 * that blocks a customer waits there the same way. Nothing told him, so the customer waited until he
 * happened to look (the soft-launch checklist's gap 1). Now:
 *
 *   approver  a card that blocks a customer has waited `approverMinutes` (5) inside contact hours:
 *             Ben gets one WhatsApp, the approved template `desk_approver_chase_v1`, with a link to
 *             his desk.
 *   owner     it has waited `ownerMinutes` (20) and is still open: the owner gets one, the approved
 *             template `desk_owner_escalation_v1`.
 *
 * Ruling 53 keeps both as WhatsApp templates, so neither depends on a 24-hour window and neither
 * falls back to a text. The words carry a first name and a link: never the customer's words, name or
 * number. One notice a card and a step (the gate's idempotency key), none once Ben has dealt with the
 * card or is in the middle of approving it, and none outside contact hours: the count is in working
 * minutes, so a card raised at night falls due after the morning's opening.
 *
 * The clocks are queue jobs (`desk.waiting_notice`). `scheduleWaitingNotices` puts both on the queue
 * for every open card that blocks a customer, and is safe to run as often as the worker likes: the
 * dedupe key keeps one job a card and a step. `sendWaitingNotice` is the handler.
 *
 * Who is told: Ben at `call.ben_e164`, the owner at `desk.waiting_notice.owner_e164`. The gate sends
 * to a party, so the number is looked up among the business's parties; a number nobody holds yet is
 * given to the one person holding the role (operator, owner). With no number, or nobody to hold it,
 * the notice is skipped: the card is still on the desk, and Ben's morning brief says that nobody is
 * told (`unreachableNotices`).
 *
 * Extra work a handyman is waiting on (a `found_work` card) is the one card Ben is told of at once
 * (`alertApprover`, queued as `extra.alert`): the same template, inside contact hours, with no wait.
 *
 * Proved by apps/worker/src/waiting-notice.test.ts.
 */
import {
  APPROVED_TEMPLATES,
  WAITING_NOTICE_SETTINGS,
  isRegisteredSettingKey,
  systemActor,
  waitingNoticeFrom,
  type Actor,
  type Role,
  type WaitingNoticeSettingKey,
  type WaitingNoticeSettings,
  type WaitingNoticeStep,
} from '@handy-os/contracts';
import {
  enqueueJob,
  schema,
  withBusiness,
  writeSetting,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { firstNameOf, listOpenExceptions, openException, type OpenException } from '@handy-os/desk';
import { addIdentifier, findPartyByAddress, parsePhone } from '@handy-os/identity';
import { CONTACT_HOURS, addWorkingMinutes, isWithinClock } from '@handy-os/scheduling';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { CALL_SETTING_KEYS } from './call-settings';
import { sendMessage, type GateDeps, type SendResult } from './gate';
import { originOf } from './handyman-notice';
import { CommsSettingError } from './settings';

const { exceptions, parties, roleAssignments, settings } = schema;

/** Who sends the notice. */
export const STAFF_NOTICE = systemActor('staff_notice');

export const WAITING_NOTICE_SETTING_KEYS = Object.keys(WAITING_NOTICE_SETTINGS) as WaitingNoticeSettingKey[];

/** Each step's approved template, the role that is told, and where its wait is kept. */
const STEPS = {
  approver: { template: 'desk_approver_chase_v1', role: 'operator', minutes: 'approverMinutes' },
  owner: { template: 'desk_owner_escalation_v1', role: 'owner', minutes: 'ownerMinutes' },
} as const satisfies Record<
  WaitingNoticeStep,
  { template: string; role: Role; minutes: keyof WaitingNoticeSettings }
>;

/** Where Ben's queue is in the web app. */
const DESK_PATH = '/desk/needs';

/** The queue's key for a card's step, and the gate's: one job and one send, however often asked. */
export const waitingNoticeKey = (exceptionId: string, step: WaitingNoticeStep): string =>
  `waiting_notice:${exceptionId}:${step}`;

/** The waiting-notice settings for this business. A missing or unreadable row is the default. */
export async function readWaitingNoticeSettings(scope: BusinessScope): Promise<WaitingNoticeSettings> {
  const rows = await scope.tx
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(
      and(eq(settings.businessId, scope.businessId), inArray(settings.key, WAITING_NOTICE_SETTING_KEYS)),
    );
  return waitingNoticeFrom(Object.fromEntries(rows.map((row) => [row.key, row.value])));
}

/**
 * Change one waiting-notice setting. The value is held to its shape, the owner's number to a phone
 * number, and Ben's notice must still fall before the owner's: the owner is told Ben has not picked
 * it up, which needs Ben to have been told first.
 */
export async function setWaitingNoticeSetting(
  scope: BusinessScope,
  key: string,
  value: unknown,
  by: Actor,
): Promise<{ changed: boolean }> {
  if (!Object.hasOwn(WAITING_NOTICE_SETTINGS, key) || !isRegisteredSettingKey(key))
    throw new CommsSettingError(key, 'not a waiting-notice setting');
  const parsed = WAITING_NOTICE_SETTINGS[key as WaitingNoticeSettingKey].safeParse(value);
  if (!parsed.success) throw new CommsSettingError(key, 'not a valid value');
  let checked: unknown = parsed.data;
  if (key === 'desk.waiting_notice.owner_e164') {
    checked = parsePhone(parsed.data as string);
    if (!checked) throw new CommsSettingError(key, 'a phone number is needed, as +44... or 07...');
  }
  const current = await readWaitingNoticeSettings(scope);
  const approver =
    key === 'desk.waiting_notice.approver_minutes' ? (checked as number) : current.approverMinutes;
  const owner = key === 'desk.waiting_notice.owner_minutes' ? (checked as number) : current.ownerMinutes;
  if (approver >= owner)
    throw new CommsSettingError(
      key,
      "Ben's notice must fall before the owner's: approver_minutes < owner_minutes",
    );
  const { changed } = await writeSetting(scope, { key, value: checked, by });
  return { changed };
}

/**
 * Whether an open card holds up a customer: a reply held for approval or any other communication
 * Ben has to settle (a held card with its recovery), a customer who asked for a person, or a
 * complaint. It is Ben's own card, about a conversation: a card that is the founder's, or about a
 * job's money or paperwork, is not chased this way.
 */
export function blocksCustomer(row: OpenException): boolean {
  if (row.assignee !== 'desk' || !row.conversationId) return false;
  if (row.kind === 'escalation' || row.kind === 'complaint') return true;
  return row.kind === 'held' && row.context.recovery !== undefined;
}

/**
 * Put both notices on the clock for every open card that blocks a customer, in the caller's
 * transaction. A card already on the clock is left as it is. Answers how many jobs were added.
 */
export async function scheduleWaitingNotices(scope: BusinessScope, now: Date): Promise<number> {
  const open = (await listOpenExceptions(scope)).filter(blocksCustomer);
  if (!open.length) return 0;
  const wait = await readWaitingNoticeSettings(scope);
  let added = 0;
  for (const row of open)
    for (const step of Object.keys(STEPS) as WaitingNoticeStep[]) {
      const { enqueued } = await enqueueJob(
        scope,
        {
          type: 'desk.waiting_notice',
          payload: { exceptionId: row.id, step },
          dedupeKey: waitingNoticeKey(row.id, step),
          runAt: addWorkingMinutes(row.raisedAt, wait[STEPS[step].minutes], CONTACT_HOURS),
        },
        now,
      );
      if (enqueued) added += 1;
    }
  return added;
}

/** Why a notice did not go, when it did not. */
export type WaitingNoticeSkipped =
  'dealt_with' | 'being_approved' | 'not_blocking' | 'deferred' | 'no_recipient';

export type WaitingNoticeResult =
  { outcome: 'skipped'; reason: WaitingNoticeSkipped } | { outcome: 'sent' | 'not_sent'; result: SendResult };

interface Addressed {
  skip: null;
  partyId: string;
  variables: { '1': string; '2': string };
  body: string;
}

/** What the handler read before sending: why nothing goes, or who is told and in what words. */
type Prepared = { skip: WaitingNoticeSkipped } | Addressed;

/** Who a step's notice goes to, and whether they already hold its number. */
interface Recipient {
  partyId: string;
  phone: string;
  holdsNumber: boolean;
}

/** Who a step's notice goes to: whoever holds its number, else the one holder of the role. Null, nobody. */
async function recipientOf(
  scope: BusinessScope,
  step: WaitingNoticeStep,
  wait: WaitingNoticeSettings,
): Promise<Recipient | null> {
  const phone = await phoneOf(scope, step, wait);
  if (!phone) return null;
  const held = await findPartyByAddress(scope, { kind: 'phone_e164', value: phone });
  if (held) return { partyId: held.partyId, phone, holdsNumber: true };
  const holders = await scope.tx
    .selectDistinct({ partyId: roleAssignments.partyId })
    .from(roleAssignments)
    .where(
      and(
        eq(roleAssignments.businessId, scope.businessId),
        eq(roleAssignments.role, STEPS[step].role),
        isNull(roleAssignments.revokedAt),
      ),
    );
  return holders.length === 1 ? { partyId: holders[0]!.partyId, phone, holdsNumber: false } : null;
}

/** The steps whose notice is skipped because it has nobody to go to. Ben's morning brief says so. */
export async function unreachableNotices(scope: BusinessScope): Promise<WaitingNoticeStep[]> {
  const wait = await readWaitingNoticeSettings(scope);
  const steps: WaitingNoticeStep[] = [];
  for (const step of Object.keys(STEPS) as WaitingNoticeStep[])
    if (!(await recipientOf(scope, step, wait))) steps.push(step);
  return steps;
}

/** The number a step's notice goes to, from settings. Ben's is his own handset, never the office fallback. */
async function phoneOf(
  scope: BusinessScope,
  step: WaitingNoticeStep,
  wait: WaitingNoticeSettings,
): Promise<string | null> {
  if (step === 'owner') return wait.ownerPhone;
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, CALL_SETTING_KEYS.benPhone)));
  return typeof row?.value === 'string' ? parsePhone(row.value) : null;
}

/**
 * The handler of `desk.waiting_notice`: send the step's one notice for a card that is still open
 * and has waited its time inside contact hours. Run early, or out of hours, it puts itself back on
 * the clock for when it is due and sends nothing.
 */
export async function sendWaitingNotice(
  db: Database,
  context: BusinessContext,
  input: { exceptionId: string; step: WaitingNoticeStep },
  deps: GateDeps,
): Promise<WaitingNoticeResult> {
  const now = (deps.now ?? (() => new Date()))();
  const step = STEPS[input.step];
  const prepared = await withBusiness(db, context, async (scope): Promise<Prepared> => {
    const open = await stillOpen(scope, input.exceptionId);
    if (!open) return { skip: 'dealt_with' as const };
    if (!blocksCustomer(open)) return { skip: 'not_blocking' as const };
    if (open.kind === 'held' && open.context.recovery?.approvalInProgress)
      return { skip: 'being_approved' as const };
    const wait = await readWaitingNoticeSettings(scope);
    const due = addWorkingMinutes(open.raisedAt, wait[step.minutes], CONTACT_HOURS);
    const at =
      now < due ? due : isWithinClock(now, CONTACT_HOURS) ? null : addWorkingMinutes(now, 0, CONTACT_HOURS);
    if (at) {
      await enqueueJob(
        scope,
        {
          type: 'desk.waiting_notice',
          payload: input,
          dedupeKey: `${waitingNoticeKey(input.exceptionId, input.step)}:at:${at.toISOString()}`,
          runAt: at,
        },
        now,
      );
      return { skip: 'deferred' as const };
    }
    return addressed(scope, input.step, wait);
  });
  return deliver(db, context, input, prepared, deps);
}

/** The party a step's notice goes to, given its number if they do not hold it yet. Null, nobody. */
export async function staffParty(
  scope: BusinessScope,
  step: WaitingNoticeStep,
  wait?: WaitingNoticeSettings,
): Promise<string | null> {
  const recipient = await recipientOf(scope, step, wait ?? (await readWaitingNoticeSettings(scope)));
  if (!recipient) return null;
  const { partyId, phone } = recipient;
  if (!recipient.holdsNumber)
    await addIdentifier(scope, {
      partyId,
      address: { kind: 'phone_e164', value: phone },
      source: 'staff_notice',
      by: STAFF_NOTICE,
    });
  return partyId;
}

/** Who a step's notice goes to and what it says, or why it cannot go. */
async function addressed(
  scope: BusinessScope,
  step: WaitingNoticeStep,
  wait: WaitingNoticeSettings,
): Promise<Prepared> {
  const partyId = await staffParty(scope, step, wait);
  if (!partyId) return { skip: 'no_recipient' };
  const [party] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  const origin = await originOf(scope);
  const variables = {
    '1': firstNameOf(party?.name) ?? 'there',
    // A link to his queue and nothing of the customer's. With no public origin set, where to look.
    '2': origin ? `${origin}${DESK_PATH}` : 'see Needs me',
  };
  return {
    skip: null,
    partyId,
    variables,
    body: APPROVED_TEMPLATES[STEPS[step].template]!.body.replace(
      /\{\{(\d+)\}\}/g,
      (_, slot: string) => variables[slot as keyof typeof variables] ?? '',
    ),
  };
}

async function deliver(
  db: Database,
  context: BusinessContext,
  input: { exceptionId: string; step: WaitingNoticeStep },
  prepared: Prepared,
  deps: GateDeps,
): Promise<WaitingNoticeResult> {
  if (prepared.skip !== null) return { outcome: 'skipped', reason: prepared.skip };
  const result = await sendMessage(
    db,
    context,
    {
      sender: 'system.staff_notice',
      approver: STAFF_NOTICE,
      toPartyId: prepared.partyId,
      channel: 'whatsapp',
      body: prepared.body,
      template: { id: STEPS[input.step].template, variables: prepared.variables },
      idempotencyKey: waitingNoticeKey(input.exceptionId, input.step),
    },
    deps,
  );
  return { outcome: result.outcome === 'sent' ? 'sent' : 'not_sent', result };
}

/** The open card with this id, or null once it has been dealt with. */
async function stillOpen(scope: BusinessScope, exceptionId: string): Promise<OpenException | null> {
  const [row] = await scope.tx
    .select({ key: exceptions.publicKey, resolvedAt: exceptions.resolvedAt })
    .from(exceptions)
    .where(and(eq(exceptions.businessId, scope.businessId), eq(exceptions.id, exceptionId)));
  const open = row && !row.resolvedAt ? await openException(scope, row.key) : null;
  return open?.id === exceptionId ? open : null;
}

/**
 * The handler of `extra.alert`: tell Ben now of a card a handyman is waiting on. Outside contact
 * hours it puts itself back on the clock for the opening.
 */
export async function alertApprover(
  db: Database,
  context: BusinessContext,
  input: { exceptionId: string },
  deps: GateDeps,
): Promise<WaitingNoticeResult> {
  const now = (deps.now ?? (() => new Date()))();
  const prepared = await withBusiness(db, context, async (scope): Promise<Prepared> => {
    if (!(await stillOpen(scope, input.exceptionId))) return { skip: 'dealt_with' };
    if (!isWithinClock(now, CONTACT_HOURS)) {
      const at = addWorkingMinutes(now, 0, CONTACT_HOURS);
      await enqueueJob(
        scope,
        {
          type: 'extra.alert',
          payload: input,
          dedupeKey: `extra.alert:${input.exceptionId}:at:${at.toISOString()}`,
          runAt: at,
        },
        now,
      );
      return { skip: 'deferred' };
    }
    return addressed(scope, 'approver', await readWaitingNoticeSettings(scope));
  });
  return deliver(db, context, { ...input, step: 'approver' }, prepared, deps);
}
