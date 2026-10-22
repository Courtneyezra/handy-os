/**
 * A job category's mark on a quote line or a gift tile: the old app's per-category tile icons,
 * drawn here as plain strokes. A category without its own mark gets the hammer.
 */
import type { JobCategory } from '@handy-os/contracts';

const PATHS: Partial<Record<JobCategory, string>> = {
  plumbing_minor: 'M14 6a4 4 0 0 0-5 5l-5 5 3 3 5-5a4 4 0 0 0 5-5l-2 2-2-1-1-2z',
  silicone_sealant: 'M12 3c3 4 6 7 6 11a6 6 0 0 1-12 0c0-4 3-7 6-11z',
  painting: 'M4 5h13v5H4zM17 7h3v6h-8v3M11 16h2v5h-2z',
  tv_mounting: 'M3 6h18v11H3zM8 21h8M12 17v4',
  door_fitting: 'M6 3h12v18H6zM14 12h1',
  curtain_blinds: 'M3 4h18M5 4v14M19 4v14M5 8h14M5 12h14M5 16h14',
  electrical_minor: 'M13 2 5 14h6l-1 8 8-12h-6z',
  shelving: 'M3 7h18M3 15h18M6 7v4M18 15v4',
  lock_change: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4',
  flat_pack: 'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8',
  tiling: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  garden_maintenance: 'M12 21V10M12 10c0-4 3-6 7-6 0 4-3 6-7 6zM12 13c0-3-2-5-6-5 0 3 2 5 6 5z',
};
const HAMMER = 'M14 4l6 6-3 3-6-6zM11 7l-8 8 3 3 8-8';

export function CategoryIcon({ category }: { category?: JobCategory }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={(category && PATHS[category]) || HAMMER} />
    </svg>
  );
}
