/**
 * The customer's own number, for the desk: tap to ring it from this phone, or copy it. It reaches
 * the screen only for staff who may see it; a handyman's screens never carry it.
 */
import { useState } from 'react';
import { Button } from '@handy-os/ui';
import { phoneWords } from './DeskHandymen';

export function CustomerPhone({ phone }: { phone: string }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const copy = () => {
    if (!navigator.clipboard) return setCopied('no');
    navigator.clipboard.writeText(phone).then(
      () => setCopied('yes'),
      () => setCopied('no'),
    );
  };
  return (
    <div className="hs-row" style={{ alignItems: 'center' }}>
      <a className="hs-tap" href={`tel:${phone}`} aria-label={`Ring the customer on ${phoneWords(phone)}`}>
        {phoneWords(phone)}
      </a>
      <Button variant="ghost" size="sm" block={false} onClick={copy}>
        {copied === 'yes' ? 'Copied' : copied === 'no' ? 'Not copied' : 'Copy'}
      </Button>
    </div>
  );
}
