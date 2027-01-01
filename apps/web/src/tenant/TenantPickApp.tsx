/**
 * The tenant's link: pick the weekday the repair at your home happens. The landlord paid and left the
 * day to you, so there is no price on this page. Nobody is signed in: the token in the address is the
 * credential.
 */
import {
  TENANT_PICK_API_PATH,
  TenantPickView,
  type DiarySlot,
  type TenantPickChoice,
} from '@handy-os/contracts';
import { Button, Card, CustomerPage } from '@handy-os/ui';
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { VisitNote } from '../analytics/VisitNote';
import { PrivacyLink } from '../privacy/PrivacyLink';

export interface TenantPickAppProps {
  token: string;
  api?: { baseUrl?: string; fetch?: typeof fetch };
}

class Gone extends Error {}
class Refused extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

const noon = (day: string) => new Date(`${day}T12:00:00Z`);
const DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});
const SLOT_WORDS: Record<DiarySlot, string> = {
  am: 'Morning',
  pm: 'Afternoon',
  full_day: 'All day',
  evening: 'Evening',
};
const dayWords = (day: string): string => DAY.format(noon(day));
const untilWords = (at: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date(at));

function Frame({ children }: { children: ReactNode }) {
  return (
    <CustomerPage>
      {children}
      <PrivacyLink />
      <VisitNote />
    </CustomerPage>
  );
}

function Pick({ token, api }: TenantPickAppProps) {
  const url = `${api?.baseUrl ?? ''}${TENANT_PICK_API_PATH}/${token}`;
  const call = (path: string, init?: RequestInit) => (api?.fetch ?? fetch)(`${url}${path}`, init);
  const queries = useQueryClient();
  const view = useQuery({
    queryKey: ['tenantPick', token],
    queryFn: async () => {
      const response = await call('', { headers: { accept: 'application/json' } });
      if (response.status === 404) throw new Gone();
      if (!response.ok) throw new Error(`the page answered ${response.status}`);
      return TenantPickView.parse(await response.json());
    },
  });
  const [chosen, setChosen] = useState<TenantPickChoice | null>(null);
  const pick = useMutation({
    mutationFn: async (choice: TenantPickChoice) => {
      const response = await call('/day', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(choice),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Refused(body.error ?? 'failed');
      }
      return TenantPickView.parse(await response.json());
    },
    onSuccess: (next) => {
      queries.setQueryData(['tenantPick', token], next);
      void view.refetch();
    },
    onError: () => {
      setChosen(null);
      void view.refetch();
    },
  });

  if (view.isPending)
    return (
      <Frame>
        <p role="status">Opening your page</p>
      </Frame>
    );
  if (view.isError) {
    const gone = view.error instanceof Gone;
    return (
      <Frame>
        <Card className="hs-stack">
          <h1>{gone ? 'This link has run out' : 'We could not open this page'}</h1>
          <p>{gone ? 'Ask us for a new one.' : 'Check your connection and try again.'}</p>
          {!gone && (
            <Button variant="navy" onClick={() => void view.refetch()}>
              Try again
            </Button>
          )}
        </Card>
      </Frame>
    );
  }
  const page = view.data;
  const standing = page.booked && (
    <p className="hs-cday">
      {dayWords(page.booked.day)}, {SLOT_WORDS[page.booked.slot].toLowerCase()}
    </p>
  );
  if (page.state !== 'open')
    return (
      <Frame>
        <Card className="hs-stack">
          <h1>{page.state === 'booked' ? 'Your day is booked' : 'Nothing to pick'}</h1>
          <p>{page.jobTitle}</p>
          {standing}
          <p>
            {page.state === 'booked'
              ? 'We will message you when the handyman sets off.'
              : 'This repair is no longer waiting for a day.'}
          </p>
        </Card>
      </Frame>
    );
  return (
    <Frame>
      <header className="hs-stack">
        <h1 className="hs-balance">Pick the day for your repair</h1>
        <p>{page.jobTitle}. Your landlord has paid, so there is nothing to pay. We have pencilled in:</p>
        {standing}
        <p>
          Choose a weekday below{page.pickBy ? ` by ${untilWords(page.pickBy)}` : ''}, or leave it as it is.
        </p>
      </header>
      {page.dates.length === 0 ? (
        <p>No other days are free just now. The day above stays as it is.</p>
      ) : (
        <ul aria-label="Days you can pick" className="hs-stack">
          {page.dates.map((date) => (
            <li key={date.day}>
              <Card className="hs-stack">
                <h2>{dayWords(date.day)}</h2>
                <div role="group" aria-label={dayWords(date.day)} className="hs-slots">
                  {date.slots.map((slot) => (
                    <button
                      key={slot}
                      type="button"
                      className="hs-slot"
                      aria-pressed={chosen?.day === date.day && chosen.slot === slot}
                      disabled={pick.isPending}
                      onClick={() => setChosen({ day: date.day, slot })}
                    >
                      {SLOT_WORDS[slot]}
                    </button>
                  ))}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
      {pick.isError && <p role="alert">That day could not be booked. Please choose another.</p>}
      {chosen && (
        <div className="hs-cfoot">
          <Button variant="hy" busy={pick.isPending} onClick={() => pick.mutate(chosen)}>
            {`Book ${dayWords(chosen.day)}, ${SLOT_WORDS[chosen.slot].toLowerCase()}`}
          </Button>
        </div>
      )}
    </Frame>
  );
}

export function TenantPickApp(props: TenantPickAppProps) {
  const [queries] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <QueryClientProvider client={queries}>
      <Pick {...props} />
    </QueryClientProvider>
  );
}
