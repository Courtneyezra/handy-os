/**
 * The handyman's quote: he approves it, or he changes a line's time by the steps and the materials
 * on it, and the engine prices the result. His pay is the only money on the screen.
 */
import type { HandymanQuoteLine, HandymanQuoteView } from '@handy-os/contracts';
import { Button, Card, TimeStepper } from '@handy-os/ui';
import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { usePost, useRoute } from '../api/hooks';
import { minutesLabel } from '../lib/format';
import { Muted, PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';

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
  <Link href="/work" className="hs-tiny">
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
      className="hs-stack"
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
      <label className="hs-stack">
        Receipt name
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
        What you paid, in pounds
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
          type="file"
          accept="image/*"
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          className="hs-field"
        />
      </label>
      {error && <p style={{ color: 'var(--amber-700)' }}>{error}</p>}
      <Button type="submit" variant="ghost">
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
  onAskBen,
}: {
  line: DraftLine;
  catalogue: HandymanQuoteView['catalogue'];
  locked: boolean;
  onChange: (line: DraftLine) => void;
  onAskBen: (line: DraftLine) => void;
}) {
  const [skuCode, setSkuCode] = useState('');
  const step = line.stepMinutes;
  const ai = line.aiMinutes;
  const available = catalogue.filter(
    (item) => !line.materials.some((material) => material.skuCode === item.skuCode),
  );

  return (
    <Card className="hs-stack">
      {!locked && step != null && ai != null ? (
        <TimeStepper
          title={line.description}
          aiMinutes={ai}
          minutes={line.minutes}
          step={step}
          min={line.allowedLowMinutes ?? undefined}
          max={line.allowedHighMinutes ?? undefined}
          onChange={(minutes) => onChange({ ...line, minutes: Math.min(MAX_MINUTES, Math.max(1, minutes)) })}
          onAskBen={() => onAskBen({ ...line, minutes: Math.min(MAX_MINUTES, line.minutes + step) })}
        >
          {needsBen(line) && <p style={{ color: 'var(--amber-700)' }}>Ben will check this time.</p>}
        </TimeStepper>
      ) : (
        <div>
          <h2 className="hs-big">{line.description}</h2>
          <p>{minutesLabel(line.minutes)}</p>
          {needsBen(line) && <p style={{ color: 'var(--amber-700)' }}>Ben will check this time.</p>}
        </div>
      )}
      {line.materials.length > 0 && (
        <ul className="hs-stack">
          {line.materials.map((material) => (
            <li key={material.key} className="hs-row hs-sp">
              <span>
                {material.name} × {material.quantity}
                {material.receipt ? ` · what you paid ${pounds(material.receipt.receiptUnitPence)}` : ''}
              </span>
              {!locked && (
                <Button
                  variant="ghost"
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
        <div className="hs-row">
          <label>
            Price list
            <select value={skuCode} onChange={(event) => setSkuCode(event.target.value)} className="hs-field">
              <option value="">Choose</option>
              {available.map((item) => (
                <option key={item.skuCode} value={item.skuCode}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <Button
            variant="ghost"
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
      <div className="hs-stack">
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
      <p>
        {decide.data.sent
          ? 'Approved. The customer has the link.'
          : 'Approved. The link could not be sent just now.'}
      </p>
    );
  } else if (decide.data?.status === 'held') {
    outcome = (
      <p style={{ color: 'var(--amber-700)' }}>Sent to Ben to check. The customer does not have it yet.</p>
    );
  }

  return (
    <div className="hs-stack">
      {back}
      <PageTitle
        title="Check the quote"
        about="Change the time or the materials. Your pay updates when you approve."
      />
      <p className="hs-big">Your pay {pounds(decide.data?.payPence ?? view.payPence)}</p>
      {view.pendingDecision && <p style={{ color: 'var(--amber-700)' }}>Ben is checking a change.</p>}
      {!view.editable && <Muted>This quote has gone to the customer.</Muted>}
      {decide.isError && (
        <p style={{ color: 'var(--amber-700)' }}>That change was not saved. Reload and try again.</p>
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
            onAskBen={(next) => {
              if (decide.isPending) return;
              const asked = drafts.map((item) => (item.lineKey === next.lineKey ? next : item));
              setDrafts(asked);
              decide.mutate(decisionBody(view, asked));
            }}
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
