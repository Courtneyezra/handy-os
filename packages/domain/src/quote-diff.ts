/**
 * What changed between two versions of one quote (WP5, PRD requirement 14): a second attempt after
 * the handyman's clarification, or any edit, carries this against the version it supersedes. Lines
 * are matched by their key, which is a line's identity across a quote's versions; a line in only one
 * of the two is added or removed. Proved by `quote-diff.test.ts` and by the journey
 * `handyman-clarifies-and-redraft` (packages/evals/v1).
 */

export interface DiffableMaterial {
  ref: string;
  quantity: number;
}

export interface DiffableLine {
  lineKey: string;
  description: string;
  minutes: number;
  labourPence: number;
  materialsPence: number;
  materials: readonly DiffableMaterial[];
}

export interface DiffableVersion {
  versionNo: number;
  totalPence: number;
  lines: readonly DiffableLine[];
}

export interface Change<T> {
  from: T;
  to: T;
}

export interface LineChange {
  lineKey: string;
  description: string;
  descriptionChanged?: Change<string>;
  minutes?: Change<number>;
  labourPence?: Change<number>;
  materialsPence?: Change<number>;
  materialsAdded?: DiffableMaterial[];
  materialsRemoved?: DiffableMaterial[];
  materialsQuantity?: Array<{ ref: string } & Change<number>>;
}

export interface QuoteDiff {
  fromVersionNo: number;
  toVersionNo: number;
  added: Array<{ lineKey: string; description: string }>;
  removed: Array<{ lineKey: string; description: string }>;
  changed: LineChange[];
  totalPence: Change<number>;
}

const changed = <T>(from: T, to: T): Change<T> | undefined => (from === to ? undefined : { from, to });

function lineChange(before: DiffableLine, after: DiffableLine): LineChange | null {
  const was = new Map(before.materials.map((m) => [m.ref, m.quantity]));
  const now = new Map(after.materials.map((m) => [m.ref, m.quantity]));
  const materialsAdded = after.materials.filter((m) => !was.has(m.ref));
  const materialsRemoved = before.materials.filter((m) => !now.has(m.ref));
  const materialsQuantity = after.materials
    .filter((m) => was.has(m.ref) && was.get(m.ref) !== m.quantity)
    .map((m) => ({ ref: m.ref, from: was.get(m.ref)!, to: m.quantity }));
  const change: LineChange = { lineKey: after.lineKey, description: after.description };
  const parts = {
    descriptionChanged: changed(before.description, after.description),
    minutes: changed(before.minutes, after.minutes),
    labourPence: changed(before.labourPence, after.labourPence),
    materialsPence: changed(before.materialsPence, after.materialsPence),
    ...(materialsAdded.length ? { materialsAdded } : {}),
    ...(materialsRemoved.length ? { materialsRemoved } : {}),
    ...(materialsQuantity.length ? { materialsQuantity } : {}),
  };
  let any = false;
  for (const [key, value] of Object.entries(parts)) {
    if (value === undefined) continue;
    any = true;
    (change as unknown as Record<string, unknown>)[key] = value;
  }
  return any ? change : null;
}

export function diffQuoteVersions(before: DiffableVersion, after: DiffableVersion): QuoteDiff {
  const old = new Map(before.lines.map((l) => [l.lineKey, l]));
  const kept = new Set(after.lines.map((l) => l.lineKey));
  const changes: LineChange[] = [];
  const added: QuoteDiff['added'] = [];
  for (const line of after.lines) {
    const was = old.get(line.lineKey);
    if (!was) {
      added.push({ lineKey: line.lineKey, description: line.description });
      continue;
    }
    const change = lineChange(was, line);
    if (change) changes.push(change);
  }
  return {
    fromVersionNo: before.versionNo,
    toVersionNo: after.versionNo,
    added,
    removed: before.lines
      .filter((l) => !kept.has(l.lineKey))
      .map((l) => ({ lineKey: l.lineKey, description: l.description })),
    changed: changes,
    totalPence: { from: before.totalPence, to: after.totalPence },
  };
}

/** True when the diff records any change to the lines or the total. */
export function diffChangesAnything(diff: QuoteDiff): boolean {
  return (
    diff.added.length > 0 ||
    diff.removed.length > 0 ||
    diff.changed.length > 0 ||
    diff.totalPence.from !== diff.totalPence.to
  );
}
