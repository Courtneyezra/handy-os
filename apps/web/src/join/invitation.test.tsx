// @vitest-environment jsdom
/**
 * A handyman's invitation link: he opens it on his phone, signs in, and the app claims it with his
 * session before anything else, then takes him to his work. A link that cannot be used says so.
 */
import { BUSINESS_HEADER, INVITATION_CLAIM_PATH } from '@handy-os/contracts';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeSignedIn } from '../session/fake';
import { BUSINESS_ID, meAs } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';
import { pendingInvitation } from './invitation';

const TOKEN = 'A'.repeat(22) + 'b'.repeat(22);
const CLAIM = `POST ${INVITATION_CLAIM_PATH}`;
const handyman = {
  ...answer('me', meAs('contractor', 'Casey Example')),
  ...answer('handymanWork', { offers: [], toApprove: [], quoted: [], booked: [] }),
  ...answer('feed', { posts: [], next: null }),
};

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

describe('his invitation link', () => {
  it('is held on the device while he signs in', () => {
    renderApp({ session: { status: 'signed_out' }, at: `/join/${TOKEN}` });
    expect(screen.getByText('Sign in with the fake provider')).toBeInTheDocument();
    expect(pendingInvitation()).toBe(TOKEN);
  });

  it('is claimed with his session once he is signed in, and lands him on the Feed', async () => {
    const remember = vi.fn(async () => {});
    const { calls, path } = renderApp({
      session: fakeSignedIn({ businessId: null, rememberBusiness: remember }),
      at: `/join/${TOKEN}`,
      answers: { ...handyman, [CLAIM]: { businessId: BUSINESS_ID } },
    });
    expect(await screen.findByText('Nothing in the Feed yet')).toBeInTheDocument();
    expect(path()).toBe('/feed');
    const [claim, ...rest] = calls;
    expect(claim).toEqual(
      expect.objectContaining({ path: INVITATION_CLAIM_PATH, method: 'POST', body: { token: TOKEN } }),
    );
    expect(claim!.headers.authorization).toBe('Bearer fake-token');
    expect(claim!.headers[BUSINESS_HEADER]).toBeUndefined();
    // From then on he acts in the business the invitation named.
    expect(rest[0]!.headers[BUSINESS_HEADER]).toBe(BUSINESS_ID);
    expect(remember).toHaveBeenCalledWith(BUSINESS_ID);
    expect(pendingInvitation()).toBeNull();
  });

  it('is claimed after the provider has brought him back to the front page', async () => {
    localStorage.setItem('handy.invitation', TOKEN);
    const { calls } = renderApp({ at: '/', answers: { ...handyman, [CLAIM]: { businessId: BUSINESS_ID } } });
    expect(await screen.findByText('Nothing in the Feed yet')).toBeInTheDocument();
    expect(calls[0]!.path).toBe(INVITATION_CLAIM_PATH);
  });

  it('says when it cannot be used, and forgets it', async () => {
    const { calls } = renderApp({
      at: `/join/${TOKEN}`,
      answers: { ...handyman, [CLAIM]: refusal(409, 'invitation_refused') },
    });
    expect(await screen.findByRole('heading', { name: "This invitation can't be used" })).toBeInTheDocument();
    expect(screen.getByText(/Ask Ben to send you a new one/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(calls.map((call) => call.path)).toEqual([INVITATION_CLAIM_PATH]);
    expect(pendingInvitation()).toBeNull();
  });

  it('offers to try again when the claim did not reach Handy, and keeps the invitation', async () => {
    const answers: Record<string, unknown> = { ...handyman, [CLAIM]: refusal(503, 'unavailable') };
    renderApp({ at: `/join/${TOKEN}`, answers });
    expect(
      await screen.findByRole('heading', { name: 'Your invitation could not be accepted just now' }),
    ).toBeInTheDocument();
    expect(pendingInvitation()).toBe(TOKEN);
    answers[CLAIM] = { businessId: BUSINESS_ID };
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Nothing in the Feed yet')).toBeInTheDocument();
  });

  it('is not a join link when the token is not one', () => {
    renderApp({ session: { status: 'signed_out' }, at: '/join/not-a-token' });
    expect(pendingInvitation()).toBeNull();
  });
});
