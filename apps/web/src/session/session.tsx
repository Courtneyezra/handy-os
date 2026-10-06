/**
 * THE SESSION SEAM. The one interface the hosted login sits behind in the web app, as `AuthProvider`
 * is in the API: who is signed in at the provider, and the credential to send with a request.
 *
 * It is identity only. Who that login is in a business, and what they may do there, is the API's
 * answer (`GET /v1/me`); nothing in the web app decides it. The adapter in use is Clerk
 * (`./clerk`); local development has a stand-in over the development API (`./dev`), and tests have
 * a fixed one (`./fake`).
 */
import { createContext, useContext, type ComponentType } from 'react';

export interface SignedIn {
  status: 'signed_in';
  /** The business this login acts in. A claim: the API checks it against the login's links. Null when the login names none. */
  businessId: string | null;
  /** The credential for the next request, fresh each time: a session token lives for a minute. */
  getToken(): Promise<string | null>;
  signOut(): Promise<void>;
}

export type Session = { status: 'loading' } | { status: 'signed_out' } | SignedIn;

export interface SessionSeam {
  session: Session;
  /** What a signed-out person is shown: the provider's own way in. */
  SignIn: ComponentType;
}

const SessionContext = createContext<SessionSeam | null>(null);
export const SessionProvider = SessionContext.Provider;

export function useSessionSeam(): SessionSeam {
  const seam = useContext(SessionContext);
  if (!seam) throw new Error('nothing provides the session: mount a session adapter above the app');
  return seam;
}
