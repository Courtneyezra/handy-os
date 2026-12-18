/**
 * The Clerk adapter: the hosted login behind the session seam.
 *
 * Clerk shows the sign-in and proves who signed in; it is asked nothing else. Logins are by
 * invitation: the sign-in offers no way to sign up, and the sign-up is shown only to someone
 * arriving with an invitation, a Clerk ticket or Handy's own link (`/join/<token>`, held on the
 * device by `../join/invitation`). Either way a Clerk user the business did not invite is nobody to
 * the API, which is what holds the rule; this only keeps the door from looking open.
 */
import { ClerkProvider, SignIn, SignUp, useAuth, useUser } from '@clerk/react';
import { CLERK_METADATA_KEY, isUuid } from '@handy-os/contracts';
import { Screen, Wordmark } from '@handy-os/ui';
import { useMemo, type ReactNode } from 'react';
import { pendingInvitation } from '../join/invitation';
import { SessionProvider, type Session } from './session';

/** The parameter Clerk puts on the link in an invitation. */
const TICKET = '__clerk_ticket';

/**
 * The business an invited login belongs to: the pointer its invitation carried, which Clerk copied
 * onto the user (`clerkInvitationMetadata` in @handy-os/identity), or the one the app kept after
 * claiming Handy's own invitation link. A claim, checked by the API.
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
  const ticket = new URLSearchParams(window.location.search).has(TICKET);
  const invited = pendingInvitation() !== null;
  return (
    <Screen surface="internal" style={{ minHeight: '100dvh' }}>
      <div className="hs-body hs-stack">
        <Wordmark />
        {invited && (
          <p>Sign in with the email address or phone number your invitation was sent to, to accept it.</p>
        )}
        {ticket || invited ? <SignUp routing="hash" /> : <SignIn routing="hash" withSignUp={false} />}
      </div>
    </Screen>
  );
}

function Bridge({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, getToken, signOut } = useAuth();
  const { user } = useUser();
  // The business the person last accepted an invitation to comes first: someone invited to a second
  // business must not fall back to the one their account was first made for on every reload.
  const businessId = businessOf(user?.unsafeMetadata) ?? businessOf(user?.publicMetadata);
  const session = useMemo<Session>(() => {
    if (!isLoaded) return { status: 'loading' };
    if (!isSignedIn) return { status: 'signed_out' };
    return {
      status: 'signed_in',
      businessId,
      getToken: () => getToken(),
      signOut: () => signOut(),
      // Clerk's public metadata is written only by its backend; the business a claimed link named
      // is kept where the signed-in user may write it. It is a claim either way.
      rememberBusiness: async (claimed) => {
        if (!user) return;
        await user.update({
          unsafeMetadata: { ...user.unsafeMetadata, [CLERK_METADATA_KEY]: { businessId: claimed } },
        });
      },
    };
  }, [isLoaded, isSignedIn, businessId, getToken, signOut, user]);
  return <SessionProvider value={{ session, SignIn: ClerkSignIn }}>{children}</SessionProvider>;
}

export function ClerkSession({ publishableKey, children }: { publishableKey: string; children: ReactNode }) {
  return (
    <ClerkProvider publishableKey={publishableKey} afterSignOutUrl="/">
      <Bridge>{children}</Bridge>
    </ClerkProvider>
  );
}
