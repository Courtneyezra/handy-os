import type { Commitment } from '@handy-os/orchestration';

const SEAT_WORD: Record<string, string> = {
  'seat:calls': 'The calls seat',
  'seat:complaints': 'The complaints seat',
  'seat:outreach': 'The outreach seat',
  'seat:sign_offs': 'The sign-offs seat',
  rules: 'The rules',
};

/** Who holds a commitment, in words: a person who took it, a seat, the rules or a skill. */
export function holderWord(row: Commitment): string {
  if (row.holderPartyId) return 'A person at the desk';
  return SEAT_WORD[row.holder] ?? `Handy · ${row.holder.replace(/_/g, ' ')}`;
}
