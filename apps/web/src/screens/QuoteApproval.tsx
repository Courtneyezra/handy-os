/**
 * The handyman's quote, the second state of the one job page: he sends it as it is, or he changes a
 * line's time by the steps and the materials on it, and the engine prices the result as he goes.
 * The customer's price stays hidden; his pay and available receipt costs are shown. A material not
 * on the price list goes on with what he paid and a photo of the receipt.
 */
import type { HandymanQuoteLine, HandymanQuoteView } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Avatar, Button, OutlineIcon, RoundButton, Sheet, TimeStepper, Wordmark } from '@handy-os/ui';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { useJobFileUpload, usePost, useRoute } from '../api/hooks';
import { minutesLabel, workWords } from '../lib/format';
import { Muted } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { CallButton } from './CallButton';
import { materialRequest, ReceiptForm } from './ReceiptForm';
import { ScopeChecks } from './ScopeChecks';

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
  assumptions: string[];
  notIncluded: string[];
  minutes: number;
  aiMinutes: number | null;
  stepMinutes: number | null;
  allowedLowMinutes: number | null;
  allowedHighMinutes: number | null;
  materials: DraftMaterial[];
}

const materialLabel = (material: DraftMaterial): string =>
  `${material.name} × ${material.quantity}${
    material.receiptUnitPence != null
      ? ` · ${formatPence(material.receiptUnitPence)} each · ${formatPence(material.receiptUnitPence * material.quantity)}`
      : ''
  }${material.receipt ? ' receipt photo' : ''}`;

const materialKey = (material: DraftMaterial): string =>
  material.receipt
    ? `receipt:${material.receiptDocumentId ?? material.name}:${material.quantity}`
    : `sku:${material.skuCode}:${material.quantity}`;

