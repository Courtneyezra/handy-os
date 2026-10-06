import type { ComponentProps } from 'react';
import { cn } from '../lib/cn';

/** The small amber label over a block: what the block is. */
export function Eyebrow({ className, ...props }: ComponentProps<'p'>) {
  return (
    <p
      className={cn('text-[11px] font-bold tracking-[0.1em] text-amber-400 uppercase', className)}
      {...props}
    />
  );
}

/** A screen's name, with a line under it saying what the screen is for. */
export function PageTitle({
  title,
  about,
  className,
}: {
  title: string;
  about?: string;
  className?: string;
}) {
  return (
    <header className={cn('flex flex-col gap-1', className)}>
      <h1 className="text-2xl font-extrabold tracking-[-0.02em] text-white">{title}</h1>
      {about && <p className="text-sm text-slate-400">{about}</p>}
    </header>
  );
}

/** Secondary words: said, but not the point. */
export function Muted({ className, ...props }: ComponentProps<'p'>) {
  return <p className={cn('text-sm text-slate-400', className)} {...props} />;
}
