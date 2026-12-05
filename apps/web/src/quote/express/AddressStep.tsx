/**
 * The first thing left once she has paid for a job with only a postcode (`serviceAddress.needed` on
 * an accepted quote): where it is. On the booked screens it sits under "You're booked"; on the paid
 * booking page, which her link reopens, it comes above the confirmation card.
 *
 * A wallet payment's billing address is offered as one suggestion, saved only on her tap: a
 * landlord's card address is not where the job is. One outside the quoted area is not offered at
 * all, so a tap can never be refused for it.
 */
import { QuoteServiceAddressRequest, type QuotePageView } from '@handy-os/contracts';
import { parsePostcode } from '@handy-os/domain';
import { Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import { QuoteFailure, type QuoteClient } from '../api';
import { REFUSALS } from '../QuoteCard';
import '../tailwind.css';
import { AddressForm } from './AddressForm';
import './express.css';
import { trackFailure, type Track } from './track';
import type { WalletBillingAddress } from './wallet';

const COULD_NOT_SAVE = 'We could not save your address. Please try again.';
const WALLET_NAMES = { apple: 'Apple Pay', google: 'Google Pay' } as const;

/** The wallet's address as it would be saved, or null when it cannot be this job's. */
function suggested(billing: WalletBillingAddress | undefined, held: string | null) {
  if (!billing) return null;
  const { wallet, ...address } = billing;
  const parsed = QuoteServiceAddressRequest.safeParse(address);
  const postcode = parsePostcode(address.postcode);
  if (!parsed.success || !postcode) return null;
  const quoted = held ? parsePostcode(held) : null;
  if (quoted && quoted.district !== postcode.district) return null;
  return { wallet, address: parsed.data };
}

export function AddressStep({
  view,
  client,
  track,
  suggestion,
  onSaved,
}: {
  view: QuotePageView;
  client: QuoteClient;
  track: Track;
  suggestion?: WalletBillingAddress | undefined;
  /** The address is on record: the page reads itself again. */
  onSaved: () => void;
}) {
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const needed = view.state === 'accepted' && view.serviceAddress?.needed === true;
  const asking = needed && !saved && Boolean(client.serviceAddress);
  useEffect(() => {
    if (asking) track({ name: 'address_asked' });
  }, [asking, track]);
  const done = () => {
    setSaved(true);
    onSaved();
  };

  if (saved)
    return (
      <div className="ex ex-address-step">
        <p className="ex-address-saved" role="status">
          <Check size={18} strokeWidth={3} aria-hidden="true" />
          Thanks, we have your address.
        </p>
      </div>
    );
  if (!asking) return null;

  const offer = suggested(suggestion, view.serviceAddress?.postcode ?? null);
  const use = async () => {
    if (!offer || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await client.serviceAddress!(offer.address);
      track({ name: 'address_saved' });
      done();
    } catch (error) {
      trackFailure(track, 'address', error);
      setProblem(REFUSALS[error instanceof QuoteFailure ? error.code : ''] ?? COULD_NOT_SAVE);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ex ex-address-step">
      {offer && (
        <div className="ex-address-offer">
          <span>
            <b>Use the address from {WALLET_NAMES[offer.wallet]}</b>
            <span>
              {[offer.address.line1, offer.address.line2, offer.address.town, offer.address.postcode]
                .filter(Boolean)
                .join(', ')}
            </span>
          </span>
          <button type="button" disabled={busy} onClick={() => void use()}>
            {busy ? 'Saving…' : 'Use'}
          </button>
        </div>
      )}
      {problem && (
        <p className="ex-bar-alert" role="alert">
          {problem}
        </p>
      )}
      <AddressForm
        view={view}
        client={client}
        track={track}
        heading="One thing left: where’s the job?"
        next=""
        ownButton
        onBusy={setBusy}
        onSaved={done}
      />
    </div>
  );
}
