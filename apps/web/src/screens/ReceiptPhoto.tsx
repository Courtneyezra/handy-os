/**
 * A receipt for a material that is not on the price list. He photographs it. He does not type a price.
 */
import { useState } from 'react';
import { ApiFailure } from '../api/client';
import { usePost } from '../api/hooks';
import { sha256Hex } from '../lib/photo';

export function ReceiptPhoto({ jobId }: { jobId: string }) {
  const fileReceipt = usePost('jobReceipt', { jobId }, ['jobSheet']);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="hs-stack">
      <p>
        <b>Not on the list?</b> Add it with a photo of the receipt. The price is read from the photo, never
        typed. Ben checks it afterwards.
      </p>
      <label className="hs-stack">
        Receipt photo
        <input
          type="file"
          accept="image/*"
          className="hs-field"
          onChange={(event) => {
            const file = event.target.files?.[0] ?? null;
            event.target.value = '';
            if (!file || !file.type.startsWith('image/')) {
              setError('Add a photo of the receipt.');
              return;
            }
            setError(null);
            void sha256Hex(file)
              .then((sha256) =>
                fileReceipt.mutateAsync({
                  sha256,
                  contentType: file.type.toLowerCase(),
                  byteLength: file.size,
                }),
              )
              .catch((reason: unknown) => {
                if (reason instanceof ApiFailure) return;
                setError('That photo could not be read. Take another. There is no price to type.');
              });
          }}
        />
      </label>
      {fileReceipt.isError && (
        <p role="alert">That photo could not be filed. Take another. There is no price to type.</p>
      )}
      {fileReceipt.data && (
        <p role="status">Receipt photo added. Ben checks the price. You do not type one.</p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
