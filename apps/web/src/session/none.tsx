/** No login provider is configured: everyone is signed out, and the way in says why. */
import type { ReactNode } from 'react';
import { Notice } from '../ui/states';
import { SessionProvider } from './session';

function NoSignIn() {
  return (
    <Notice title="Sign-in is not set up">
      This copy of Handy has no login provider configured, so nobody can sign in to it.
    </Notice>
  );
}

export function NoSession({ children }: { children: ReactNode }) {
  return (
    <SessionProvider value={{ session: { status: 'signed_out' }, SignIn: NoSignIn }}>
      {children}
    </SessionProvider>
  );
}
