/**
 * The web form as its own small app: no session, no shell. The business id in the address says
 * which business the enquiry joins. `?again=<job>` comes from a completed job's "Book again", when
 * the business has no WhatsApp number: the message starts with the same words the WhatsApp link writes.
 */
import { bookAgainMessage, isUuid } from '@handy-os/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { createEnquiryClient } from './api';
import { EnquiryPage } from './EnquirePage';

/** The business in an enquiry form's address, or null when the address is not that form. */
export function enquiryBusinessIdOf(pathname: string): string | null {
  const id = /^\/enquire\/([^/]+)\/?$/.exec(pathname)?.[1] ?? null;
  return id && isUuid(id) ? id : null;
}

export interface EnquireAppProps {
  businessId: string;
  /** The address's query string. */
  search?: string;
  api?: { baseUrl?: string; fetch?: typeof fetch };
}

export function EnquireApp({ businessId, search = '', api }: EnquireAppProps) {
  const again = new URLSearchParams(search).get('again');
  const [queries] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  const client = useMemo(() => createEnquiryClient({ businessId, ...api }), [businessId, api]);
  return (
    <QueryClientProvider client={queries}>
      <EnquiryPage
        client={client}
        {...(again && isUuid(again) ? { message: bookAgainMessage(again, null) } : {})}
      />
    </QueryClientProvider>
  );
}
