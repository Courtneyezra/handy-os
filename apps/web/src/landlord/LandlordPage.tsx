/**
 * The form behind a landlord's link: the homes they have given Handy, the day of each home's visit,
 * and the two ways to add more.
 * Taking a tenant off is Ben's, so the page only says to ask.
 */
import type { LandlordFormView } from '@handy-os/contracts';
import { Body, Button, Card, Screen, TopBar } from '@handy-os/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { PrivacyLink } from '../privacy/PrivacyLink';
import { LandlordFormFailure, type LandlordFormClient } from './api';
import { AddHomeForm, PasteHomesForm, refusalWords } from './HomeForms';
import { Onboarding } from './Onboarding';
import { HomeVisitBooking } from './HomeVisitBooking';

const NOT_SAVED = 'That was not saved. Check your connection and try again.';
const wordsFor = (error: unknown) =>
  error instanceof LandlordFormFailure
    ? error.status === 404
      ? 'This link has run out. Ask us for a new one.'
      : error.code === 'day_taken'
        ? 'That day has just been taken. Pick another.'
        : refusalWords(error.code, NOT_SAVED)
    : NOT_SAVED;

function Frame({ children }: { children: ReactNode }) {
  return (
    <Screen surface="customer" layout="column" style={{ minHeight: '100dvh' }}>
      <TopBar surface="customer" logo title="Your homes" />
      <Body className="hs-landlord">
        {children}
        <PrivacyLink />
      </Body>
    </Screen>
  );
}

function Homes({ view, client }: { view: LandlordFormView; client: LandlordFormClient }) {
  const queries = useQueryClient();
  // One at a time: a day booked for one home changes the days left for the others.
  const book = useMutation({
    mutationFn: client.bookVisit,
    onSettled: () => queries.invalidateQueries({ queryKey: ['landlordForm'] }),
  });
  if (!view.homes.length) return null;
  return (
    <ul aria-label="Homes you have added" className="hs-stack">
      {view.homes.map((home) => (
        <li key={home.propertyId}>
          <Card className="hs-stack">
            <b>{home.address}</b>
            {home.ownerName && <p className="hs-tiny">Owner: {home.ownerName}</p>}
            {home.tenants.length ? (
              home.tenants.map((tenant, index) => (
                <p key={index} className="hs-tiny">
                  {tenant.name}
                  {tenant.mobileEnding && `, phone ending ${tenant.mobileEnding}`}
                </p>
              ))
            ) : (
              <p className="hs-tiny hs-mut">No tenant yet</p>
            )}
            {home.visit && (
              <HomeVisitBooking
                visit={home.visit}
                address={home.address}
                pending={book.isPending && book.variables?.visitId === home.visit.visitId}
                said={
                  book.isError && book.variables?.visitId === home.visit.visitId ? wordsFor(book.error) : null
                }
                onPick={(day) => book.mutate({ visitId: home.visit!.visitId, ...day })}
              />
            )}
          </Card>
        </li>
      ))}
    </ul>
  );
}

export function LandlordPage({ client }: { client: LandlordFormClient }) {
  const queries = useQueryClient();
  const form = useQuery({ queryKey: ['landlordForm'], queryFn: () => client.read() });
  const reread = () => queries.invalidateQueries({ queryKey: ['landlordForm'] });
  const home = useMutation({ mutationFn: client.addHome, onSuccess: reread });
  // A landlord with no homes starts in the slides; one who has finished them, or has homes, sees the page.
  const [slides, setSlides] = useState<'unknown' | 'on' | 'off'>('unknown');
  const list = useMutation({ mutationFn: client.addList, onSuccess: reread });

  if (form.isPending)
    return (
      <Frame>
        <p role="status">Opening your homes</p>
      </Frame>
    );
  if (form.isError) {
    const gone = form.error instanceof LandlordFormFailure && form.error.status === 404;
    return (
      <Frame>
        <Card className="hs-stack">
          <h1>{gone ? 'This link has run out' : 'We could not open this page'}</h1>
          <p>{gone ? 'Ask us for a new one.' : 'Check your connection and try again.'}</p>
          {!gone && (
            <Button variant="navy" onClick={() => void form.refetch()}>
              Try again
            </Button>
          )}
        </Card>
      </Frame>
    );
  }

  const view = form.data;
  const manager = view.kind === 'manager';
  // Decided once, on the first read: saving the first home must not take the slides away mid-way.
  if (slides === 'unknown') setSlides(view.homes.length === 0 ? 'on' : 'off');
  const onboarding = slides === 'on' || (slides === 'unknown' && view.homes.length === 0);
  if (onboarding)
    return (
      <Frame>
        <Onboarding
          view={view}
          save={(request) =>
            home.mutateAsync(request).then(
              () => ({ saved: true as const }),
              (error: unknown) => ({ saved: false as const, said: wordsFor(error) }),
            )
          }
          onFinish={() => setSlides('off')}
        />
      </Frame>
    );
  return (
    <Frame>
      <header className="hs-stack">
        <h1>Hello {view.name}</h1>
        <p>
          Add each home you look after and who rents it. {view.business} sends each tenant a welcome message,
          and they come to us when something needs fixing. We visit each home twice a year to check it room by
          room.
        </p>
      </header>
      <Homes view={view} client={client} />
      <Card className="hs-stack">
        <h2>Add a home</h2>
        <AddHomeForm
          manager={manager}
          primary="hy"
          secondary="line"
          pending={home.isPending}
          onSave={(request) =>
            home.mutateAsync(request).then(
              () => ({ saved: true, said: 'Home saved.' }),
              (error: unknown) => ({ saved: false, said: wordsFor(error) }),
            )
          }
        />
      </Card>
      <Card className="hs-stack">
        <h2>Or paste a list</h2>
        <PasteHomesForm
          manager={manager}
          primary="navy"
          pending={list.isPending}
          onSave={(text) => list.mutateAsync(text).catch(wordsFor)}
        />
      </Card>
      <p className="hs-tiny hs-mut">If a tenant moves out, tell us and we will take them off.</p>
    </Frame>
  );
}
