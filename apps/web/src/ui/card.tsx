import type { ComponentProps, ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { Link } from 'wouter';
import { cn } from '../lib/cn';

const SURFACE = 'rounded-3xl border border-slate-800 bg-slate-900 p-5';

/** A block of one thing. */
export function Card({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn(SURFACE, className)} {...props} />;
}

/** A card that is the way in to the thing it shows: the whole of it is the link. */
export function CardLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      className={cn(
        SURFACE,
        'group flex items-start gap-3 transition-colors hover:border-amber-400/60',
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-3">{children}</div>
      <ChevronRight
        aria-hidden
        className="mt-0.5 h-5 w-5 shrink-0 text-slate-600 group-hover:text-amber-400"
      />
    </Link>
  );
}

/** A named group of cards, with how many it holds. */
export function Section({
  title,
  count,
  about,
  children,
}: {
  title: string;
  count?: number;
  about?: string;
  children: ReactNode;
}) {
  const id = `section-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div className="flex items-baseline gap-2">
        <h2 id={id} className="text-[11px] font-bold tracking-[0.1em] text-amber-400 uppercase">
          {title}
        </h2>
        {count !== undefined && <span className="text-xs font-semibold text-slate-500">{count}</span>}
        {about && <span className="ml-auto text-xs text-slate-500">{about}</span>}
      </div>
      {children}
    </section>
  );
}
