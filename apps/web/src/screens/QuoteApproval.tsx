/**
 * The handyman's quote, the second state of the one job page: he sends it as it is, or he changes a
 * line's time by the steps and the materials on it, and the engine prices the result as he goes.
 * His pay is the only money on the screen and there is no price to type. A material not on the
 * price list goes on with what he paid and a photo of the receipt.
 */
import type { HandymanQuoteLine, HandymanQuoteView } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button, TimeStepper } from '@handy-os/ui';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { useJobFileUpload, usePost, useRoute } from '../api/hooks';
import { minutesLabel } from '../lib/format';
import { Muted } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { CallButton } from './CallButton';
import { materialRequest, ReceiptForm } from './ReceiptForm';

/** The longest line the engine will price, in minutes. */
const MAX_MINUTES = 6_000;

interface DraftMaterial {
  key: string;
  skuCode: string | null;
  name: string;
  quantity: number;
  receipt: boolean;
  receiptDocumentId?: string;
  receiptUnitPence?: number;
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
    ? `receipt:${material.receiptDocumentId ?? material.name}:${material.quantity}`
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
      key: material.receipt
        ? `receipt:${material.receiptDocumentId ?? material.name}`
        : `sku:${material.skuCode}`,
      skuCode: material.skuCode,
      name: material.name,
      quantity: material.quantity,
      receipt: material.receipt,
      ...(material.receiptDocumentId ? { receiptDocumentId: material.receiptDocumentId } : {}),
      ...(material.receiptUnitPence ? { receiptUnitPence: material.receiptUnitPence } : {}),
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

/** The post body: the version alone when nothing changed, otherwise only the lines that did. */
function decisionBody(view: HandymanQuoteView, drafts: readonly DraftLine[]): Record<string, unknown> {
  const lines = drafts.flatMap((line) => {
    const base = view.lines.find((item) => item.lineKey === line.lineKey);
    const baseMaterials: DraftMaterial[] = (base?.materials ?? []).map((material) => ({
      key: '',
      skuCode: material.skuCode,
      name: material.name,
      quantity: material.quantity,
      receipt: material.receipt,
      ...(material.receiptDocumentId ? { receiptDocumentId: material.receiptDocumentId } : {}),
      ...(material.receiptUnitPence ? { receiptUnitPence: material.receiptUnitPence } : {}),
    }));
    const minutesChanged = line.minutes !== base?.minutes;
    const materialsChanged = !sameMaterials(baseMaterials, line.materials);
    if (!minutesChanged && !materialsChanged) return [];
    return [
      {
        lineKey: line.lineKey,
        ...(minutesChanged ? { minutes: line.minutes } : {}),
        ...(materialsChanged ? { materials: line.materials.map(materialRequest) } : {}),
      },
    ];
  });
  return lines.length ? { versionId: view.versionId, lines } : { versionId: view.versionId };
}

const back = (
  <Link href="/work" className="hs-tap">
    Back
  </Link>
);

/** Where a line stands against the most he may add by himself. */
const highOf = (line: DraftLine): number =>
  line.allowedHighMinutes ?? (line.aiMinutes ?? 0) + (line.stepMinutes ?? 0);
const atMost = (line: DraftLine): boolean =>
  line.stepMinutes != null && line.aiMinutes != null && line.minutes >= highOf(line);

function LineEditor({
  line,
  position,
  of,
  catalogue,
  locked,
  onChange,
  onUpload,
}: {
  line: DraftLine;
  position: number;
  of: number;
  catalogue: HandymanQuoteView['catalogue'];
  locked: boolean;
  onChange: (line: DraftLine) => void;
  onUpload: (file: File) => Promise<{ documentId: string }>;
}) {
  const [query, setQuery] = useState('');
  const [browse, setBrowse] = useState(false);
  const step = line.stepMinutes;
  const ai = line.aiMinutes;
  const needle = query.trim().toLowerCase();
  const onLine = line.materials.filter((material) => !material.receipt && material.skuCode !== null);
  const receipts = line.materials.filter((material) => material.receipt);
  const listing = needle !== '' || browse;
  const addable = catalogue.filter(
    (item) =>
      item.name.toLowerCase().includes(needle) &&
      !line.materials.some((material) => material.skuCode === item.skuCode),
  );

  const setQuantity = (skuCode: string, quantity: number) => {
    const current = line.materials.find((material) => material.skuCode === skuCode);
    if (quantity < 1) {
      onChange({ ...line, materials: line.materials.filter((material) => material.skuCode !== skuCode) });
      return;
    }
    if (!current) {
      const item = catalogue.find((candidate) => candidate.skuCode === skuCode);
      if (!item) return;
      onChange({
        ...line,
        materials: [
          ...line.materials,
          { key: `sku:${item.skuCode}`, skuCode: item.skuCode, name: item.name, quantity, receipt: false },
        ],
      });
      return;
    }
    onChange({
      ...line,
      materials: line.materials.map((material) =>
        material.skuCode === skuCode ? { ...material, quantity } : material,
      ),
    });
  };

  const flag = needsBen(line) && (
    <p className="hs-flag">
      <b>Goes to Ben.</b> <span>Ben will check this time.</span>
    </p>
  );

  return (
    <section className="hs-stack hs-line" aria-label={`Line ${position} of ${of}: ${line.description}`}>
      {of > 1 && (
        <p className="hs-ey hs-line-no">
          Line {position} of {of}
        </p>
      )}
      {!locked && step != null && ai != null ? (
        <TimeStepper
          title={line.description}
          aiMinutes={ai}
          minutes={line.minutes}
          step={step}
          min={line.allowedLowMinutes ?? undefined}
          max={line.allowedHighMinutes ?? undefined}
          onChange={(minutes) => onChange({ ...line, minutes: Math.min(MAX_MINUTES, Math.max(1, minutes)) })}
        >
          {flag}
        </TimeStepper>
      ) : (
        <div>
          <h2 className="hs-big">{line.description}</h2>
          <p>{minutesLabel(line.minutes)}</p>
          {flag}
        </div>
      )}
      {locked ? (
        line.materials.length > 0 && (
          <div className="hs-mat">
            <h3 className="hs-ey hs-mut">Materials on this line</h3>
            <ul className="hs-mat-on">
              {line.materials.map((material) => (
                <li key={material.key}>
                  {material.name} × {material.quantity}
                  {material.receipt ? ' receipt photo' : ''}
                </li>
              ))}
            </ul>
          </div>
        )
      ) : (
        <>
          <div className="hs-mat">
            <h3 className="hs-ey hs-mut">Materials on this line</h3>
            {onLine.length + receipts.length === 0 ? (
              <p className="hs-tiny hs-mut">No materials yet.</p>
            ) : (
              <ul className="hs-mat-on">
                {onLine.map((material) => (
                  <li key={material.key}>
                    <span>{material.name}</span>
                    <span className="hs-qty">
                      <Button
                        variant="ghost"
                        block={false}
                        onClick={() => setQuantity(material.skuCode!, material.quantity - 1)}
                      >
                        <span aria-hidden="true">−</span>
                        <span className="hs-sr">Fewer {material.name}</span>
                      </Button>
                      <span className="hs-qty-n">{material.quantity}</span>
                      <Button
                        variant="ghost"
                        block={false}
                        onClick={() => setQuantity(material.skuCode!, material.quantity + 1)}
                      >
                        <span aria-hidden="true">+</span>
                        <span className="hs-sr">More {material.name}</span>
                      </Button>
                    </span>
                  </li>
                ))}
                {receipts.map((material) => (
                  <li key={material.key}>
                    {material.name} × {material.quantity} receipt photo
                  </li>
                ))}
              </ul>
            )}
            <label className="hs-stack">
              Search the price list
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className="hs-field"
                placeholder="Search for a material"
              />
            </label>
            {needle === '' && (
              <button
                type="button"
                className="hs-linkbtn"
                aria-expanded={browse}
                onClick={() => setBrowse((open) => !open)}
              >
                {browse ? 'Hide the list' : 'Browse the list'}
              </button>
            )}
            {listing &&
              (addable.length === 0 ? (
                <p>Nothing on the list matches. Add it with a photo of the receipt.</p>
              ) : (
                <ul className="hs-mat-add">
                  {addable.map((item) => (
                    <li key={item.skuCode}>
                      <span>{item.name}</span>
                      <Button
                        variant="line"
                        size="sm"
                        block={false}
                        onClick={() => setQuantity(item.skuCode, 1)}
                      >
                        <span aria-hidden="true">Add</span>
                        <span className="hs-sr">Add {item.name}</span>
                      </Button>
                    </li>
                  ))}
                </ul>
              ))}
          </div>
          <details className="hs-disc">
            <summary>Not on the list? Add with a receipt</summary>
            <ReceiptForm
              intro={false}
              onAdd={async (receipt) => {
                const stored = await onUpload(receipt.file);
                onChange({
                  ...line,
                  materials: [
                    ...line.materials,
                    {
                      key: `receipt:${stored.documentId}:${receipt.quantity}`,
                      skuCode: null,
                      name: receipt.name,
                      quantity: receipt.quantity,
                      receipt: true,
                      receiptUnitPence: receipt.receiptUnitPence,
                      receiptDocumentId: stored.documentId,
                    },
                  ],
                });
              }}
            />
          </details>
        </>
      )}
    </section>
  );
}

/**
 * Check one editable quote. `view` is what the API sent; the drafts are his changes to it. His pay
 * is the engine's own figure for the draft, asked for a moment after he stops changing it.
 */
export function QuoteCheck({ jobId, view }: { jobId: string; view: HandymanQuoteView }) {
  const decide = usePost('handymanQuoteDecision', { jobId }, ['handymanQuote', 'handymanWork']);
  const preview = usePost('handymanQuotePreview', { jobId }, []);
  const upload = useJobFileUpload(jobId);
  const [forVersion, setForVersion] = useState(view.versionId);
  const [drafts, setDrafts] = useState<DraftLine[]>(() => view.lines.map(toDraft));
  const [previewed, setPreviewed] = useState<{ payPence: number; needsBen: boolean } | null>(null);
  const [updating, setUpdating] = useState(false);
  if (view.versionId !== forVersion) {
    setForVersion(view.versionId);
    setDrafts(view.lines.map(toDraft));
  }

  const locked = !view.editable || decide.data != null;
  const body = useMemo(() => decisionBody(view, drafts), [view, drafts]);
  const changed = 'lines' in body;
  const ask = preview.mutateAsync;

  useEffect(() => {
    if (locked || !changed) {
      setPreviewed(null);
      setUpdating(false);
      return undefined;
    }
    // Latest wins: a change made while an answer is on its way throws that answer away.
    let current = true;
    setUpdating(true);
    const timer = setTimeout(() => {
      ask(body).then(
        (priced) => {
          if (!current) return;
          setPreviewed(priced);
          setUpdating(false);
        },
        () => {
          if (!current) return;
          setPreviewed(null);
          setUpdating(false);
        },
      );
    }, 300);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [body, changed, locked, ask]);

  const outside = drafts.some(needsBen) || previewed?.needsBen === true;
  const capped = drafts.find((line) => !needsBen(line) && atMost(line));
  const pay = decide.data?.payPence ?? (changed ? previewed?.payPence : view.payPence);
  let outcome: ReactNode = null;
  if (decide.data?.status === 'approved') {
    outcome = (
      <p role="status">
        {decide.data.sent
          ? 'Approved. The customer has the link.'
          : 'Approved. The link could not be sent just now.'}
      </p>
    );
  } else if (decide.data?.status === 'held') {
    outcome = (
      <p role="status" style={{ color: 'var(--amber-700)' }}>
        Sent to Ben to check. The customer does not have it yet.
      </p>
    );
  }

  const askBen = (line: DraftLine) => {
    if (decide.isPending || line.stepMinutes == null) return;
    const asked = drafts.map((item) =>
      item.lineKey === line.lineKey
        ? { ...item, minutes: Math.min(MAX_MINUTES, item.minutes + line.stepMinutes!) }
        : item,
    );
    setDrafts(asked);
    decide.mutate(decisionBody(view, asked));
  };

  return (
    <div className="hs-stack">
      {back}
      <header className="hs-pay-card hs-stack">
        <p className="hs-ey">Check the quote</p>
        <h1 className="hs-pay">
          <span className="hs-pay-lab">Your pay</span>{' '}
          <span className="hs-pay-amt">{pay == null ? 'Unavailable' : formatPence(pay)}</span>
        </h1>
        <p className="hs-note" role="status">
          {updating
            ? 'Updating'
            : pay == null
              ? 'Current pay is unavailable. Pay is not final.'
              : 'Materials you buy are paid back against a receipt. Paid after sign-off.'}
        </p>
      </header>
      <div className="hs-qc-tools">
        <CallButton jobId={jobId} hint={false} />
        <Link href={`/jobs/${jobId}/messages`} className="hs-btn hs-btn-ghost">
          Message
        </Link>
      </div>
      <p className="hs-tiny hs-mut">Calls go through the Handy number. Your personal number is hidden.</p>
      {view.pendingDecision && <p style={{ color: 'var(--amber-700)' }}>Ben is checking a change.</p>}
      {!view.editable && <Muted>This quote has gone to the customer.</Muted>}
      {decide.isError && (
        <p role="alert" style={{ color: 'var(--amber-700)' }}>
          That change was not saved. Reload and try again.
        </p>
      )}
      {outcome}
      {view.lines.length ? (
        drafts.map((line, index) => (
          <LineEditor
            key={line.lineKey}
            line={line}
            position={index + 1}
            of={drafts.length}
            catalogue={view.catalogue}
            locked={locked}
            onChange={(next) =>
              setDrafts((current) => current.map((item) => (item.lineKey === next.lineKey ? next : item)))
            }
            onUpload={(file) => upload(file, 'receipt')}
          />
        ))
      ) : (
        <Empty title="Nothing on this quote" />
      )}
      {!locked && (
        <div className="hs-actions">
          {outside ? (
            <p className="hs-tiny">
              Something here is more than you can approve yourself. It goes to Ben first, and the customer has
              it once he has checked.
            </p>
          ) : (
            capped && (
              <p className="hs-tiny">
                {capped.description} is at the most you can add. Need longer? Ask Ben.
              </p>
            )
          )}
          <Button
            size="lg"
            disabled={decide.isPending || drafts.length === 0}
            onClick={() => decide.mutate(body)}
          >
            Send quote
          </Button>
          {capped && (
            <Button variant="ghost" disabled={decide.isPending} onClick={() => askBen(capped)}>
              Ask Ben
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The quote route and the job page's second state. With a `fallback`, a quote that is not his to
 * check (none drafted, or already with the customer) shows that instead. Once the quote has been
 * shown it stays, so what he did on it is still there after it is sent.
 */
export function QuoteApproval({ jobId, fallback }: { jobId: string; fallback?: ReactNode }) {
  const quote = useRoute('handymanQuote', { jobId });
  const [shown, setShown] = useState(false);
  const editable = quote.data?.editable === true;
  if (editable && !shown) setShown(true);

  if (quote.isPending) return <Loading label="Loading the quote" />;
  if (fallback !== undefined && !shown && (quote.isError || !editable)) return fallback;
  if (quote.isError)
    return (
      <div className="hs-stack">
        {back}
        <Failed what="the quote" onRetry={() => void quote.refetch()} />
      </div>
    );
  return <QuoteCheck jobId={jobId} view={quote.data} />;
}
