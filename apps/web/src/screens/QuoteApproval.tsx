/**
 * The handyman's quote, the second state of the one job page: he sends it as it is, or he changes a
 * line's time by the steps and the materials on it, and the engine prices the result as he goes.
 * Those two are all he changes (PRD requirement 17): the lines and their wording are the quote's, and
 * his rate an hour and the materials markup are shown read-only. The customer's price stays hidden;
 * his pay and available receipt costs are shown. A material not on the price list goes on with what
 * he paid and a photo of the receipt.
 *
 * With no photo or video from the customer that he can open, he is quoting from her description: the screen says so,
 * he can ask her for photos in the chat, and he ticks every assumption before the quote goes, since
 * those are what her page leads with ("This price assumes").
 */
import type { HandymanQuoteLine, HandymanQuoteView } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Avatar, Button, OutlineIcon, RoundButton, Sheet, Wordmark } from '@handy-os/ui';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { z } from 'zod';
import { useJobFileUpload, usePost, useRoute } from '../api/hooks';
import { minutesLabel, workWords } from '../lib/format';
import { Empty, Failed, Loading } from '../ui/states';
import { JobMessages } from './JobMessages';
import { CallButton } from './CallButton';
import { materialRequest, ReceiptForm } from './ReceiptForm';
import { QuoteTime } from './QuoteTime';
import { QuotePhotos } from './QuotePhotos';
import { QuoteSent, useQuoteSendNotice } from './QuoteSent';
import './quote-review.css';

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
  concern?: string;
  reviewed?: boolean;
}

const savedReviewSchema = z.object({
  drafts: z.array(
    z.object({
      lineKey: z.string(),
      description: z.string(),
      assumptions: z.array(z.string()),
      notIncluded: z.array(z.string()),
      minutes: z.number().int().positive().max(MAX_MINUTES),
      aiMinutes: z.number().nullable(),
      stepMinutes: z.number().nullable(),
      allowedLowMinutes: z.number().nullable(),
      allowedHighMinutes: z.number().nullable(),
      concern: z.string().optional(),
      reviewed: z.boolean().optional(),
      materials: z.array(
        z.object({
          key: z.string(),
          skuCode: z.string().nullable(),
          name: z.string(),
          quantity: z.number().positive(),
          receipt: z.boolean(),
          receiptDocumentId: z.string().optional(),
          receiptUnitPence: z.number().optional(),
        }),
      ),
    }),
  ),
  page: z.number().int().nonnegative(),
});

