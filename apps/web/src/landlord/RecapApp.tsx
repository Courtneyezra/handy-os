import { LANDLORD_RECAP_API_PATH, LandlordRecapView } from '@handy-os/contracts';
import { Body, Button, Card, Screen, TopBar } from '@handy-os/ui';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { VisitNote } from '../analytics/VisitNote';
import { PrivacyLink } from '../privacy/PrivacyLink';
import { RecapStories } from './RecapStories';

class Gone extends Error {}

function Frame({ children }: { children: ReactNode }) {
  return (
    <Screen surface="customer" layout="column" style={{ minHeight: '100dvh' }}>
      <TopBar surface="customer" logo title="Your year in review" />
      <Body className="hs-report">
        {children}
        <PrivacyLink />
        <VisitNote />
      </Body>
    </Screen>
  );
}

function Recap({ token, api }: { token: string; api?: { baseUrl?: string; fetch?: typeof fetch } }) {
  const recap = useQuery({
    queryKey: ['landlordRecap', token],
    queryFn: async () => {
      const response = await (api?.fetch ?? fetch)(
        `${api?.baseUrl ?? ''}${LANDLORD_RECAP_API_PATH}/${token}`,
        { headers: { accept: 'application/json' } },
      );
      if (response.status === 404) throw new Gone();
      if (!response.ok) throw new Error(`the recap answered ${response.status}`);
      return LandlordRecapView.parse(await response.json());
    },
  });
  if (recap.isPending)
    return (
      <Frame>
        <p role="status">Opening your year in review</p>
      </Frame>
    );
  if (recap.isError) {
    const gone = recap.error instanceof Gone;
    return (
      <Frame>
        <Card className="hs-stack">
          <h1>{gone ? 'This link has run out' : 'We could not open this page'}</h1>
          <p>{gone ? 'Ask us for a new one.' : 'Check your connection and try again.'}</p>
          {!gone && (
            <Button variant="navy" onClick={() => void recap.refetch()}>
              Try again
            </Button>
          )}
        </Card>
      </Frame>
    );
  }
  return (
    <Frame>
      <RecapStories view={recap.data} />
      <p>
        <a href="/my-homes/plan">Sign in to see payments or leave your plan</a>
      </p>
    </Frame>
  );
}

export function RecapApp(props: { token: string; api?: { baseUrl?: string; fetch?: typeof fetch } }) {
  const [queries] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <QueryClientProvider client={queries}>
      <Recap {...props} />
    </QueryClientProvider>
  );
}
