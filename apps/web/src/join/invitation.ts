/**
 * A handyman's invitation, from the link Ben sent him (`/join/<token>`) to his login being his.
 *
 * The token is remembered on this device while he signs up or signs in at the provider, which may
 * take him away from the link and back to the app's front page. Once he is signed in, the app hands
 * it to the API with his session (`INVITATION_CLAIM_PATH`), which binds his login to the invitation
 * and says which business he is in. The token is the invitation; the session says whose login.
 */
import { INVITATION_CLAIM_PATH, InvitationClaimView, INVITATION_TOKEN_PATTERN } from '@handy-os/contracts';

const KEY = 'handy.invitation';

/** The invitation this device is holding for its next sign-in, or null. */
export function pendingInvitation(): string | null {
  try {
    const token = window.localStorage.getItem(KEY);
    return token && INVITATION_TOKEN_PATTERN.test(token) ? token : null;
  } catch {
    return null;
  }
}

/** Hold an invitation for the next sign-in on this device. */
export function rememberInvitation(token: string): void {
  try {
    window.localStorage.setItem(KEY, token);
  } catch {
    // A browser that keeps nothing still claims it now, from the link it is on.
  }
}

export function forgetInvitation(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // Nothing was kept.
  }
}

/** What claiming came to: his business, refused (it cannot be used), or not reached. */
export type ClaimResult = { outcome: 'claimed'; businessId: string } | { outcome: 'refused' | 'failed' };

export async function claimInvitation({
  token,
  getToken,
  baseUrl = '',
  fetch: request = fetch,
}: {
  token: string;
  getToken: () => Promise<string | null>;
  baseUrl?: string;
  fetch?: typeof fetch;
}): Promise<ClaimResult> {
  const credential = await getToken().catch(() => null);
  if (!credential) return { outcome: 'failed' };
  let response: Response;
  try {
    response = await request(`${baseUrl}${INVITATION_CLAIM_PATH}`, {
      method: 'POST',
      body: JSON.stringify({ token }),
      headers: {
        authorization: `Bearer ${credential}`,
        accept: 'application/json',
        'content-type': 'application/json',
      },
    });
  } catch {
    return { outcome: 'failed' };
  }
  if (response.status === 409 || response.status === 400) return { outcome: 'refused' };
  if (!response.ok) return { outcome: 'failed' };
  const answer = InvitationClaimView.safeParse(await response.json().catch(() => null));
  return answer.success ? { outcome: 'claimed', businessId: answer.data.businessId } : { outcome: 'failed' };
}
