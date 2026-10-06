import { LoaderCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { Brand } from './brand';
import { Button } from './button';

/** Something is being fetched. */
export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <div role="status" className="flex items-center justify-center gap-2 py-16 text-sm text-slate-400">
      <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
      {label}
    </div>
  );
}

/** There is nothing here, said plainly, with what that means. */
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-3xl border border-dashed border-slate-800 px-5 py-10 text-center">
      <p className="font-semibold text-slate-200">{title}</p>
      {children && <p className="mt-1 text-sm text-slate-400">{children}</p>}
    </div>
  );
}

/** A read failed. It says so, and offers to ask again. */
export function Failed({ what, onRetry }: { what: string; onRetry?: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-col items-center gap-4 rounded-3xl border border-red-500/40 px-5 py-10 text-center"
    >
      <p className="font-semibold text-slate-100">Could not load {what}.</p>
      {onRetry && (
        <Button variant="quiet" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

/** A whole-screen message, for when there is no app to show: nobody signed in, nothing to see. */
export function Notice({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 p-6 text-center">
      <Brand />
      <div className="flex max-w-sm flex-col gap-2">
        <h1 className="text-xl font-extrabold tracking-[-0.02em] text-white">{title}</h1>
        {children && <p className="text-sm text-slate-400">{children}</p>}
      </div>
      {action}
    </main>
  );
}