function toDraft(line: HandymanQuoteLine): DraftLine {
  return {
    lineKey: line.lineKey,
    description: line.description,
    assumptions: line.assumptions ?? [],
    notIncluded: line.notIncluded ?? [],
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
  const removed = view.lines
    .filter((line) => !drafts.some((draft) => draft.lineKey === line.lineKey))
    .map((line) => ({ lineKey: line.lineKey, remove: true }));
  const lines = [
    ...removed,
    ...drafts.flatMap((line) => {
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
    }),
  ];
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
  onRemove,
}: {
  line: DraftLine;
  position: number;
  of: number;
  catalogue: HandymanQuoteView['catalogue'];
  locked: boolean;
  onChange: (line: DraftLine) => void;
  onUpload: (file: File) => Promise<{ documentId: string }>;
  onRemove: () => void;
}) {
  const [materialsOpen, setMaterialsOpen] = useState(false);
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
    <section
      className="hs-stack hs-line hs-quote-line"
      aria-label={`Line ${position} of ${of}: ${line.description}`}
    >
      <div className="hs-quote-head">
        <p className="hs-ey hs-line-no">
          Line {position} of {of}
        </p>
        {!locked && (
          <RoundButton
            aria-label={`Not needed: remove ${line.description} from the quote`}
            onClick={onRemove}
          >
            <OutlineIcon>
              <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7M14 10v7" />
            </OutlineIcon>
          </RoundButton>
        )}
      </div>
      <h2 title={line.description}>{line.description}</h2>
      {line.assumptions.length > 0 && (
        <section className="hs-quote-notes" aria-label="Assumptions">
          <h3 className="hs-ey hs-mut">Assumes</h3>
          <ul>
            {line.assumptions.map((assumption) => (
              <li key={assumption}>{assumption}</li>
            ))}
          </ul>
        </section>
      )}
      <div className="hs-quote-time">
        {!locked && step != null && ai != null ? (
          <TimeStepper
            title={line.description}
            aiMinutes={ai}
            minutes={line.minutes}
            step={step}
            min={line.allowedLowMinutes ?? undefined}
            max={line.allowedHighMinutes ?? undefined}
            onChange={(minutes) =>
              onChange({ ...line, minutes: Math.min(MAX_MINUTES, Math.max(1, minutes)) })
            }
          >
            {flag}
          </TimeStepper>
        ) : (
          <div>
            <p>{minutesLabel(line.minutes)}</p>
            {flag}
          </div>
        )}
      </div>
      {locked ? (
        line.materials.length > 0 && (
          <div className="hs-mat">
            <h3 className="hs-ey hs-mut">Materials on this line</h3>
            <ul className="hs-mat-on">
              {line.materials.map((material) => (
                <li key={material.key}>{materialLabel(material)}</li>
              ))}
            </ul>
          </div>
        )
      ) : (
        <>
          <button
            className="hs-material-row"
            type="button"
            onClick={() => setMaterialsOpen(true)}
            aria-label={`Edit materials for ${line.description}`}
          >
            <b>Materials</b>
            <span>
              {line.materials.length ? line.materials.map(materialLabel).join(', ') : 'No materials yet'}
            </span>
            <OutlineIcon>
              <path d="M5 15L15 5l4 4L9 19H5zM13 7l4 4" />
            </OutlineIcon>
          </button>
          {materialsOpen && (
            <Sheet title="Materials" onClose={() => setMaterialsOpen(false)}>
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
                      <li key={material.key}>{materialLabel(material)}</li>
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
              <Button onClick={() => setMaterialsOpen(false)}>Done</Button>
            </Sheet>
          )}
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
  const me = useRoute('me');
  const sheet = useRoute('jobSheet', { jobId });
  const decide = usePost('handymanQuoteDecision', { jobId }, ['handymanQuote', 'handymanWork']);
  const preview = usePost('handymanQuotePreview', { jobId }, []);
  const upload = useJobFileUpload(jobId);
  const [page, setPage] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  const [forVersion, setForVersion] = useState(view.versionId);
  const [drafts, setDrafts] = useState<DraftLine[]>(() => view.lines.map(toDraft));
  const [removedDrafts, setRemovedDrafts] = useState<DraftLine[]>([]);
  const [previewed, setPreviewed] = useState<{ payPence: number; needsBen: boolean } | null>(null);
  const [updating, setUpdating] = useState(false);
  if (view.versionId !== forVersion) {
    setForVersion(view.versionId);
    setPage(0);
    setDrafts(view.lines.map(toDraft));
    setRemovedDrafts([]);
  }

  useLayoutEffect(() => {
    const node = track.current;
    if (node) node.scrollLeft = page * node.clientWidth;
  }, [page, view.versionId, drafts.length]);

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

  const go = (next: number) => {
    setPage(next);
  };
  const review = page >= drafts.length;
  return (
    <div className="hs-stack">
      <div className="hs-quote-head">
        {back}
        <p className="hs-ey">
          {sheet.data?.visit
            ? `${sheet.data.visit.customerName}${sheet.data.job.area ? ` · ${sheet.data.job.area}` : ''}`
            : 'Check the quote'}
        </p>
        {sheet.data?.visit && (
          <Link href={`/jobs/${jobId}/messages`} className="hs-round" aria-label="Message">
            <OutlineIcon>
              <path d="M4 5h16v11H9l-5 4z" />
            </OutlineIcon>
          </Link>
        )}
        {sheet.data?.visit && <CallButton jobId={jobId} hint={false} round />}
      </div>
      <nav className="hs-page-dots" aria-label="Quote pages">
        {drafts.map((line, index) => (
          <button
            key={line.lineKey}
            type="button"
            aria-label={`Line ${index + 1}: ${line.description}`}
            aria-current={page === index ? 'step' : undefined}
            onClick={() => go(index)}
          >
            <i />
          </button>
        ))}
        <button
          type="button"
          aria-label="Quote review page"
          aria-current={review ? 'step' : undefined}
          onClick={() => go(drafts.length)}
        >
          <i />
        </button>
      </nav>
      {view.pendingDecision && <p style={{ color: 'var(--amber-400)' }}>Ben is checking a change.</p>}
      {!view.editable && <Muted>This quote has gone to the customer.</Muted>}
      {decide.isError && <p role="alert">That change was not saved. Reload and try again.</p>}
      {outcome}
      <ScopeChecks lines={sheet.data?.scope.lines} />
      <div
        className="hs-quote-track"
        ref={track}
        onScroll={(event) => {
          const node = event.currentTarget;
          if (node.clientWidth) setPage(Math.round(node.scrollLeft / node.clientWidth));
        }}
      >
        {drafts.map((line, index) => (
          <div
            className="hs-quote-slide"
            key={line.lineKey}
            aria-hidden={page !== index}
            {...(page !== index ? { inert: '' } : {})}
          >
            <LineEditor
              line={line}
              position={index + 1}
              of={drafts.length}
              catalogue={view.catalogue}
              locked={locked}
              onChange={(next) =>
                setDrafts((current) => current.map((item) => (item.lineKey === next.lineKey ? next : item)))
              }
              onRemove={() => {
                setRemovedDrafts((current) => [...current, line]);
                setDrafts((current) => current.filter((item) => item.lineKey !== line.lineKey));
                go(Math.min(index, drafts.length - 1));
              }}
              onUpload={(file) => upload(file, 'receipt')}
            />
            <Button size="lg" onClick={() => go(index + 1)}>
              {index === drafts.length - 1 ? 'Review quote' : 'Next line'}
            </Button>
          </div>
        ))}
        <div className="hs-quote-slide hs-stack" aria-hidden={!review} {...(!review ? { inert: '' } : {})}>
          <div className="hs-quote-paper" aria-label="Your quote">
            <header className="hs-paper-head">
              <Wordmark />
              <h2>QUOTE</h2>
            </header>
            {me.data && (
              <div className="hs-row">
                <Avatar
                  initials={me.data.displayName
                    .split(/\s+/)
                    .map((part) => part[0])
                    .join('')
                    .slice(0, 2)}
                />
                <div>
                  <b>{me.data.displayName}</b>
                  <p>Your handyman</p>
                </div>
              </div>
            )}
            {sheet.data?.visit && (
              <p>
                For {sheet.data.visit.customerName}
                {sheet.data.job.area && ` · ${sheet.data.job.area}`}
              </p>
            )}
            {drafts.length ? (
              drafts.map((line, index) => (
                <button
                  type="button"
                  className="hs-material-row"
                  key={line.lineKey}
                  onClick={() => go(index)}
                >
                  <span>
                    {line.description}
                    {line.materials.length > 0 && (
                      <small>{line.materials.map(materialLabel).join(', ')}</small>
                    )}
                  </span>
                  <b>{minutesLabel(line.minutes)}</b>
                </button>
              ))
            ) : (
              <Empty title="Nothing on this quote" />
            )}
            {drafts.some((line) => line.notIncluded.length > 0) && (
              <section className="hs-quote-notes" aria-label="Not included">
                <h3>Not included</h3>
                <ul>
                  {drafts
                    .flatMap((line) => line.notIncluded)
                    .map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                </ul>
              </section>
            )}
            {view.lines
              .filter((line) => !drafts.some((draft) => draft.lineKey === line.lineKey))
              .map((line) => (
                <div key={line.lineKey}>
                  <p>Removed: {line.description}</p>
                  {!locked && (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        const removed = removedDrafts.find((draft) => draft.lineKey === line.lineKey);
                        if (!removed) return;
                        setDrafts((current) =>
                          [...current, removed].sort(
                            (left, right) =>
                              view.lines.findIndex((item) => item.lineKey === left.lineKey) -
                              view.lines.findIndex((item) => item.lineKey === right.lineKey),
                          ),
                        );
                        setRemovedDrafts((current) =>
                          current.filter((draft) => draft.lineKey !== line.lineKey),
                        );
                        go(drafts.length + 1);
                      }}
                    >
                      Undo removal of {line.description}
                    </Button>
                  )}
                </div>
              ))}
            <header className="hs-pay-card hs-stack">
              <h1 className="hs-pay">
                <span className="hs-pay-lab">Your pay</span>{' '}
                <span className="hs-pay-amt">{pay == null ? 'Unavailable' : formatPence(pay)}</span>
              </h1>
              <p className="hs-work-words">
                for {workWords(drafts.reduce((sum, line) => sum + line.minutes, 0))}
              </p>
              <p className="hs-note" role="status">
                {updating
                  ? 'Updating'
                  : pay == null
                    ? 'Current pay is unavailable. Pay is not final.'
                    : 'Materials you buy are paid back against a receipt. Paid after sign-off.'}
              </p>
            </header>
          </div>
          {!locked && (
            <div className="hs-actions">
              {outside ? (
                <p className="hs-tiny">
                  Something here is more than you can approve yourself. It goes to Ben first, and the customer
                  has it once he has checked.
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
      </div>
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
