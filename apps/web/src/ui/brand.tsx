import { cn } from '../lib/cn';

/** The mark: an amber disc with the initial, beside the name. */
export function Brand({ name = 'Handy', className }: { name?: string; className?: string }) {
  return (
    <span className={cn('flex items-center gap-2.5', className)}>
      <span
        aria-hidden
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-400 text-base font-extrabold text-slate-900"
      >
        H
      </span>
      <span className="text-lg font-extrabold tracking-[-0.02em] text-white">{name}</span>
    </span>
  );
}
