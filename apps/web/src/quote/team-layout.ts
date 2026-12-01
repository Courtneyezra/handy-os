/** Where each person on the price card's team strip stands: pure, so any strip width can be checked. */

/** The strip as the browser drew it, in CSS pixels. */
export interface StripSpace {
  width: number;
  /** The widest single word among the names and roles. */
  longestWord: number;
}

/** A 48px photo and the room that keeps the next one from touching it. */
const NARROWEST = 56;
/** The column a person sits in when there is room to spare. */
const COMFORTABLE = 76;
/** A column's own padding, which parts one person's words from the next's. */
const PADDING = 4;

/** Four short names across, until the strip has been measured. */
const UNMEASURED: StripSpace = { width: 4 * COMFORTABLE, longestWord: 0 };

export function teamLayout(size: number, { width, longestWord }: StripSpace = UNMEASURED) {
  const needed = Math.max(NARROWEST, longestWord + PADDING);
  // As many across as hold every word whole, four at most.
  const across = Math.min(4, Math.max(1, Math.floor(width / needed)));
  // As few rows as that gives, their sizes differing by one at most: nobody is left on a row alone
  // while three fit across.
  const rows = Math.ceil(size / across);
  const columns = Math.ceil(size / rows);
  const places: { row: number; start: number }[] = [];
  for (let row = 0; row < rows; row++) {
    const people = Math.floor(size / rows) + (row < size % rows ? 1 : 0);
    for (let i = 0; i < people; i++) places.push({ row: row + 1, start: columns - people + 2 * i + 1 });
  }
  return { columns, columnWidth: Math.min(Math.max(COMFORTABLE, needed), width / columns), places };
}
