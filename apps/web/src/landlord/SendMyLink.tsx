/**
 * Your homes with no session: why it is shut, and the way back in, a fresh private link to the number
 * on record. The words after sending are the same for any number, so they say nothing about whose it is.
 */
import { Button, Card, CustomerPage } from '@handy-os/ui';
import { useMutation } from '@tanstack/react-query';
import { useId, useState, type ReactNode } from 'react';
import { PrivacyLink } from '../privacy/PrivacyLink';
import type { LandlordLinkClient } from './api';

export function LandlordFrame({ children }: { children: ReactNode }) {
  return (
    <CustomerPage>
      {children}
      <PrivacyLink />
    </CustomerPage>
  );
}

// Both private-link clients (landlords', Handy Home's) fail with an error that carries the API's code.
const wordsFor = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === 'phone_unread'
    ? 'That does not read as a mobile number. Check it and try again.'
    : 'That was not sent. Check your connection and try again.';

export function SendMyLink({
  title,
  client,
  holder = 'a landlord',
  onSignIn,
}: {
  title: string;
  client: Pick<LandlordLinkClient, 'sendLink'>;
  /** Who the number is held for, in the words after sending. A landlord's page by default. */
  holder?: string;
  /** For a landlord who has a sign-in; not offered where there is none to give. */
  onSignIn?: () => void;
}) {
  const [mobile, setMobile] = useState('');
  const send = useMutation({ mutationFn: client.sendLink });
  const field = useId();
  return (
    <LandlordFrame>
      <Card className="hs-stack">
        <h1>{title}</h1>
        {send.isSuccess ? (
          <p role="status">
            If that is the number we hold for {holder}, a private link is on its way to it. We send one at
            most once an hour.
          </p>
        ) : (
          <form
            aria-label="Send me my private link"
            className="hs-stack"
            onSubmit={(event) => {
              event.preventDefault();
              if (mobile.trim()) send.mutate(mobile.trim());
            }}
          >
            <p>Give the mobile number we have for you and we will send your private link to it.</p>
            <label htmlFor={field}>Mobile</label>
            <input
              id={field}
              className="hs-field"
              type="tel"
              autoComplete="tel"
              required
              maxLength={40}
              value={mobile}
              onChange={(event) => setMobile(event.target.value)}
            />
            {send.isError && <p role="alert">{wordsFor(send.error)}</p>}
            <Button type="submit" variant="hy" disabled={send.isPending}>
              Send me my private link
            </Button>
          </form>
        )}
      </Card>
      {onSignIn && (
        <Button variant="ghost" onClick={onSignIn}>
          Sign in instead
        </Button>
      )}
    </LandlordFrame>
  );
}
