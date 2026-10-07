/**
 * A material that is not on the price list: what it is, how many, what he paid, and a photo of the
 * receipt. The photo's hash goes with it, not the bytes. What he paid is paid back once Ben checks
 * the receipt; it is never shown back as a price.
 */
import { Button } from '@handy-os/ui';
import { useState } from 'react';
import { sha256Hex } from '../lib/photo';

/** A refusal whose words are for him, shown as they are. */
export class ReceiptRefusal extends Error {}

export interface NewReceipt {
  name: string;
  quantity: number;
  receiptUnitPence: number;
  photo: { sha256: string; contentType: string; byteLength: number };
}

/** One material as the quote edit takes it: a price-list code, a filed receipt, or a new receipt. */
export function materialRequest(material: {
  skuCode: string | null;
  name: string;
  quantity: number;
  receiptDocumentId?: string;
  receiptUnitPence?: number;
  photo?: NewReceipt['photo'];
}): Record<string, unknown> {
  if (material.photo && material.receiptUnitPence) {
    return {
      name: material.name,
      quantity: material.quantity,
      receiptUnitPence: material.receiptUnitPence,
      photo: material.photo,
    };
  }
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

export function ReceiptForm({ onAdd }: { onAdd: (receipt: NewReceipt) => Promise<void> | void }) {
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
      setError('Give the material, how many, and what you paid.');
      return;
    }
    if (!file || !file.type.startsWith('image/')) {
      setError('Add a photo of the receipt.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      let sha256: string;
      try {
        sha256 = await sha256Hex(file);
      } catch {
        setError('That photo could not be read. Take another.');
        return;
      }
      try {
        await onAdd({
          name: name.trim(),
          quantity: qty,
          receiptUnitPence,
          photo: { sha256, contentType: file.type.toLowerCase(), byteLength: file.size },
        });
      } catch (reason) {
        setError(
          reason instanceof ReceiptRefusal ? reason.message : 'That receipt was not added. Try again.',
        );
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
      <p>
        <b>Not on the list?</b> Add what you bought with a photo of the receipt. It is paid back once Ben
        checks the receipt.
      </p>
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
        What you paid for each, in pounds
        <input
          value={paid}
          onChange={(event) => setPaid(event.target.value)}
          inputMode="decimal"
          className="hs-field"
        />
      </label>
      <label className="hs-stack">
        Receipt photo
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
        Add the receipt
      </Button>
    </form>
  );
}
