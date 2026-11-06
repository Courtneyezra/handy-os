/**
 * The privacy notice as its own small app: no session, no shell. Anyone may read it, so the page
 * loads no login provider and asks for nothing.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { createPrivacyClient } from './api';
import { PrivacyPage } from './PrivacyPage';

export { isPrivacyPath } from './path';

export interface PrivacyAppProps {
  api?: { baseUrl?: string; fetch?: typeof fetch };
}

export function PrivacyApp({ api }: PrivacyAppProps) {
  const [queries] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  const client = useMemo(() => createPrivacyClient(api), [api]);
  return (
    <QueryClientProvider client={queries}>
      <PrivacyPage client={client} />
    </QueryClientProvider>
  );
}
