/**
 * The handyman's quote: he approves it, or he changes a line's time by the steps and the materials
 * on it, and the engine prices the result. His pay is the only money on the screen.
 */
import type { HandymanQuoteLine, HandymanQuoteView } from '@handy-os/contracts';
import { ArrowLeft } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { usePost, useRoute } from '../api/hooks';
import { minutesLabel } from '../lib/format';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Empty, Failed, Loading } from '../ui/states';
import { Muted, PageTitle } from '../ui/text';

/** The longest line the engine will price, in minutes. */
const MAX_MINUTES = 6_000;

const pounds = (pence: number): string => `£${(pence / 100).toFixed(2)}`;

interface ReceiptPhoto {
  sha256: string;
  contentType: string;
  byteLength: number;
}

interface DraftMaterial {
  key: string;
  skuCode: string | null;
  name: string;
  quantity: number;
  receipt?: { receiptUnitPence: number; photo: ReceiptPhoto };
}

interface DraftLine {
  lineKey: string;
  description: string;
  minutes: number;
  aiMinutes: number | null;
  stepMinutes: number | null;
  allowedLowMinutes: number | null;
  allowedHighMinutes: number | null;
  materials: DraftMaterial[];
}

const materialKey = (material: DraftMaterial): string =>
  material.receipt
    ? `receipt:${material.receipt.photo.sha256}:${material.quantity}:${material.receipt.receiptUnitPence}`
    : `sku:${material.skuCode}:${material.quantity}`;

function toDraft(line: HandymanQuoteLine): DraftLine {
  return {
    lineKey: line.lineKey,
    description: line.description,
    minutes: line.minutes,
    aiMinutes: line.aiMinutes,
    stepMinutes: line.stepMinutes,
    allowedLowMinutes: line.allowedLowMinutes,
    allowedHighMinutes: line.allowedHighMinutes,
    materials: line.materials.map((material) => ({
      key: material.receipt ? `receipt:${material.name}:${material.quantity}` : `sku:${material.skuCode}`,
      skuCode: material.skuCode,
      name: material.name,
      quantity: material.quantity,
    })),
  };
}

/** A time he may approve himself sits on the step grid, inside the one step either way. */
function needsBen(line: DraftLine): boolean {
  if (line.aiMinutes == null || line.stepMinutes == null) return true;
  if (line.allowedLowMinutes == null || line.allowedHighMinutes == null) return true;
  if (line.minutes < line.allowedLowMinutes || line.minutes > line.allowedHighMinutes) return true;
  return (line.minutes - line.aiMinutes) % line.stepMinutes !== 0;
}

