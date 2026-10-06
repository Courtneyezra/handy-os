/** A fixed session, for tests: no provider, no keys, no network. */
import type { ReactNode } from 'react';
import { SessionProvider, type Session, type SignedIn } from './session';

export const fakeSignedIn = (over: Partial<SignedIn> = {}): SignedIn => ({
  status: 'signed_in',
  businessId: '11111111-1111-4111-8111-111111111111',
  getToken: async () => 'fake-token',
  signOut: async () => {},
  ...over,
});

export function FakeSession({ session, children }: { session: Session; children: ReactNode }) {
  return (
    <SessionProvider value={{ session, SignIn: () => <p>Sign in with the fake provider</p> }}>
      {children}
    </SessionProvider>
  );
}
