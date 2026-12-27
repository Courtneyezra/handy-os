import type { PreviewProblem, ScreenPreview } from './types';

/** The glob is the registry: a screen part adds a `.preview.tsx` file and edits no shared list. */
export const previewModules = import.meta.glob<{ default?: unknown }>(
  '../../../apps/web/src/r15/**/*.preview.tsx',
  { eager: true },
);

const isText = (x: unknown): x is string => typeof x === 'string' && x.length > 0;

/** Returns the shape problem of one preview file's default export, or null when it holds. */
export function shapeProblem(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return 'no default export of a screen preview';
  const v = value as Record<string, unknown>;
  if (!isText(v.id)) return 'id must be a non-empty string';
  if (!isText(v.title)) return 'title must be a non-empty string';
  if (!Array.isArray(v.moments) || v.moments.length === 0) return 'moments must list at least one moment';
  const seen = new Set<string>();
  for (const m of v.moments as unknown[]) {
    const mm = (m ?? {}) as Record<string, unknown>;
    if (!isText(mm.id) || !isText(mm.label) || typeof mm.render !== 'function')
      return 'every moment needs id, label and a render function';
    if (seen.has(mm.id)) return `moment id ${mm.id} is used twice`;
    seen.add(mm.id);
  }
  return null;
}

export function collect(modules: Record<string, { default?: unknown }>): {
  screens: ScreenPreview[];
  problems: PreviewProblem[];
} {
  const screens: ScreenPreview[] = [];
  const problems: PreviewProblem[] = [];
  const ids = new Set<string>();
  for (const [file, mod] of Object.entries(modules).sort(([a], [b]) => a.localeCompare(b))) {
    const problem = shapeProblem(mod.default);
    if (problem) {
      problems.push({ file, problem });
      continue;
    }
    const screen = mod.default as ScreenPreview;
    if (ids.has(screen.id)) {
      problems.push({ file, problem: `screen id ${screen.id} is already used by another file` });
      continue;
    }
    ids.add(screen.id);
    screens.push(screen);
  }
  screens.sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.title.localeCompare(b.title));
  return { screens, problems };
}
