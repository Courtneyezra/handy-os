import type { ComponentProps } from 'react';
import { cn } from '../lib/cn';

const TONES = {
  /** Needs attention now: a solid amber block. */
  amber: 'bg-amber-400 text-slate-900',
  /** A plain fact about the thing. */
  slate: 'bg-slate-800 text-slate-200',
  /** A fact worth a second look, without shouting. */
  outline: 'border border-amber-400/60 text-amber-300',
  /** Something has gone wrong for a person. */
  red: 'bg-red-500 text-white',
} as const;
export type BadgeTone = keyof typeof TONES;

export function Badge({
  tone = 'slate',
  className,
  ...props
}: ComponentProps<'span'> & { tone?: BadgeTone }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold whitespace-nowrap',
        TONES[tone],
        className,
      )}
      {...props}
    />
  );
}
