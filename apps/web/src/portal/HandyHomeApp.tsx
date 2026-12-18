/**
 * Handy Home's own front door: a homeowner's private link, opened with no sign-in, then their page. The
 * link's token is swapped for Handy Home's own cookie and leaves the address bar; the same address
 * resumes the page on the cookie. It shares nothing with the landlords' private link or their Your
 * homes: a landlord's link is refused here, and this link is refused there.
 */
import { HANDY_HOME_PATH, type ApiResponse } from '@handy-os/contracts';
import { Button, Card } from '@handy-os/ui';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'wouter';
import { trackPage } from '../analytics/analytics';
import { createApiClient } from '../api/client';
import { ApiProvider, createQueryClient, routeKey } from '../api/hooks';
import { LandlordFrame, SendMyLink } from '../landlord/SendMyLink';
import { createHandyHomeLinkClient, HandyHomeLinkFailure, type HandyHomeLinkClient } from './api';
import { PortalApp } from './PortalApp';

export interface HandyHomeAppProps {
  /** The private link's token, when the page was opened on one. */
  token?: string;
  /** The page as that session has just read it. */
  held?: ApiResponse<'myPortal'>;
  api?: { baseUrl?: string; fetch?: typeof fetch };
}

type Shut = 'ended' | 'left';
const SHUT_TITLES: Record<Shut, string> = {
  ended: 'Your private page has closed',
  left: 'You have closed your private page',
};
const HOLDER = 'a Handy Home account';

function Session({ token, held, api, client }: HandyHomeAppProps & { client: HandyHomeLinkClient }) {
  const [location, navigate] = useLocation();
  const [shut, setShut] = useState<Shut | null>(null);
  const [queries] = useState(() => {
    const cache = createQueryClient();
    if (held) cache.setQueryData(routeKey('myPortal'), held);
    return cache;
  });
  const routes = useMemo(() => createApiClient({ ...api }), [api]);
  // Swapped once: asking again on a re-render or a return to the tab would find the same answer.
  const opened = useQuery({
    queryKey: ['handyHomeSession', token],
    queryFn: () => client.open(token!),
    enabled: !!token,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const open = !token || opened.isSuccess;
  useEffect(() => {
    // The token leaves the address bar and the history as soon as the cookie holds it.
    if (token && opened.isSuccess && location.startsWith(`${HANDY_HOME_PATH}/${token}`))
      navigate(HANDY_HOME_PATH, { replace: true });
  }, [token, opened.isSuccess, location, navigate]);
  useEffect(() => {
    if (location.startsWith(HANDY_HOME_PATH) && !token) trackPage(location);
  }, [location, token]);

  const signOut = () =>
    void client.close().then(() => {
      queries.clear();
      setShut('left');
    });

  if (shut) return <SendMyLink title={SHUT_TITLES[shut]} client={client} holder={HOLDER} />;
  if (opened.error instanceof HandyHomeLinkFailure && opened.error.status === 404)
    return <SendMyLink title="This link has run out" client={client} holder={HOLDER} />;
  if (opened.isError)
    return (
      <LandlordFrame>
        <Card className="hs-stack">
          <h1>We could not open this page</h1>
          <p>Check your connection and try again.</p>
          <Button variant="navy" onClick={() => void opened.refetch()}>
            Try again
          </Button>
        </Card>
      </LandlordFrame>
    );
  if (!open)
    return (
      <LandlordFrame>
        <p role="status">Opening Handy Home</p>
      </LandlordFrame>
    );
  return (
    <QueryClientProvider client={queries}>
      <ApiProvider value={routes}>
        <PortalApp onEnded={() => setShut('ended')} onSignOut={signOut} />
      </ApiProvider>
    </QueryClientProvider>
  );
}

const linkQueries = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

/** Handy Home with no session: the way in is a fresh private link, asked for by number. */
export function HandyHomeApp({ token, held, api }: HandyHomeAppProps) {
  const [queries] = useState(linkQueries);
  const client = useMemo(() => createHandyHomeLinkClient({ ...api }), [api]);
  return (
    <QueryClientProvider client={queries}>
      <Session token={token} held={held} api={api} client={client} />
    </QueryClientProvider>
  );
}

/** The no-session page for an address that holds neither a link nor a session. */
export function HandyHomeSignedOut({ api }: { api?: HandyHomeAppProps['api'] }) {
  const client = useMemo(() => createHandyHomeLinkClient({ ...api }), [api]);
  const [queries] = useState(linkQueries);
  return (
    <QueryClientProvider client={queries}>
      <SendMyLink title="Open Handy Home" client={client} holder={HOLDER} />
    </QueryClientProvider>
  );
}
