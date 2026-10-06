// @vitest-environment jsdom
/** The session adapters that can be run without a provider: the development stand-in and no provider at all. */
import '@testing-library/jest-dom/vitest';
import { CLERK_METADATA_KEY, DEV_LOGINS_PATH } from '@handy-os/contracts';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { BUSINESS_ID } from '../test/fixtures';
import { businessOf } from './clerk';
import { DevSession } from './dev';
import { NoSession } from './none';
import { useSessionSeam } from './session';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

/** What the app does with the seam: the sign-in when signed out, and the session when signed in. */
function Probe() {
  const { session, SignIn } = useSessionSeam();
  if (session.status !== 'signed_in') return <SignIn />;
  return (
    <div>
      <p>business {session.businessId}</p>
      <button onClick={() => void session.getToken().then((token) => (document.title = String(token)))}>
        token
      </button>
      <button onClick={() => void session.signOut()}>leave</button>
    </div>
  );
}

const LOGINS = {
  logins: [
    { label: 'Handyman', credential: 'dev-handyman', businessId: BUSINESS_ID },
    { label: 'Ben (operations)', credential: 'dev-operator', businessId: BUSINESS_ID },
  ],
};
const devApi = (async (url: RequestInfo | URL) =>
  String(url) === DEV_LOGINS_PATH
    ? Response.json(LOGINS)
    : new Response(null, { status: 404 })) as typeof fetch;

describe('the development stand-in', () => {
  it('offers the development API’s logins, signs in as the one chosen, and signs out', async () => {
    render(
      <DevSession fetch={devApi}>
        <Probe />
      </DevSession>,
    );
    expect(await screen.findByRole('button', { name: 'Handyman' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Ben (operations)' }));
    expect(await screen.findByText(`business ${BUSINESS_ID}`)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'token' }));
    expect(document.title).toBe('dev-operator');
    await userEvent.click(screen.getByRole('button', { name: 'leave' }));
    expect(await screen.findByRole('button', { name: 'Handyman' })).toBeInTheDocument();
  });

  it('keeps the login across a reload of the tab, and drops one that is not a login', async () => {
    sessionStorage.setItem('handy.dev.login', JSON.stringify(LOGINS.logins[0]));
    const first = render(
      <DevSession fetch={devApi}>
        <Probe />
      </DevSession>,
    );
    expect(screen.getByText(`business ${BUSINESS_ID}`)).toBeInTheDocument();
    first.unmount();

    sessionStorage.setItem('handy.dev.login', '{"credential":"x"}');
    render(
      <DevSession fetch={devApi}>
        <Probe />
      </DevSession>,
    );
    expect(await screen.findByRole('button', { name: 'Handyman' })).toBeInTheDocument();
  });

  it('says the development API is not running when it cannot be reached', async () => {
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    render(
      <DevSession fetch={down}>
        <Probe />
      </DevSession>,
    );
    expect(
      await screen.findByRole('heading', { name: 'The development API is not running' }),
    ).toBeInTheDocument();
  });
});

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
