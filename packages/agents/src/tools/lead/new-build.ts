/**
 * Whether the case's home is a new build, which settles its walls as plasterboard: assumed on the
 * quote and never asked (taxonomy version 11, `new_build`). The latest thing the customer or Ben
 * stated on the thread decides; where they stated nothing, the facts recorded on the brief do. A
 * question says nothing about the home, and a call's transcript carries our own questions, so what a
 * call established counts through the brief.
 */
import { GATE_TAXONOMY } from '@handy-os/contracts';
import { newBuildSaid } from '@handy-os/domain';
import type { LeadCase } from './types';

type NewBuildCase = Pick<LeadCase, 'brief'> & Partial<Pick<LeadCase, 'thread'>>;

const NEW_BUILD_FACT = /^(?:is_|property_|home_|property_is_)?new_?build(?:_home|_property|_house|_flat)?$/;

const stated = (text: string): string[] =>
  text.split(/(?<=[.!?\n])/).filter((sentence) => !sentence.trim().endsWith('?'));

export function newBuildOf(c: NewBuildCase): boolean {
  const said = newBuildSaid(
    GATE_TAXONOMY,
    (c.thread ?? []).filter((m) => m.from === 'customer' || m.from === 'ben').flatMap((m) => stated(m.text)),
  );
  if (said !== null) return said;
  return Object.entries({ ...c.brief.notes, ...c.brief.fields }).some(([key, { value }]) =>
    NEW_BUILD_FACT.test(key) && (value === true || value === 'true' || value === 'yes')
      ? true
      : typeof value === 'string' && newBuildSaid(GATE_TAXONOMY, [value]) === true,
  );
}

/** The case's brief as the gate's rules read it. */
export const scopingBriefOf = (c: NewBuildCase) => ({ ...c.brief, newBuild: newBuildOf(c) });
