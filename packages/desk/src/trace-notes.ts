/**
 * What a held item and the guards say of themselves on the desk's trace (@handy-os/telemetry):
 * each reduced to what a person reading a failed journey needs. Both are a pass-through while no
 * provider is installed. The router's, a specialist's and the composer's own views are beside them
 * in @handy-os/agents.
 */
import { note } from '@handy-os/telemetry';
import type { HeldItem } from './case-file';
import type { GuardOutcome } from './guards';

/** The guards' verdicts on one reply. */
export function noteGuards(reply: string, outcome: GuardOutcome): void {
  note('guards', outcome.ok ? 'guards pass' : 'guards fail', () => ({
    input: { reply },
    output: Object.fromEntries(
      Object.entries(outcome.guards).map(([name, v]) => [
        name,
        v.result === 'pass' ? 'pass' : `${v.result}: ${v.note ?? ''}`,
      ]),
    ),
    error: outcome.ok ? null : outcome.failures.join('; '),
  }));
}

/** A held item as it was raised. */
export function noteHold(item: HeldItem): void {
  note('hold', `held: ${item.reason.split(':')[0]!.slice(0, 40)}`, () => ({
    output: {
      id: item.id,
      asked: item.asked,
      reason: item.reason,
      approver: item.approver,
      missing: item.missing,
      exception: item.exception,
    },
    flag: item.reason,
  }));
}
