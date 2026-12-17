/**
 * A landlord's private link as its own small app: no login provider and no staff shell. The link's
 * token is swapped for a session cookie, the address drops the token, and Your homes opens on it.
 */
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { landlordPageOf, type ApiResponse } from '@handy-os/contracts';
import { Button, Card } from '@handy-os/ui';
import { useLocation } from 'wouter';
import { trackPage } from '../analytics/analytics';
import { createApiClient } from '../api/client';
import { ApiProvider, createQueryClient, routeKey } from '../api/hooks';
import { createLandlordLinkClient, LandlordLinkFailure, type LandlordLinkClient } from './api';
import { MyHomesApp } from './mine/MyHomesApp';
import { LandlordFrame, SendMyLink } from './SendMyLink';

export interface LandlordAppProps {
  /** From a link's address; absent when the browser already holds the link's session. */
  token?: string;
  /** The page as that session has just read it. */
  held?: ApiResponse<'myLandlord'>;
  api?: { baseUrl?: string; fetch?: typeof fetch };
}

type Shut = 'ended' | 'left';
const SHUT_TITLES: Record<Shut, string> = {
  ended: 'Your private page has closed',
  left: 'You have closed your private page',
};

function Session({ token, held, api, client }: LandlordAppProps & { client: LandlordLinkClient }) {
  const [location, navigate] = useLocation();
  const [shut, setShut] = useState<Shut | null>(null);
  const [queries] = useState(() => {
    const cache = createQueryClient();
    if (held) cache.setQueryData(routeKey('myLandlord'), held);
    return cache;
  });
  const routes = useMemo(() => createApiClient({ ...api }), [api]);
  // Swapped once: asking again on a re-render or a return to the tab would find the same answer.
  const opened = useQuery({
    queryKey: ['landlordSession', token],
    queryFn: () => client.open(token!),
    enabled: !!token,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const open = !token || opened.isSuccess;
  useEffect(() => {
    // The token leaves the address bar and the history as soon as the cookie holds it.
    if (token && opened.isSuccess && location.startsWith('/landlord/'))
      navigate(landlordPageOf(window.location.search), { replace: true });
  }, [token, opened.isSuccess, location, navigate]);
  useEffect(() => {
    if (location.startsWith('/my-homes')) trackPage(location);
  }, [location]);

  if (shut) return <SendMyLink title={SHUT_TITLES[shut]} client={client} />;
  if (opened.error instanceof LandlordLinkFailure && opened.error.status === 404)
    return <SendMyLink title="This link has run out" client={client} />;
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
        <p role="status">Opening your homes</p>
      </LandlordFrame>
    );
  return (
    <QueryClientProvider client={queries}>
      <ApiProvider value={routes}>
        <MyHomesApp
          privatePage
          onEnded={() => setShut('ended')}
          onSignOut={() =>
            void client.close().then(() => {
              queries.clear();
              setShut('left');
            })
          }
        />
      </ApiProvider>
    </QueryClientProvider>
  );
}

const useLinkClient = (api: LandlordAppProps['api']) =>
  useMemo(() => createLandlordLinkClient({ ...api }), [api]);

const linkQueries = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

export function LandlordApp({ token, held, api }: LandlordAppProps) {
  const [queries] = useState(linkQueries);
  const client = useLinkClient(api);
  return (
    <QueryClientProvider client={queries}>
      <Session token={token} held={held} api={api} client={client} />
    </QueryClientProvider>
  );
}

/** Your homes for a browser with no session of either kind. */
export function SignedOutHomes({ api, onSignIn }: Pick<LandlordAppProps, 'api'> & { onSignIn: () => void }) {
  const [queries] = useState(linkQueries);
  const client = useLinkClient(api);
  return (
    <QueryClientProvider client={queries}>
      <SendMyLink title="Your homes" client={client} onSignIn={onSignIn} />
    </QueryClientProvider>
  );
}
