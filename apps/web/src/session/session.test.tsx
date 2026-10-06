// @vitest-environment jsdom
/** The session adapter with no provider at all, and the business a Clerk login names. */
import '@testing-library/jest-dom/vitest';
import { CLERK_METADATA_KEY } from '@handy-os/contracts';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BUSINESS_ID } from '../test/fixtures';
import { businessOf } from './clerk';
import { NoSession } from './none';
import { useSessionSeam } from './session';

afterEach(cleanup);

/** What the app does with the seam: the sign-in when signed out. */
function Probe() {
  const { session, SignIn } = useSessionSeam();
  return session.status === 'signed_in' ? <p>signed in</p> : <SignIn />;
}

describe('with no provider configured', () => {
  it('everyone is signed out, and the way in says nobody can sign in', () => {
    render(
      <NoSession>
        <Probe />
      </NoSession>,
    );
    expect(screen.getByRole('heading', { name: 'Sign-in is not set up' })).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('the business a Clerk login names', () => {
  it('is the one its invitation pointed at, and none for a login that carries no pointer', () => {
    expect(businessOf({ [CLERK_METADATA_KEY]: { businessId: BUSINESS_ID, loginId: BUSINESS_ID } })).toBe(
      BUSINESS_ID,
    );
    for (const none of [
      undefined,
      null,
      {},
      { [CLERK_METADATA_KEY]: null },
      { [CLERK_METADATA_KEY]: { businessId: 'handy-services' } },
      'x',
    ])
      expect(businessOf(none)).toBeNull();
  });
});
