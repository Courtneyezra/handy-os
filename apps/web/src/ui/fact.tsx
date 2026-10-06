import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

/** One small fact with its icon: where, how long, how many. */
export function Fact({
  icon: Icon,
  children,
  className,
}: {
  icon: LucideIcon;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-sm text-slate-300', className)}>
      <Icon aria-hidden className="h-4 w-4 shrink-0 text-slate-500" />
      {children}
    </span>
  );
}

/** A row of facts that wraps. */
export function Facts({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex flex-wrap gap-x-4 gap-y-1.5', className)}>{children}</div>;
}