function sameMaterials(left: readonly DraftMaterial[], right: readonly DraftMaterial[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((material, index) => materialKey(material) === materialKey(right[index]!));
}

function requestOf(material: DraftMaterial): Record<string, unknown> {
  if (material.receipt) {
    return {
      name: material.name,
      quantity: material.quantity,
      receiptUnitPence: material.receipt.receiptUnitPence,
      photo: material.receipt.photo,
    };
  }
  return { skuCode: material.skuCode, quantity: material.quantity };
}

/** The post body: the version alone when nothing changed, otherwise only the lines that did. */
function decisionBody(view: HandymanQuoteView, drafts: readonly DraftLine[]): Record<string, unknown> {
  const lines = drafts.flatMap((line) => {
    const base = view.lines.find((item) => item.lineKey === line.lineKey);
    const baseMaterials: DraftMaterial[] = (base?.materials ?? []).map((material) => ({
      key: '',
      skuCode: material.skuCode,
      name: material.name,
      quantity: material.quantity,
    }));
    const minutesChanged = line.minutes !== base?.minutes;
    const materialsChanged = !sameMaterials(baseMaterials, line.materials);
    if (!minutesChanged && !materialsChanged) return [];
    return [
      {
        lineKey: line.lineKey,
        ...(minutesChanged ? { minutes: line.minutes } : {}),
        ...(materialsChanged ? { materials: line.materials.map(requestOf) } : {}),
      },
    ];
  });
  return lines.length ? { versionId: view.versionId, lines } : { versionId: view.versionId };
}

async function sha256Hex(file: File): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function poundsToPence(text: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const whole = Number(match[1]);
  const fraction = (match[2] ?? '').padEnd(2, '0');
  const pence = whole * 100 + (fraction ? Number(fraction) : 0);
  if (!Number.isInteger(pence) || pence < 1 || pence > 100_000_000) return null;
  return pence;
}

const back = (
  <Link
    href="/work"
    className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-slate-300 hover:text-white"
  >
    <ArrowLeft aria-hidden className="h-4 w-4" />
    Back
  </Link>
);

function ReceiptForm({ onAdd }: { onAdd: (material: DraftMaterial) => void }) {
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [paid, setPaid] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const qty = Number(quantity);
        const receiptUnitPence = poundsToPence(paid);
        if (!name.trim() || !Number.isInteger(qty) || qty < 1 || receiptUnitPence == null) {
          setError('Give the item, how many, and what you paid.');
          return;
        }
        if (!file || !file.type.startsWith('image/')) {
          setError('Add a photo of the receipt.');
          return;
        }
        void sha256Hex(file)
          .then((sha256) => {
            onAdd({
              key: `receipt:${sha256}:${qty}`,
              skuCode: null,
              name: name.trim(),
              quantity: qty,
              receipt: {
                receiptUnitPence,
                photo: { sha256, contentType: file.type.toLowerCase(), byteLength: file.size },
              },
            });
            setName('');
            setPaid('');
            setFile(null);
            setError(null);
          })
          .catch(() => setError('That photo could not be read.'));
      }}
    >
      <label className="flex flex-col gap-1 text-sm text-slate-300">
        Receipt name
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          className="min-h-11 rounded-xl border border-slate-700 bg-slate-950 px-3 text-white"
        />
      </label>
      <label className="flex flex-col gap-1 text-sm text-slate-300">
        Quantity
        <input
          value={quantity}
          onChange={(event) => setQuantity(event.target.value)}
          inputMode="numeric"
          className="min-h-11 rounded-xl border border-slate-700 bg-slate-950 px-3 text-white"
        />
      </label>
      <label className="flex flex-col gap-1 text-sm text-slate-300">
        What you paid, in pounds
        <input
          value={paid}
          onChange={(event) => setPaid(event.target.value)}
          inputMode="decimal"
          className="min-h-11 rounded-xl border border-slate-700 bg-slate-950 px-3 text-white"
        />
      </label>
      <label className="flex flex-col gap-1 text-sm text-slate-300">
        Receipt photo
        <input
          type="file"
          accept="image/*"
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          className="text-sm text-slate-300"
        />
      </label>
      {error && <p className="text-sm text-amber-300">{error}</p>}
      <Button type="submit" variant="quiet">
        Add the receipt
      </Button>
    </form>
  );
}

