import { Body, Button, Screen, Wordmark } from '@handy-os/ui';
import type { ReactNode } from 'react';
import handyMark from '../assets/handy-mark.png';

/** Something is being fetched. */
export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <div role="status" className="hs-tiny hs-mut" style={{ padding: 32, textAlign: 'center' }}>
      {label}
    </div>
  );
}

/**
 * The cold start, carried on by the app: index.html paints the same slate and mark before any
 * script arrives, and this holds it while the sign-in and the person are being found. Only on the
 * addresses index.html marked as the handyman's; anywhere else it is the plain loading line.
 */
export function Splash({ label }: { label?: string }) {
  if (!document.documentElement.classList.contains('hs-boot')) return <Loading label={label} />;
  return (
    <div className="hs-splash" role="status">
      <img src={handyMark} alt="" width={96} height={96} />
      <span className="hs-sr">{label ?? 'Loading'}</span>
    </div>
  );
}

/** There is nothing here, said plainly, with what that means. */
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="hs-card hs-stack" style={{ textAlign: 'center' }}>
      <p>
        <b>{title}</b>
      </p>
      {children ? <p className="hs-tiny hs-mut">{children}</p> : null}
    </div>
  );
}

/** A read failed. It says so, and offers to ask again. */
export function Failed({ what, onRetry }: { what: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="hs-card hs-stack" style={{ textAlign: 'center' }}>
      <p>
        <b>Could not load {what}.</b>
      </p>
      {onRetry ? (
        <Button variant="ghost" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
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
    <Screen surface="internal" style={{ minHeight: '100dvh' }}>
      <Body>
        <Wordmark onLight />
        <h1 className="hs-big">{title}</h1>
        {children ? <p className="hs-tiny hs-mut">{children}</p> : null}
        {action}
      </Body>
    </Screen>
  );
}
