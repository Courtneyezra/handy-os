import type { ComponentProps } from 'react';
import { cn } from '../lib/cn';

const VARIANTS = {
  /** The one thing to do next: a solid amber pill. */
  primary: 'bg-amber-400 text-slate-900 hover:bg-amber-300',
  /** Something else that can be done. */
  quiet: 'border border-slate-700 text-slate-200 hover:border-slate-500 hover:text-white',
} as const;

export interface ButtonProps extends ComponentProps<'button'> {
  variant?: keyof typeof VARIANTS;
}

export function Button({ variant = 'primary', className, type = 'button', ...props }: ButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        'inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-5 text-sm font-semibold transition-colors disabled:opacity-50',
        VARIANTS[variant],
        className,
      )}
      {...props}
    />
  );
}
