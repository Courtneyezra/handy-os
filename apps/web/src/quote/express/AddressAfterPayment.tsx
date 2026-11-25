/**
 * The service address, asked once the job is paid for (the founder's decision of 25 Nov 2026): the
 * paid page shows it while the API says the job still needs one (`serviceAddress.needed`), and
 * reads the page again once it is saved. Nothing about paying waits on it.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import type { QuoteClient } from '../api';
import '../tailwind.css';
import './express.css';
import { ADDRESS_FORM, AddressForm } from './AddressForm';

export function AddressAfterPayment({
  view,
  client,
  onSaved,
}: {
  view: QuotePageView;
  client: QuoteClient;
  /** The address is on record: read the page again. */
  onSaved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  if (saved || !view.serviceAddress?.needed || !client.serviceAddress) return null;
  return (
    <section className="ex" style={{ textAlign: 'left', display: 'grid', gap: 12 }} aria-label="Address">
      <AddressForm
        view={view}
        client={client}
        onBusy={setBusy}
        onSaved={() => {
          setSaved(true);
          onSaved();
        }}
      />
      <button type="submit" form={ADDRESS_FORM} className="ex-book" disabled={busy}>
        {busy ? 'Saving…' : 'Save address'}
        <ChevronRight size={20} strokeWidth={2.6} aria-hidden="true" />
      </button>
    </section>
  );
}
