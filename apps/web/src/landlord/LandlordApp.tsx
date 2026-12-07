/**
 * The landlord's form as its own small app: no session, no shell. The link's token says whose it is,
 * so the page loads no login provider.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { createLandlordFormClient } from './api';
import { LandlordPage } from './LandlordPage';

export interface LandlordAppProps {
  token: string;
  api?: { baseUrl?: string; fetch?: typeof fetch };
}

export function LandlordApp({ token, api }: LandlordAppProps) {
  const [queries] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  const client = useMemo(() => createLandlordFormClient({ token, ...api }), [token, api]);
  return (
    <QueryClientProvider client={queries}>
      <LandlordPage client={client} />
    </QueryClientProvider>
  );
}
