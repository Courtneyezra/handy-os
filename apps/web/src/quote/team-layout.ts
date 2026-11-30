/** Where each person on the price card's team strip stands: pure, so any team size can be checked. */
import type { QuotePageView } from '@handy-os/contracts';

type Member = NonNullable<QuotePageView['team']>[number];

/**
 * A longer first name or role word splits mid-word in a four-across column on a narrow phone,
 * so such a team stands at most three across, in wider columns.
 */
const needsRoom = (member: Member) =>
  member.firstName.length > 7 || member.role.split(/\s+/).some((word) => word.length > 10);

export function teamLayout(team: Member[]) {
  const roomy = team.some(needsRoom);
  // As few rows as fit, their sizes differing by one at most, so nobody is left on a row alone.
  const rows = Math.ceil(team.length / (roomy ? 3 : 4));
  const columns = Math.ceil(team.length / rows);
  const places: { row: number; start: number }[] = [];
  for (let row = 0; row < rows; row++) {
    const size = Math.floor(team.length / rows) + (row < team.length % rows ? 1 : 0);
    for (let i = 0; i < size; i++) places.push({ row: row + 1, start: columns - size + 2 * i + 1 });
  }
  // A column's width includes the 0.25rem that separates it from the next.
  return { columns, columnRem: roomy ? 5.75 : 4.75, places };
}