function readReview(key: string, view: HandymanQuoteView) {
  if (!view.editable) return null;
  try {
    const saved = savedReviewSchema.parse(JSON.parse(localStorage.getItem(key) ?? 'null'));
    const keys = saved.drafts.map((line) => line.lineKey);
    if (
      keys.length !== view.lines.length ||
      new Set(keys).size !== keys.length ||
      view.lines.some((line) => !keys.includes(line.lineKey)) ||
      saved.page > saved.drafts.length
    )
      return null;
    return saved;
  } catch {
    return null;
  }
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
  const lines = [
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

/** What he ticks on a quote with no photos: each assumption, or the line itself when it states none. */
const confirmKeys = (line: DraftLine): string[] =>
  line.assumptions.length
    ? line.assumptions.map((_, index) => `${line.lineKey}:${index}`)
    : [`${line.lineKey}:description`];

/**
 * His one ask for photos or a video: a fixed message through the business number, once for this
 * version however often he taps. Her photos land on the job when she replies.
 */
function AskForPhotos({ jobId, versionId }: { jobId: string; versionId: string }) {
  const ask = usePost('handymanMessage', { jobId }, ['handymanThread', 'jobSheet']);
  const result = ask.data;
  return (
    <div className="hq-ask">
      <Button
        variant="ghost"
        block={false}
        busy={ask.isPending}
        disabled={result?.outcome === 'sent'}
        onClick={() =>
          ask.mutate({ preset: 'ask_for_photos', idempotencyKey: `ask_for_photos:${versionId}` })
        }
      >
        {result?.outcome === 'sent' ? 'Asked for photos' : 'Ask for photos'}
      </Button>
      {result?.outcome === 'sent' && <p role="status">Asked. What they send shows on this job.</p>}
      {result?.outcome === 'blocked' && <p role="status">{result.explanations.join(' ')}</p>}
      {result?.outcome === 'failed' && <p role="alert">{result.explanation}</p>}
      {ask.isError && <p role="alert">That did not go. They have not been asked. Try again.</p>}
    </div>
  );
}

const back = (
  <Link href="/work" className="hs-tap">
    Back
  </Link>
);

/** The rates a line is priced at, read-only. Null when the quote names none for it. */
function rateOf(view: HandymanQuoteView, lineKey: string) {
  const line = view.rates.lines.find((item) => item.lineKey === lineKey);
  return line
    ? {
        payPencePerHour: line.payPencePerHour,
        materialsMarkupPercent: view.rates.materialsMarkupPercent,
        fromProfile: view.rates.source === 'profile',
      }
    : null;
}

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
  rate,
  photos,
  onUnsure,
  onReady,
  onNeedInfo,
}: {
  line: DraftLine;
  position: number;
  of: number;
  catalogue: HandymanQuoteView['catalogue'];
  locked: boolean;
  onChange: (line: DraftLine) => void;
  onUpload: (file: File) => Promise<{ documentId: string }>;
  /** What the line is priced at, read-only: his pay an hour and the materials markup. */
  rate: { payPencePerHour: number; materialsMarkupPercent: number; fromProfile: boolean } | null;
  photos: { url: string; label: string; kind: 'photo' | 'video' }[];
  onUnsure: (reason: string) => void;
  onReady: () => void;
  onNeedInfo: () => void;
}) {
  const [dx, setDx] = useState(0);
  const gesture = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const moved = useRef(false);
  const [materialsOpen, setMaterialsOpen] = useState(false);
  const [fixOpen, setFixOpen] = useState(false);
  const [assumptionsOpen, setAssumptionsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [browse, setBrowse] = useState(false);
  const step = line.stepMinutes;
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
      <div
        className="hq-card"
        style={{
          transform: dx ? `translateX(${dx}px) rotate(${dx / 25}deg)` : undefined,
          touchAction: 'pan-y',
        }}
        onPointerDown={(event) => {
          moved.current = false;
          if (locked || (event.target as HTMLElement).closest('.hq-expand, .hq-fix, .hq-assumptions, video'))
            return;
          gesture.current = { x: event.clientX, y: event.clientY, moved: false };
        }}
        onPointerMove={(event) => {
          const start = gesture.current;
          if (!start) return;
          const x = event.clientX - start.x;
          const y = event.clientY - start.y;
          if (!start.moved && Math.abs(x) > 12 && Math.abs(x) > Math.abs(y)) {
            start.moved = true;
            event.currentTarget.setPointerCapture(event.pointerId);
          }
          if (start.moved) {
            moved.current = true;
            setDx(x);
          }
        }}
        onPointerUp={() => {
          const swiped = gesture.current?.moved;
          gesture.current = null;
          setDx(0);
          if (locked || !swiped) return;
          if (dx > 90) onReady();
          else if (dx < -90) onNeedInfo();
        }}
        onPointerCancel={() => {
          gesture.current = null;
          setDx(0);
        }}
        onClickCapture={(event) => {
          if (moved.current) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
      >
        {dx !== 0 && (
          <span className={`hq-stamp${dx < 0 ? ' unsure' : ''}`} aria-hidden="true">
            {dx > 0 ? 'Looks right' : 'Not sure'}
          </span>
        )}
        <QuotePhotos photos={photos} />
        <div className="hq-overlay">
          <h2 title={line.description}>{line.description}</h2>
          <button
            type="button"
            className="hq-fix"
            disabled={locked}
            onClick={() => setFixOpen(true)}
            aria-label={`The fix: ${line.description}. Change it`}
          >
            <span>{line.description}</span>
            <OutlineIcon>
              <path d="M6 9l6 6 6-6" />
            </OutlineIcon>
          </button>
          {line.assumptions.length > 0 && (
            <section className="hq-assumptions" aria-label="Assumptions">
              <ul>
                {line.assumptions.slice(0, 2).map((assumption) => (
                  <li key={assumption}>
                    <button
                      type="button"
                      onClick={() => setAssumptionsOpen(true)}
                      aria-label={`${assumption}. Check assumption`}
                    >
                      <span aria-hidden="true">?</span>
                      <span className="hq-assumption-text">{assumption}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {line.assumptions.length > 2 && (
                <button type="button" className="hq-more" onClick={() => setAssumptionsOpen(true)}>
                  +{line.assumptions.length - 2} more
                </button>
              )}
            </section>
          )}
          {line.concern && <p className="hq-concern">Needs review · {line.concern}</p>}
        </div>
      </div>
      {fixOpen && (
        <Sheet title="Which fix?" onClose={() => setFixOpen(false)}>
          <div className="hq-fixes" role="group" aria-label={`The fix for ${line.description}`}>
            <button type="button" onClick={() => setFixOpen(false)}>
              <b>{line.description}</b>
              <span>Current draft</span>
            </button>
            <button
              type="button"
              aria-label="Other fix"
              onClick={() => {
                setFixOpen(false);
                onUnsure('A different fix');
              }}
            >
              Other fix
              <span>Redrafting unavailable · mark for review only</span>
            </button>
          </div>
          <p>
            Alternative fixes are unavailable. This only saves a concern on this device; no redraft or request
            is sent.
          </p>
        </Sheet>
      )}
      {assumptionsOpen && (
        <Sheet title="Assumptions to check" onClose={() => setAssumptionsOpen(false)}>
          <ul className="hq-check-list">
            {line.assumptions.map((assumption) => (
              <li key={assumption}>{assumption}</li>
            ))}
          </ul>
          <p>Check these assumptions before sending. Job photos are available from the card.</p>
          {!locked && (
            <Button
              variant="ghost"
              onClick={() => {
                setAssumptionsOpen(false);
                onUnsure('An assumption to check');
              }}
            >
              Not sure
            </Button>
          )}
          <Button onClick={() => setAssumptionsOpen(false)}>Done</Button>
        </Sheet>
      )}
      <div className="hs-quote-time">
        <QuoteTime
          title={line.description}
          minutes={line.minutes}
          step={step}
          low={line.allowedLowMinutes}
          high={line.allowedHighMinutes}
          locked={locked}
          onChange={(minutes) => onChange({ ...line, minutes })}
        />
        {flag}
      </div>
      {rate && (
        <p className="hs-tiny hq-rate" aria-label={`Rates for ${line.description}`}>
          Your pay {formatPence(rate.payPencePerHour)} an hour · materials markup{' '}
          {rate.materialsMarkupPercent}% · {rate.fromProfile ? 'from your profile' : 'set by Handy'}, not
          changed here
        </p>
      )}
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
          <div className="hq-materials">
            <span className="hq-ey">Materials</span>
            <div className="hq-material-pills" aria-label={`Materials for ${line.description}`}>
              {line.materials.length ? (
                line.materials.map((material) => (
                  <button type="button" key={material.key} onClick={() => setMaterialsOpen(true)}>
                    {materialLabel(material)}
                  </button>
                ))
              ) : (
                <span className="hs-mut">None yet</span>
              )}
            </div>
            <RoundButton
              aria-label={`Edit materials for ${line.description}`}
              onClick={() => setMaterialsOpen(true)}
            >
              <OutlineIcon>
                <path d="M12 5v14M5 12h14" />
              </OutlineIcon>
            </RoundButton>
          </div>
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
                            disabled={material.quantity >= 500}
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
function PersistedQuoteCheck({
  storageKey,
  jobId,
  view,
  onReload,
}: {
  storageKey: string;
  jobId: string;
  view: HandymanQuoteView;
  onReload?: () => Promise<void>;
}) {
  const me = useRoute('me');
  const thread = useRoute('handymanThread', { jobId });
  const { setNotice } = useQuoteSendNotice();
  const [checking, setChecking] = useState(false);
  const [conversationOpen, setConversationOpen] = useState(false);
  const [unsureOpen, setUnsureOpen] = useState(false);
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const sheet = useRoute('jobSheet', { jobId });
  const customerName = sheet.data?.visit?.customerName ?? thread.data?.customerName;
  const decide = usePost('handymanQuoteDecision', { jobId }, ['handymanQuote', 'handymanWork']);
  const preview = usePost('handymanQuotePreview', { jobId }, []);
  const upload = useJobFileUpload(jobId);
  const [forVersion, setForVersion] = useState(view.versionId);
  const [forEditable, setForEditable] = useState(view.editable);
  const [saved] = useState(() => readReview(storageKey, view));
  const [page, setPage] = useState(saved?.page ?? 0);
  const track = useRef<HTMLDivElement>(null);
  const [drafts, setDrafts] = useState<DraftLine[]>(() => saved?.drafts ?? view.lines.map(toDraft));
  const [previewed, setPreviewed] = useState<{ payPence: number; needsBen: boolean; forBody: string } | null>(
    null,
  );
  const [updating, setUpdating] = useState(false);
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(() => new Set());
  if (view.editable !== forEditable || (view.versionId !== forVersion && !decide.isPending && !decide.data)) {
    const restored = readReview(storageKey, view);
    setForVersion(view.versionId);
    setForEditable(view.editable);
    setPreviewed(null);
    setUpdating(false);
    setUnsureOpen(false);
    setConversationOpen(false);
    setConfirmed(new Set());
    setDrafts(restored?.drafts ?? view.lines.map(toDraft));
    setPage(restored?.page ?? 0);
  }
  useEffect(() => {
    if (view.versionId !== forVersion) return;
    try {
      if (decide.data || !view.editable) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, JSON.stringify({ drafts, page }));
    } catch {
      return;
    }
  }, [storageKey, drafts, page, decide.data, view.editable, view.versionId, forVersion]);

  useLayoutEffect(() => {
    const node = track.current;
    if (node) node.scrollLeft = page * node.clientWidth;
  }, [page, view.versionId, drafts.length]);

  const locked = !view.editable || checking || decide.isPending || decide.data != null;
  const body = useMemo(() => decisionBody(view, drafts), [view, drafts]);
  const changed = 'lines' in body;
  const ask = preview.mutateAsync;

  useEffect(() => {
    if (decide.isPending) return undefined;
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
          setPreviewed({ ...priced, forBody: JSON.stringify(body) });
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
  }, [body, changed, locked, ask, previewAttempt, decide.isPending]);

  const currentPreview = previewed?.forBody === JSON.stringify(body) ? previewed : null;
  const outside = drafts.some(needsBen) || currentPreview?.needsBen === true;
  const capped = drafts.find((line) => !needsBen(line) && atMost(line));
  const pay = decide.data?.payPence ?? (changed ? currentPreview?.payPence : view.payPence);
  const photos = (sheet.data?.photos ?? []).flatMap((photo, index) =>
    photo.url && (photo.kind === 'customer_photo' || photo.kind === 'customer_video')
      ? [
          {
            url: photo.url,
            label: `Job ${photo.kind === 'customer_video' ? 'video' : 'photo'} ${index + 1}`,
            kind: photo.kind === 'customer_video' ? ('video' as const) : ('photo' as const),
          },
        ]
      : [],
  );
  // Quoting from her words: she has sent nothing, or nothing he can open on the job sheet.
  const noMedia = photos.length === 0 && (view.withoutMedia === true || sheet.data !== undefined);
  const toConfirm = noMedia ? drafts.flatMap(confirmKeys) : [];
  const unconfirmed = toConfirm.filter((key) => !confirmed.has(key)).length;
  const submit = (request: Record<string, unknown>) => {
    if (locked || drafts.length === 0 || drafts.some((line) => line.concern) || unconfirmed > 0) return;
    decide.mutate(request, {
      onSuccess: (result) => {
        setNotice({
          jobId,
          result,
          ...(customerName ? { customerName } : {}),
        });
        try {
          localStorage.removeItem(storageKey);
        } catch {
          return;
        }
      },
    });
  };
  const askBen = (line: DraftLine) => {
    if (decide.isPending || line.stepMinutes == null) return;
    const asked = drafts.map((item) =>
      item.lineKey === line.lineKey
        ? { ...item, minutes: Math.min(MAX_MINUTES, item.minutes + line.stepMinutes!) }
        : item,
    );
    setDrafts(asked);
    submit(decisionBody(view, asked));
  };

  const go = (next: number) => {
    setPage(next);
  };
  const review = page >= drafts.length;
  const active = drafts[page];
  const unresolved = drafts.filter((line) => line.concern);
  const markConcern = (reason: string) => {
    if (!active || locked) return;
    setDrafts((current) =>
      current.map((line) =>
        line.lineKey === active.lineKey ? { ...line, concern: reason, reviewed: false } : line,
      ),
    );
    setUnsureOpen(false);
    go(Math.min(page + 1, drafts.length));
  };
  if (decide.data)
    return (
      <div className="hq-review">
        <QuoteSent
          notice={{
            jobId,
            result: decide.data,
            ...(customerName ? { customerName } : {}),
          }}
        />
      </div>
    );
  return (
    <div className="hq-review">
      <header className="hq-top">
        <span className="hq-who">
          {customerName ?? 'Check the quote'}
          {sheet.data?.job.area ? ` · ${sheet.data.job.area}` : ''}
        </span>
        <nav className={`hs-page-dots${drafts.length > 4 ? ' hq-many' : ''}`} aria-label="Quote pages">
          {drafts.length > 4 && (
            <span className="hq-page-count" aria-live="polite">
              {review ? 'Quote' : `${page + 1} / ${drafts.length}`}
            </span>
          )}
          {drafts.map((line, index) => (
            <button
              key={line.lineKey}
              type="button"
              aria-label={`Line ${index + 1}: ${line.description}`}
              aria-current={page === index ? 'step' : undefined}
              onClick={() => go(index)}
            >
              <i className={line.concern ? 'hq-unsure-dot' : undefined} />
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
        <div className="hq-contact">
          {thread.data && (
            <RoundButton aria-label="Conversation" onClick={() => setConversationOpen(true)}>
              <OutlineIcon>
                <path d="M4 5h16v11H9l-5 4z" />
              </OutlineIcon>
            </RoundButton>
          )}
          {thread.data && <CallButton jobId={jobId} hint={false} round />}
          <Link href="/work" className="hs-round" aria-label="Back to my work">
            <OutlineIcon>
              <path d="M9 6l-6 6 6 6M3 12h18" />
            </OutlineIcon>
          </Link>
        </div>
      </header>
      {view.pendingDecision && (
        <p className="hq-banner" role="status">
          Ben is checking a change.
        </p>
      )}
      {noMedia && view.editable && (
        <section className="hq-banner hq-no-media" aria-label="No photos">
          <p>
            <b>No photos – quoting from description.</b> Check every assumption before you send.
          </p>
          <AskForPhotos jobId={jobId} versionId={view.versionId} />
        </section>
      )}
      {!view.editable && (
        <p className="hq-banner">
          {view.linkSent === false
            ? 'Approved. The customer link has not been sent.'
            : 'This quote has gone to the customer.'}
        </p>
      )}
      {decide.isError && (
        <div className="hq-banner">
          <p role="alert">
            We could not confirm that change. Your draft is still here. Check the quote status before
            retrying.
          </p>
          {onReload && (
            <Button
              variant="ghost"
              busy={checking}
              onClick={() => {
                setChecking(true);
                void onReload()
                  .then(
                    () => decide.reset(),
                    () => undefined,
                  )
                  .finally(() => setChecking(false));
              }}
            >
              Reload quote status
            </Button>
          )}
        </div>
      )}
      <div
        className="hs-quote-track hq-track"
        ref={track}
        onScroll={(event) => {
          const node = event.currentTarget;
          if (node.clientWidth) setPage(Math.round(node.scrollLeft / node.clientWidth));
        }}
      >
        {drafts.map((line, index) => (
          <div
            className="hs-quote-slide hq-slide"
            key={`${line.lineKey}:${view.editable}`}
            aria-hidden={page !== index}
            {...(page !== index ? { inert: '' } : {})}
          >
            <LineEditor
              line={line}
              photos={photos}
              onUnsure={markConcern}
              onNeedInfo={() => setUnsureOpen(true)}
              onReady={() => {
                setDrafts((current) =>
                  current.map((item) =>
                    item.lineKey === line.lineKey ? { ...item, concern: undefined, reviewed: true } : item,
                  ),
                );
                go(index + 1);
              }}
              position={index + 1}
              of={drafts.length}
              catalogue={view.catalogue}
              locked={locked}
              onChange={(next) =>
                setDrafts((current) => current.map((item) => (item.lineKey === next.lineKey ? next : item)))
              }
              rate={rateOf(view, line.lineKey)}
              onUpload={(file) => upload(file, 'receipt')}
            />
          </div>
        ))}
        <div
          className="hs-quote-slide hq-finished hs-stack"
          aria-hidden={!review}
          {...(!review ? { inert: '' } : {})}
        >
          {unresolved.length > 0 && (
            <section className="hq-review-flags" aria-label="Needs more information">
              <h2>Needs more information</h2>
              {unresolved.map((line) => (
                <button type="button" key={line.lineKey} onClick={() => go(drafts.indexOf(line))}>
                  {line.description}
                  <span>{line.concern}</span>
                </button>
              ))}
              <p>
                Keep this quote unsent until you are happy with every line. These checks are saved on this
                device for this quote version.
              </p>
            </section>
          )}
          {toConfirm.length > 0 && view.editable && (
            <section className="hq-review-flags hq-confirm" aria-label="Assumptions to confirm">
              <h2>No photos: confirm what you are pricing</h2>
              <p>The customer sees these as what the price assumes. Tick each one you have checked.</p>
              {drafts.map((line) => (
                <fieldset key={line.lineKey}>
                  <legend>{line.description}</legend>
                  {confirmKeys(line).map((key, index) => (
                    <label key={key}>
                      <input
                        type="checkbox"
                        checked={confirmed.has(key)}
                        disabled={locked}
                        onChange={(event) => {
                          const next = new Set(confirmed);
                          if (event.target.checked) next.add(key);
                          else next.delete(key);
                          setConfirmed(next);
                        }}
                      />
                      <span>{line.assumptions[index] ?? 'Priced from the description alone'}</span>
                    </label>
                  ))}
                </fieldset>
              ))}
              <p>Something wrong? Ask for photos, or ask Ben to change the wording.</p>
            </section>
          )}
          <div className="hs-quote-paper" aria-label="Your quote">
            <header className="hs-paper-head">
              <Wordmark />
              <h2>QUOTE</h2>
            </header>
            {me.data && (
              <div className="hs-row">
                <Avatar
                  size={48}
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
            {customerName && (
              <p>
                For {customerName}
                {sheet.data?.job.area && ` · ${sheet.data.job.area}`}
              </p>
            )}
            {drafts.length ? (
              drafts.map((line, index) => (
                <div className="hq-paper-line" key={line.lineKey}>
                  <button type="button" className="hs-material-row" onClick={() => go(index)}>
                    <span>
                      {line.description}
                      {line.materials.length > 0 && (
                        <small>{line.materials.map(materialLabel).join(', ')}</small>
                      )}
                    </span>
                    <b>{minutesLabel(line.minutes)}</b>
                  </button>
                  {line.assumptions.length > 0 && (
                    <details>
                      <summary>Assumptions</summary>
                      <ul>
                        {line.assumptions.map((note) => (
                          <li key={note}>{note}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              ))
            ) : (
              <Empty title="Nothing on this quote" />
            )}
            {drafts.some((line) => line.notIncluded.length > 0) && (
              <section className="hs-quote-notes" aria-label="Not included">
                <h3>Not included</h3>
                <ul>
                  {[...new Set(drafts.flatMap((line) => line.notIncluded))].map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </section>
            )}
            <header className="hs-pay-card hs-stack hq-earnings">
              <p className="hq-ey">Your earnings · only you see this</p>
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
                    : 'Only you see your pay.'}
              </p>
            </header>
          </div>
          {view.editable && (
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
              {unconfirmed > 0 && (
                <p className="hs-tiny">
                  Tick {unconfirmed === 1 ? 'the last assumption' : `the ${unconfirmed} assumptions`} above to
                  send.
                </p>
              )}
              <Button
                size="lg"
                busy={decide.isPending || checking}
                disabled={
                  drafts.length === 0 ||
                  unresolved.length > 0 ||
                  unconfirmed > 0 ||
                  (changed && (updating || currentPreview == null))
                }
                onClick={() => submit(body)}
              >
                {outside ? 'Send to Ben first' : 'Send quote'}
              </Button>
              {changed && !updating && currentPreview == null && (
                <Button variant="ghost" onClick={() => setPreviewAttempt((attempt) => attempt + 1)}>
                  Retry pay preview
                </Button>
              )}
              {capped && (
                <Button
                  variant="ghost"
                  disabled={decide.isPending || unresolved.length > 0 || unconfirmed > 0}
                  onClick={() => askBen(capped)}
                >
                  Ask Ben
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
      {!review && active && (
        <footer className="hq-roundbar">
          <RoundButton
            className="hq-judge unsure"
            aria-label={`Not sure: need more info on ${active.description}`}
            disabled={locked}
            onClick={() => setUnsureOpen(true)}
          >
            <span aria-hidden="true">?</span>
          </RoundButton>
          <RoundButton
            className="hq-judge undo"
            aria-label="Undo: back one line"
            disabled={page === 0}
            onClick={() => go(page - 1)}
          >
            <OutlineIcon>
              <path d="M9 7l-5 5 5 5M4 12h11a5 5 0 0 1 0 10h-2" />
            </OutlineIcon>
          </RoundButton>
          <RoundButton
            className="hq-judge ok"
            aria-label={`Looks right: ${active.description}`}
            disabled={locked}
            onClick={() => {
              setDrafts((current) =>
                current.map((line) =>
                  line.lineKey === active.lineKey ? { ...line, concern: undefined, reviewed: true } : line,
                ),
              );
              go(page + 1);
            }}
          >
            <OutlineIcon>
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            </OutlineIcon>
          </RoundButton>
        </footer>
      )}
      {unsureOpen && (
        <Sheet title="What needs checking?" onClose={() => setUnsureOpen(false)}>
          <p>{active?.description}</p>
          {['More information', 'A different fix', 'An assumption to check'].map((reason) => (
            <Button key={reason} variant="ghost" onClick={() => markConcern(reason)}>
              {reason}
            </Button>
          ))}
          <p>
            This saves a concern on this device and keeps your quote unsent. Information requests and
            alternative fixes are unavailable; nothing is sent to Ben or the customer.
          </p>
        </Sheet>
      )}
      {conversationOpen && (
        <Sheet title="Conversation" onClose={() => setConversationOpen(false)}>
          <JobMessages jobId={jobId} embedded />
        </Sheet>
      )}
    </div>
  );
}

export function QuoteCheck(props: {
  jobId: string;
  view: HandymanQuoteView;
  onReload?: () => Promise<void>;
}) {
  const me = useRoute('me');
  if (me.isPending) return <Loading label="Loading your review" />;
  if (!me.data) return <Failed what="your identity" onRetry={() => void me.refetch()} />;
  const storageKey = JSON.stringify([
    'quote-review',
    me.data.businessId,
    me.data.partyId,
    props.jobId,
    props.view.versionId,
  ]);
  return (
    <PersistedQuoteCheck
      key={JSON.stringify([me.data.businessId, me.data.partyId, props.jobId])}
      storageKey={storageKey}
      {...props}
    />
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
  return (
    <QuoteCheck
      jobId={jobId}
      view={quote.data}
      onReload={async () => {
        const result = await quote.refetch();
        if (result.isError) throw result.error;
      }}
    />
  );
}
