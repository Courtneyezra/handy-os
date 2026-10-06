/**
 * The development stand-in: sign in as one of the invented people the development API offers
 * (`apps/api/src/dev-app.ts`). It is only ever loaded by the development server (`chooseSession`),
 * and the logins it lists exist only in that API's in-memory database.
 */
import { DEV_LOGINS_PATH, DevLogins } from '@handy-os/contracts';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Brand } from '../ui/brand';
import { Button } from '../ui/button';
import { Eyebrow } from '../ui/text';
import { Notice } from '../ui/states';
import { SessionProvider, type Session } from './session';

type Login = DevLogins['logins'][number];
const KEPT = 'handy.dev.login';

function kept(): Login | null {
  try {
    const parsed = DevLogins.shape.logins.element.safeParse(
      JSON.parse(sessionStorage.getItem(KEPT) ?? 'null'),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function DevSession({
  children,
  fetch: request = fetch,
}: {
  children: ReactNode;
  fetch?: typeof fetch;
}) {
  const [login, setLogin] = useState<Login | null>(kept);

  const choose = useCallback((next: Login | null) => {
    if (next) sessionStorage.setItem(KEPT, JSON.stringify(next));
    else sessionStorage.removeItem(KEPT);
    setLogin(next);
  }, []);

  const session = useMemo<Session>(
    () =>
      login
        ? {
            status: 'signed_in',
            businessId: login.businessId,
            getToken: async () => login.credential,
            signOut: async () => choose(null),
          }
        : { status: 'signed_out' },
    [login, choose],
  );

  const SignIn = useMemo(
    () =>
      function DevSignIn() {
        const [logins, setLogins] = useState<Login[] | null>(null);
        const [failed, setFailed] = useState(false);
        useEffect(() => {
          let current = true;
          request(DEV_LOGINS_PATH)
            .then(async (response) => DevLogins.parse(await response.json()).logins)
            .then((found) => current && setLogins(found))
            .catch(() => current && setFailed(true));
          return () => {
            current = false;
          };
        }, []);

        if (failed)
          return (
            <Notice title="The development API is not running">
              Start it with <code>pnpm --filter @handy-os/api dev</code>, then reload.
            </Notice>
          );
        return (
          <main className="flex min-h-dvh flex-col items-center justify-center gap-8 p-6">
            <Brand />
            <div className="flex w-full max-w-xs flex-col gap-3">
              <Eyebrow>Development sign-in</Eyebrow>
              {(logins ?? []).map((option) => (
                <Button key={option.credential} onClick={() => choose(option)}>
                  {option.label}
                </Button>
              ))}
              <p className="text-xs text-slate-400">Invented people, in a database that lives in memory.</p>
            </div>
          </main>
        );
      },
    [choose, request],
  );

  return <SessionProvider value={{ session, SignIn }}>{children}</SessionProvider>;
}
