/**
 * A material that is not on the price list: what it is, how many, what he paid, and a photo of the
 * receipt. The photo is uploaded by the screen that adds it. What he paid is paid back once Ben
 * checks the receipt; it is never shown back as a price.
 *
 * At quote time he has usually not bought it yet (`proof="price_photo"`): the photo is of the shelf
 * price or the web page, the price he keys is the one it shows, Ben checks the photo, and the receipt
 * is owed once he buys it.
 */
import { Button } from '@handy-os/ui';
import { useState } from 'react';

/** A refusal whose words are for him, shown as they are. */
export class ReceiptRefusal extends Error {}

export interface NewReceipt {
  name: string;
  quantity: number;
  receiptUnitPence: number;
  file: File;
}

/** What the photo is of: a receipt for what he bought, or the shelf or web price of what he will buy. */
export type MaterialProof = 'receipt' | 'price_photo';

const PROOF_WORDS: Record<
  MaterialProof,
  { intro: string; short: string; price: string; photo: string; missing: string; add: string; failed: string }
> = {
  receipt: {
    intro: 'Add what you bought with a photo of the receipt. It is paid back once Ben checks the receipt.',
    short: 'Add what you bought with a photo of the receipt. It is paid back once Ben checks it.',
    price: 'What you paid for each, in pounds',
    photo: 'Receipt photo',
    missing: 'Add a photo of the receipt.',
    add: 'Add the receipt',
    failed: 'That receipt was not added. Try again.',
  },
  price_photo: {
    intro:
      'Add it with a photo of the shelf price or the web page, and the price it shows. Ben checks the photo; keep the receipt when you buy it.',
    short:
      'Add it with a photo of the shelf price or the web page, and the price it shows. Ben checks the photo; the receipt is owed once you buy it.',
    price: 'Price each, as the photo shows, in pounds',
    photo: 'Shelf price or web page photo',
    missing: 'Add a photo of the shelf price or the web page.',
    add: 'Add it',
    failed: 'That was not added. Try again.',
  },
};

/** One material as the quote edit takes it: a price-list code, or a receipt already stored on the job. */
export function materialRequest(material: {
  skuCode: string | null;
  name: string;
  quantity: number;
  receiptDocumentId?: string;
  receiptUnitPence?: number;
}): Record<string, unknown> {
  if (material.receiptDocumentId && material.receiptUnitPence) {
    return {
      name: material.name,
      quantity: material.quantity,
      receiptUnitPence: material.receiptUnitPence,
      receiptDocumentId: material.receiptDocumentId,
    };
  }
  return { skuCode: material.skuCode, quantity: material.quantity };
}

function poundsToPence(text: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const pence = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  if (!Number.isInteger(pence) || pence < 1 || pence > 100_000_000) return null;
  return pence;
}

export function ReceiptForm({
  onAdd,
  intro = true,
  proof = 'receipt',
}: {
  onAdd: (receipt: NewReceipt) => Promise<void> | void;
  /** Say what this is for. A screen that already says it, in a heading above, turns this off. */
  intro?: boolean;
  /** What the photo is of. A quote takes a shelf or web price photo, before anything is bought. */
  proof?: MaterialProof;
}) {
  const words = PROOF_WORDS[proof];
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [paid, setPaid] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const add = async () => {
    const qty = Number(quantity);
    const receiptUnitPence = poundsToPence(paid);
    if (!name.trim() || !Number.isInteger(qty) || qty < 1 || receiptUnitPence == null) {
      setError(
        proof === 'receipt'
          ? 'Give the material, how many, and what you paid.'
          : 'Give the material, how many, and the price the photo shows.',
      );
      return;
    }
    if (!file || !file.type.startsWith('image/')) {
      setError(words.missing);
      return;
    }
    setError(null);
    setBusy(true);
    try {
      try {
        await onAdd({
          name: name.trim(),
          quantity: qty,
          receiptUnitPence,
          file,
        });
      } catch (reason) {
        setError(reason instanceof ReceiptRefusal ? reason.message : words.failed);
        return;
      }
      setName('');
      setQuantity('1');
      setPaid('');
      setFile(null);
      setFileKey((current) => current + 1);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="hs-stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) void add();
      }}
    >
      {intro ? (
        <p>
          <b>Not on the list?</b> {words.intro}
        </p>
      ) : (
        <p className="hs-tiny hs-mut">{words.short}</p>
      )}
      <label className="hs-stack">
        Material name
        <input value={name} onChange={(event) => setName(event.target.value)} className="hs-field" />
      </label>
      <label className="hs-stack">
        Quantity
        <input
          value={quantity}
          onChange={(event) => setQuantity(event.target.value)}
          inputMode="numeric"
          className="hs-field"
        />
      </label>
      <label className="hs-stack">
        {words.price}
        <input
          value={paid}
          onChange={(event) => setPaid(event.target.value)}
          inputMode="decimal"
          className="hs-field"
        />
      </label>
      <label className="hs-stack">
        {words.photo}
        <input
          key={fileKey}
          type="file"
          accept="image/*"
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          className="hs-field"
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <Button type="submit" variant="ghost" busy={busy}>
        {words.add}
      </Button>
    </form>
  );
}
