/**
 * The Clerk adapter: the hosted login behind the session seam.
 *
 * Clerk shows the sign-in and proves who signed in; it is asked nothing else. Logins are by
 * invitation: the sign-in offers no way to sign up, and the sign-up is shown only to someone
 * arriving with an invitation's ticket. Either way a Clerk user the business did not invite is
 * nobody to the API, which is what holds the rule; this only keeps the door from looking open.
 */
import { ClerkProvider, SignIn, SignUp, useAuth, useUser } from '@clerk/react';
import { CLERK_METADATA_KEY, isUuid } from '@handy-os/contracts';
import { Screen, Wordmark } from '@handy-os/ui';
import { useMemo, type ReactNode } from 'react';
import { SessionProvider, type Session } from './session';

/** The parameter Clerk puts on the link in an invitation. */
const TICKET = '__clerk_ticket';

/**
 * The business an invited login belongs to: the pointer its invitation carried, which Clerk copied
 * onto the user (`clerkInvitationMetadata` in @handy-os/identity). A claim, checked by the API.
 */
export function businessOf(publicMetadata: unknown): string | null {
  const pointer =
    publicMetadata && typeof publicMetadata === 'object'
      ? (publicMetadata as Record<string, unknown>)[CLERK_METADATA_KEY]
      : null;
  const businessId =
    pointer && typeof pointer === 'object' ? (pointer as { businessId?: unknown }).businessId : null;
  return isUuid(businessId) ? businessId : null;
}

function ClerkSignIn() {
  const invited = new URLSearchParams(window.location.search).has(TICKET);
  return (
    <Screen surface="internal" style={{ minHeight: '100dvh' }}>
      <div className="hs-body hs-stack">
        <Wordmark />
        {invited ? <SignUp routing="hash" /> : <SignIn routing="hash" withSignUp={false} />}
      </div>
    </Screen>
  );
}

function Bridge({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, getToken, signOut } = useAuth();
  const { user } = useUser();
  const businessId = businessOf(user?.publicMetadata);
  const session = useMemo<Session>(() => {
    if (!isLoaded) return { status: 'loading' };
    if (!isSignedIn) return { status: 'signed_out' };
    return { status: 'signed_in', businessId, getToken: () => getToken(), signOut: () => signOut() };
  }, [isLoaded, isSignedIn, businessId, getToken, signOut]);
  return <SessionProvider value={{ session, SignIn: ClerkSignIn }}>{children}</SessionProvider>;
}

export function ClerkSession({ publishableKey, children }: { publishableKey: string; children: ReactNode }) {
  return (
    <ClerkProvider publishableKey={publishableKey} afterSignOutUrl="/">
      <Bridge>{children}</Bridge>
    </ClerkProvider>
  );
}