function LineEditor({
  line,
  catalogue,
  locked,
  onChange,
}: {
  line: DraftLine;
  catalogue: HandymanQuoteView['catalogue'];
  locked: boolean;
  onChange: (line: DraftLine) => void;
}) {
  const [skuCode, setSkuCode] = useState('');
  const step = line.stepMinutes;
  const available = catalogue.filter(
    (item) => !line.materials.some((material) => material.skuCode === item.skuCode),
  );

  return (
    <Card className="flex flex-col gap-4">
      <div>
        <h2 className="text-lg font-bold text-white">{line.description}</h2>
        <p className="text-sm text-slate-300">{minutesLabel(line.minutes)}</p>
        {needsBen(line) && <p className="text-sm text-amber-300">Ben will check this time.</p>}
      </div>
      {!locked && step != null && (
        <div className="flex gap-2">
          <Button
            variant="quiet"
            aria-label={`Less time on ${line.description}`}
            onClick={() => onChange({ ...line, minutes: Math.max(1, line.minutes - step) })}
          >
            − {step} min
          </Button>
          <Button
            variant="quiet"
            aria-label={`More time on ${line.description}`}
            onClick={() => onChange({ ...line, minutes: Math.min(MAX_MINUTES, line.minutes + step) })}
          >
            + {step} min
          </Button>
        </div>
      )}
      {line.materials.length > 0 && (
        <ul className="flex flex-col gap-2">
          {line.materials.map((material) => (
            <li key={material.key} className="flex items-center justify-between gap-3 text-sm text-slate-200">
              <span>
                {material.name} × {material.quantity}
                {material.receipt ? ` · what you paid ${pounds(material.receipt.receiptUnitPence)}` : ''}
              </span>
              {!locked && (
                <Button
                  variant="quiet"
                  onClick={() =>
                    onChange({
                      ...line,
                      materials: line.materials.filter((item) => item.key !== material.key),
                    })
                  }
                >
                  Remove {material.name}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!locked && available.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-sm text-slate-300">
            Price list
            <select
              value={skuCode}
              onChange={(event) => setSkuCode(event.target.value)}
              className="ml-2 min-h-11 rounded-xl border border-slate-700 bg-slate-950 px-3 text-white"
            >
              <option value="">Choose</option>
              {available.map((item) => (
                <option key={item.skuCode} value={item.skuCode}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <Button
            variant="quiet"
            onClick={() => {
              const item = catalogue.find((candidate) => candidate.skuCode === skuCode);
              if (!item) return;
              onChange({
                ...line,
                materials: [
                  ...line.materials,
                  { key: `sku:${item.skuCode}`, skuCode: item.skuCode, name: item.name, quantity: 1 },
                ],
              });
              setSkuCode('');
            }}
          >
            Add
          </Button>
        </div>
      )}
      {!locked && (
        <ReceiptForm onAdd={(material) => onChange({ ...line, materials: [...line.materials, material] })} />
      )}
    </Card>
  );
}

export function QuoteApproval({ jobId }: { jobId: string }) {
  const quote = useRoute('handymanQuote', { jobId });
  const decide = usePost('handymanQuoteDecision', { jobId }, ['handymanQuote', 'handymanWork']);
  const [forVersion, setForVersion] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<DraftLine[]>([]);

  if (quote.isPending) return <Loading label="Loading the quote" />;
  if (quote.isError)
    return (
      <div className="mx-auto flex max-w-xl flex-col gap-4">
        {back}
        <Failed what="the quote" onRetry={() => void quote.refetch()} />
      </div>
    );
  const view = quote.data;
  if (view.versionId !== forVersion) {
    setForVersion(view.versionId);
    setDrafts(view.lines.map(toDraft));
  }

  const locked = !view.editable || decide.data != null;
  const outside = drafts.some(needsBen);
  let outcome: ReactNode = null;
  if (decide.data?.status === 'approved') {
    outcome = (
      <p className="text-sm text-slate-200">
        {decide.data.sent
          ? 'Approved. The customer has the link.'
          : 'Approved. The link could not be sent just now.'}
      </p>
    );
  } else if (decide.data?.status === 'held') {
    outcome = (
      <p className="text-sm text-amber-300">Sent to Ben to check. The customer does not have it yet.</p>
    );
  }

  return (
    <div className="mx-auto flex max-w-xl flex-col gap-6">
      {back}
      <PageTitle
        title="Check the quote"
        about="Change the time or the materials. Your pay updates when you approve."
      />
      <p className="text-xl font-bold text-white">
        Your pay {pounds(decide.data?.payPence ?? view.payPence)}
      </p>
      {view.pendingDecision && <p className="text-sm text-amber-300">Ben is checking a change.</p>}
      {!view.editable && <Muted>This quote has gone to the customer.</Muted>}
      {decide.isError && (
        <p className="text-sm text-amber-300">That change was not saved. Reload and try again.</p>
      )}
      {outcome}
      {view.lines.length ? (
        drafts.map((line) => (
          <LineEditor
            key={line.lineKey}
            line={line}
            catalogue={view.catalogue}
            locked={locked}
            onChange={(next) =>
              setDrafts((current) => current.map((item) => (item.lineKey === next.lineKey ? next : item)))
            }
          />
        ))
      ) : (
        <Empty title="Nothing on this quote" />
      )}
      {view.editable && !decide.data && (
        <Button
          disabled={decide.isPending || drafts.length === 0}
          onClick={() => decide.mutate(decisionBody(view, drafts))}
        >
          {outside ? 'Send to Ben' : 'Approve'}
        </Button>
      )}
    </div>
  );
}
