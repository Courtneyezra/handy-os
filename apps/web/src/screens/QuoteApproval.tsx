/**
 * The handyman's quote, the second state of the one job page, on one screen: the job's photos, the
 * lines as a plain list, and a tape measure he sets each line's time on. The lines and their wording
 * are the quote's; he changes a line's time and its materials and nothing else (PRD requirement 17),
 * and the engine prices the result. His rate an hour and the materials markup are not shown, and
 * neither is the customer's price: his pay is the only money on the screen.
 *
 * He sets his own time first. Every line he can time starts at nothing, and only once he lets go on
 * a line does the usual range show, on the tape and on the line's small rail. A time far outside it
 * asks what is different about the job, from six icons. When every line has a time, his pay shows
 * with "Send quote"; that opens one short sheet (what to confirm, the welcome gift, what is not
 * included) whose button is the only thing that sends.
 *
 * With no photo or video from the customer that he can open, he is quoting from her description: the
 * screen says so, he asks her for photos by message or call, and he ticks every assumption before
 * the quote goes.
 *
 * When the draft is wrong (the fix, missing work, an assumption) he does not patch it here: he sends
 * it back with a note, it is redrafted, and the redraft comes back to him to check (PRD requirement
 * 14). A line with no estimate, a line he passes over, or a time outside the server's envelope
 * (packages/domain/src/envelope.ts) puts the quote on Ben's queue, and nothing reaches the customer
 * until Ben has decided it.
 */
import {
  MAX_LINE_MINUTES,
  VISIT_REASONS,
  type HandymanQuoteLine,
  type HandymanQuoteView,
  type QuoteSendBackReason,
  type TimeChangeReason,
  type VisitReason,
} from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button, OutlineIcon, RoundButton, Sheet } from '@handy-os/ui';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { z } from 'zod';
import { LIVE_REFRESH_MS, useJobFileUpload, usePost, useRoute } from '../api/hooks';
import { CardsSkeleton } from '../ui/skeleton';
import { Failed } from '../ui/states';
import { JobMessages } from './JobMessages';
import { CallButton } from './CallButton';
import { materialRequest, ReceiptForm } from './ReceiptForm';
import { QuotePhotos } from './QuotePhotos';
import { QuoteSent, useQuoteSendNotice } from './QuoteSent';
import { QuoteTape, TimeRail, timeWords } from './QuoteTape';
import { CUSTOMER_LEAD_WORDS, CUSTOMER_VERSION_WORDS, VISIT_WHY_WORDS } from './handymanWords';
import './quote-review.css';

/** How often a quote that was sent back is read again, until its redraft stands. */
const REDRAFT_POLL_MS = 5_000;
/** After he sets a line, the next line he has not set comes up this long after. */
const ADVANCE_MS = 500;
/** After he sets a line far from the usual time, "What's different?" comes up this long after. */
const ASK_MS = 300;

interface DraftMaterial {
  key: string;
  skuCode: string | null;
  name: string;
  quantity: number;
  receipt: boolean;
  receiptDocumentId?: string;
  receiptUnitPence?: number;
  /** Priced from a shelf or web price photo: the receipt is owed once he buys it. */
  pricePhoto?: boolean;
  /** An allowance for a part the price list does not hold. Shown read-only, never sent back in an edit. */
  estimate?: boolean;
  /** The customer supplies it: nothing is charged and he does not buy it. */
  customerSupplies?: boolean;
}

interface DraftLine {
  lineKey: string;
  description: string;
  assumptions: string[];
  notIncluded: string[];
  /** What the customer reads under "What we'll do". Read-only here: the wording is the quote's. */
  steps: string[];
  minutes: number;
  aiMinutes: number | null;
  stepMinutes: number | null;
  allowedLowMinutes: number | null;
  allowedHighMinutes: number | null;
  materials: DraftMaterial[];
  confidence: HandymanQuoteLine['confidence'];
  changedInRedraft: boolean;
  /** He has set this line's time himself. Until he has, its time is not shown. */
  set?: boolean;
  /** What he said is different about the job, when his time is far from the usual one. */
  reason?: TimeChangeReason;
  /** He sent this line to Ben rather than stand behind it himself. */
  forBen?: boolean;
}

const TIME_CHANGE_REASON = z.enum(['access', 'surface', 'more_work', 'materials', 'other']);

const savedReviewSchema = z.object({
  drafts: z.array(
    z.object({
      lineKey: z.string(),
      description: z.string(),
      assumptions: z.array(z.string()),
      notIncluded: z.array(z.string()),
      steps: z.array(z.string()).default([]),
      minutes: z.number().int().positive().max(MAX_LINE_MINUTES),
      aiMinutes: z.number().nullable(),
      stepMinutes: z.number().nullable(),
      allowedLowMinutes: z.number().nullable(),
      allowedHighMinutes: z.number().nullable(),
      set: z.boolean().optional(),
      reason: TIME_CHANGE_REASON.optional(),
      forBen: z.boolean().optional(),
      materials: z.array(
        z.object({
          key: z.string(),
          skuCode: z.string().nullable(),
          name: z.string(),
          quantity: z.number().positive(),
          receipt: z.boolean(),
          receiptDocumentId: z.string().optional(),
          receiptUnitPence: z.number().optional(),
          pricePhoto: z.boolean().optional(),
          estimate: z.boolean().optional(),
          customerSupplies: z.boolean().optional(),
        }),
      ),
    }),
  ),
  active: z.number().int().nonnegative().optional(),
});

/** Every line he times: each either-or option follows the line it would replace. */
const everyLine = (view: HandymanQuoteView): HandymanQuoteLine[] =>
  view.lines.flatMap((line) => [
    line,
    ...(view.alternatives ?? []).filter((option) => option.insteadOfLineKey === line.lineKey),
  ]);

function readReview(key: string, view: HandymanQuoteView) {
  if (!view.editable) return null;
  const asked = everyLine(view);
  try {
    const parsed = savedReviewSchema.parse(JSON.parse(localStorage.getItem(key) ?? 'null'));
    // What the draft says about each line is the view's, never the saved copy's.
    const saved = {
      ...parsed,
      drafts: parsed.drafts.map((line) => {
        const base = asked.find((item) => item.lineKey === line.lineKey);
        return {
          ...line,
          confidence: base?.confidence ?? null,
          changedInRedraft: base?.changedInRedraft === true,
        };
      }),
    };
    const keys = saved.drafts.map((line) => line.lineKey);
    if (
      keys.length !== asked.length ||
      new Set(keys).size !== keys.length ||
      asked.some((line) => !keys.includes(line.lineKey)) ||
      (saved.active ?? 0) >= Math.max(1, saved.drafts.length)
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
  }${material.receipt ? (material.pricePhoto ? ' price photo · receipt owed' : ' receipt photo') : ''}${
    material.estimate ? ` · ${ALLOWANCE_WORDS}` : ''
  }${material.customerSupplies ? ` · ${CUSTOMER_SUPPLIES_WORDS}` : ''}`;

/** An allowance is the quote's estimate for a part with no price-list row: he reads it, he does not edit it. */
const ALLOWANCE_WORDS = 'Allowance (estimate)';
const CUSTOMER_SUPPLIES_WORDS = 'Customer supplies';

const materialKey = (material: DraftMaterial): string =>
  material.estimate
    ? `estimate:${material.name}:${material.quantity}`
    : material.receipt
      ? `receipt:${material.receiptDocumentId ?? material.name}:${material.quantity}`
      : `sku:${material.skuCode}:${material.quantity}`;

function toDraft(line: HandymanQuoteLine): DraftLine {
  return {
    lineKey: line.lineKey,
    description: line.description,
    assumptions: line.assumptions ?? [],
    notIncluded: line.notIncluded ?? [],
    steps: line.steps ?? [],
    minutes: line.minutes,
    aiMinutes: line.aiMinutes,
    stepMinutes: line.stepMinutes,
    allowedLowMinutes: line.allowedLowMinutes,
    allowedHighMinutes: line.allowedHighMinutes,
    materials: line.materials.map((material) => ({
      key: material.estimate
        ? `estimate:${material.name}`
        : material.receipt
          ? `receipt:${material.receiptDocumentId ?? material.name}`
          : `sku:${material.skuCode}`,
      skuCode: material.skuCode,
      name: material.name,
      quantity: material.quantity,
      receipt: material.receipt,
      ...(material.receiptDocumentId ? { receiptDocumentId: material.receiptDocumentId } : {}),
      ...(material.receiptUnitPence ? { receiptUnitPence: material.receiptUnitPence } : {}),
      ...(material.pricePhoto ? { pricePhoto: true } : {}),
      ...(material.estimate ? { estimate: true } : {}),
      ...(material.customerSupplies ? { customerSupplies: true } : {}),
    })),
    confidence: line.confidence ?? null,
    changedInRedraft: line.changedInRedraft === true,
  };
}

/** How sure the draft was of a line, in his words. Nothing is said of a line it was sure of. */
const CONFIDENCE_WORDS: Record<'low' | 'medium', string> = {
  low: 'The draft was unsure of this line',
  medium: 'The draft was fairly sure of this line',
};

/** How much an open question could move the quote. */
const IMPACT_WORDS: Record<'high' | 'medium' | 'low', string> = {
  high: 'Could change the quote a lot',
  medium: 'Could change the quote',
  low: 'A small difference',
};

/** What he can say is wrong when he sends the draft back. */
const SEND_BACK_REASONS: { reason: QuoteSendBackReason; label: string }[] = [
  { reason: 'wrong_fix', label: 'Wrong fix' },
  { reason: 'missing_work', label: 'Missing work' },
  { reason: 'wrong_assumption', label: 'An assumption is wrong' },
  { reason: 'other', label: 'Something else' },
];

/** What is different about the job, as six icons; "Usual" puts the line back to the usual time. */
const DIFFERENCES: { reason: TimeChangeReason | 'usual'; label: string; name: string; icon: ReactNode }[] = [
  { reason: 'access', label: 'Access', name: 'Access is awkward', icon: <path d="M4 19h4v-4h4v-4h4V7h4" /> },
  {
    reason: 'surface',
    label: 'Surface',
    name: 'The wall or surface',
    icon: <path d="M3 6h18v12H3zM3 12h18M9 6v6M15 12v6" />,
  },
  {
    reason: 'more_work',
    label: 'More work',
    name: 'More work than described',
    icon: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 8v8M8 12h8" />
      </>
    ),
  },
  {
    reason: 'materials',
    label: 'Materials',
    name: 'A trip for materials',
    icon: (
      <>
        <path d="M3 7h11v9H3zM14 10h4l3 3v3h-7z" />
        <circle cx="7" cy="18" r="1.6" />
        <circle cx="17.5" cy="18" r="1.6" />
      </>
    ),
  },
  {
    reason: 'other',
    label: 'Other',
    name: 'Something else',
    icon: (
      <>
        <circle cx="6" cy="12" r="1.4" />
        <circle cx="12" cy="12" r="1.4" />
        <circle cx="18" cy="12" r="1.4" />
      </>
    ),
  },
  {
    reason: 'usual',
    label: 'Usual',
    name: 'Nothing, use the usual time',
    icon: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  },
];

interface SendBackAsk {
  reason?: QuoteSendBackReason;
  /** The line it is about; absent for the whole quote. */
  lineKey?: string;
}

/**
 * He sends the draft back: what is wrong, the line, and his note. It is redrafted from the note and
 * the redraft comes back here. Nothing goes to the customer or to Ben.
 */
function SendBackSheet({
  jobId,
  versionId,
  lines,
  nameOf,
  ask,
  onClose,
  onVisit,
}: {
  jobId: string;
  versionId: string;
  lines: readonly DraftLine[];
  nameOf: (line: DraftLine) => string;
  ask: SendBackAsk;
  onClose: () => void;
  /** He cannot say what is wrong without seeing the job: tell Ben instead. */
  onVisit: (lineKey?: string) => void;
}) {
  const [reason, setReason] = useState<QuoteSendBackReason | undefined>(ask.reason);
  const [lineKey, setLineKey] = useState(ask.lineKey ?? '');
  const [note, setNote] = useState('');
  const send = usePost('handymanQuoteSendBack', { jobId }, ['handymanQuote', 'handymanWork']);
  const ready = reason !== undefined && note.trim() !== '';
  return (
    <Sheet title="What's wrong?" onClose={onClose}>
      <div className="hq-reasons" role="group" aria-label="What is wrong">
        {SEND_BACK_REASONS.map((item) => (
          <button
            key={item.reason}
            type="button"
            aria-pressed={reason === item.reason}
            onClick={() => setReason(item.reason)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <label className="hs-stack">
        Which line
        <select className="hs-field" value={lineKey} onChange={(event) => setLineKey(event.target.value)}>
          {lines.map((line) => (
            <option key={line.lineKey} value={line.lineKey}>
              {nameOf(line)}
            </option>
          ))}
          <option value="">The whole quote</option>
        </select>
      </label>
      <label className="hs-stack">
        Your note
        <textarea
          className="hs-field hq-note"
          rows={4}
          maxLength={1500}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="What the job really needs: the fix, the time, the parts."
        />
      </label>
      <p className="hs-tiny">
        The quote is redrafted from your note, and it comes back here for you to check. Nothing goes to the
        customer.
      </p>
      {send.isError && <p role="alert">That did not go. Your note is still here. Try again.</p>}
      <Button
        disabled={!ready}
        busy={send.isPending}
        onClick={() =>
          send.mutate(
            { versionId, reason, ...(lineKey ? { lineKey } : {}), note: note.trim() },
            { onSuccess: onClose },
          )
        }
      >
        Send back for a redraft
      </Button>
      <Button variant="ghost" onClick={() => onVisit(lineKey || undefined)}>
        I need to see it first
      </Button>
    </Sheet>
  );
}

/**
 * He cannot price it without seeing the job: why, and the line. A card goes to Ben, who decides per
 * job; the draft waits until he does. Nothing goes to the customer, and no visit is booked here.
 */
function VisitSheet({
  jobId,
  versionId,
  lines,
  nameOf,
  lineKey: initialLine,
  onClose,
}: {
  jobId: string;
  versionId: string;
  lines: readonly DraftLine[];
  nameOf: (line: DraftLine) => string;
  lineKey?: string;
  onClose: () => void;
}) {
  const [why, setWhy] = useState<VisitReason | undefined>(undefined);
  const [lineKey, setLineKey] = useState(initialLine ?? '');
  const flag = usePost('handymanQuoteVisit', { jobId }, ['handymanQuote', 'handymanWork']);
  return (
    <Sheet title="Need to see it first?" onClose={onClose}>
      <div className="hq-reasons" role="group" aria-label="Why you need to see it">
        {VISIT_REASONS.map((reason) => (
          <button key={reason} type="button" aria-pressed={why === reason} onClick={() => setWhy(reason)}>
            {VISIT_WHY_WORDS[reason]}
          </button>
        ))}
      </div>
      <label className="hs-stack">
        Which line
        <select className="hs-field" value={lineKey} onChange={(event) => setLineKey(event.target.value)}>
          {lines.map((line) => (
            <option key={line.lineKey} value={line.lineKey}>
              {nameOf(line)}
            </option>
          ))}
          <option value="">The whole job</option>
        </select>
      </label>
      <p className="hs-tiny">
        Ben decides whether it needs a visit. Your quote waits until he does, and nothing goes to the
        customer.
      </p>
      {flag.isError && <p role="alert">That did not go. Ben has not been told. Try again.</p>}
      <Button
        disabled={why === undefined}
        busy={flag.isPending}
        onClick={() =>
          flag.mutate({ versionId, why, ...(lineKey ? { lineKey } : {}) }, { onSuccess: onClose })
        }
      >
        Tell Ben
      </Button>
    </Sheet>
  );
}

/** The draft's open questions: what it could not settle, and how much each could move the quote. */
function OpenQuestions({ questions }: { questions: NonNullable<HandymanQuoteView['openQuestions']> }) {
  return (
    <ul className="hq-questions">
      {questions.map((item) => (
        <li key={item.question}>
          <span>{item.question}</span>
          <small className={`hq-impact ${item.impact}`}>{IMPACT_WORDS[item.impact]}</small>
        </li>
      ))}
    </ul>
  );
}

/** A line he can time: it has an estimate to measure his time against. */
const timeable = (line: DraftLine): boolean => line.aiMinutes != null && line.stepMinutes != null;

/** A line with no estimate has nothing to measure his time against, so Ben finishes it. */
const needsBen = (line: DraftLine): boolean => !timeable(line);

/** A line Ben is to finish: he sent it over, or nothing estimated it. */
const isForBen = (line: DraftLine): boolean => line.forBen === true || needsBen(line);

/** Why a line goes to Ben, in his words. */
function benWords(line: DraftLine): string {
  if (needsBen(line)) return 'There is no estimate to measure this time against.';
  return 'You sent this line to Ben.';
}

/**
 * His time is far from the usual time: outside the usual range, and at least an hour or half the
 * usual time away from it, whichever is more. Only then is he asked what is different.
 */
export function farFromUsual(line: {
  minutes: number;
  aiMinutes: number | null;
  allowedLowMinutes: number | null;
  allowedHighMinutes: number | null;
}): boolean {
  if (line.aiMinutes == null) return false;
  const outside =
    line.allowedLowMinutes == null || line.allowedHighMinutes == null
      ? true
      : line.minutes < line.allowedLowMinutes || line.minutes > line.allowedHighMinutes;
  return outside && Math.abs(line.minutes - line.aiMinutes) >= Math.max(60, line.aiMinutes * 0.5);
}

/** The line still waits on him: no time yet, or a time far from the usual with no word on why. */
const waiting = (line: DraftLine): boolean =>
  timeable(line) && line.forBen !== true && (!line.set || (farFromUsual(line) && !line.reason));

function sameMaterials(left: readonly DraftMaterial[], right: readonly DraftMaterial[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((material, index) => materialKey(material) === materialKey(right[index]!));
}

/**
 * The post body: the version alone when nothing changed, otherwise only the lines that did, the
 * lines he sent to Ben by key, and why a changed time is far from the usual one.
 */
function decisionBody(view: HandymanQuoteView, drafts: readonly DraftLine[]): Record<string, unknown> {
  const reasons: { lineKey: string; reason: TimeChangeReason }[] = [];
  const lines = drafts.flatMap((line) => {
    const base = everyLine(view).find((item) => item.lineKey === line.lineKey);
    // An allowance is the quote's own: the server keeps it through an edit, so it is neither compared nor sent.
    const baseMaterials: DraftMaterial[] = (base?.materials ?? [])
      .filter((material) => material.estimate !== true)
      .map((material) => ({
        key: '',
        skuCode: material.skuCode,
        name: material.name,
        quantity: material.quantity,
        receipt: material.receipt,
        ...(material.receiptDocumentId ? { receiptDocumentId: material.receiptDocumentId } : {}),
        ...(material.receiptUnitPence ? { receiptUnitPence: material.receiptUnitPence } : {}),
      }));
    const minutesChanged = line.minutes !== base?.minutes;
    const editable = line.materials.filter((material) => material.estimate !== true);
    const materialsChanged = !sameMaterials(baseMaterials, editable);
    if (!minutesChanged && !materialsChanged) return [];
    if (minutesChanged && line.reason && farFromUsual(line))
      reasons.push({ lineKey: line.lineKey, reason: line.reason });
    return [
      {
        lineKey: line.lineKey,
        ...(minutesChanged ? { minutes: line.minutes } : {}),
        ...(materialsChanged ? { materials: editable.map(materialRequest) } : {}),
      },
    ];
  });
  const sendToBen = drafts.filter((line) => line.forBen === true).map((line) => line.lineKey);
  return {
    versionId: view.versionId,
    ...(lines.length ? { lines } : {}),
    ...(sendToBen.length ? { sendToBen } : {}),
    ...(reasons.length ? { timeReasons: reasons } : {}),
  };
}

/** What he ticks on a quote with no photos: each assumption, or the line itself when it states none. */
const confirmKeys = (line: DraftLine): string[] =>
  line.assumptions.length
    ? line.assumptions.map((_, index) => `${line.lineKey}:${index}`)
    : [`${line.lineKey}:description`];

const back = (
  <Link href="/work" className="hs-tap">
    Back
  </Link>
);

/** The materials on a line: from the price list by quantity, or with a price photo. */
function MaterialsEditor({
  line,
  catalogue,
  onChange,
  onUpload,
}: {
  line: DraftLine;
  catalogue: HandymanQuoteView['catalogue'];
  onChange: (line: DraftLine) => void;
  onUpload: (file: File) => Promise<{ documentId: string }>;
}) {
  const [query, setQuery] = useState('');
  const [browse, setBrowse] = useState(false);
  const needle = query.trim().toLowerCase();
  const onLine = line.materials.filter(
    (material) => !material.estimate && !material.receipt && material.skuCode !== null,
  );
  const receipts = line.materials.filter((material) => material.receipt && !material.estimate);
  const allowances = line.materials.filter((material) => material.estimate);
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

  return (
    <section className="hs-mat" aria-label={`Materials for ${line.description}`}>
      <h3 className="hq-ey">Materials</h3>
      {onLine.length + receipts.length + allowances.length === 0 ? (
        <p className="hs-tiny hs-mut">No materials yet.</p>
      ) : (
        <ul className="hs-mat-on">
          {onLine.map((material) => (
            <li key={material.key}>
              <span>
                {material.name}
                {material.customerSupplies && (
                  <small className="hs-tiny hs-mut"> · {CUSTOMER_SUPPLIES_WORDS}</small>
                )}
              </span>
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
          {allowances.map((material) => (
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
                <Button variant="line" size="sm" block={false} onClick={() => setQuantity(item.skuCode, 1)}>
                  <span aria-hidden="true">Add</span>
                  <span className="hs-sr">Add {item.name}</span>
                </Button>
              </li>
            ))}
          </ul>
        ))}
      <details className="hs-disc">
        <summary>Not on the list? Add it with a price photo</summary>
        <ReceiptForm
          intro={false}
          proof="price_photo"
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
                  pricePhoto: true,
                },
              ],
            });
          }}
        />
      </details>
    </section>
  );
}

/** One line's details: what it assumes, what will be done, what is not included, its materials. */
function LineSheet({
  line,
  name,
  locked,
  catalogue,
  onChange,
  onUpload,
  onToggleBen,
  onClose,
}: {
  line: DraftLine;
  name: string;
  locked: boolean;
  catalogue: HandymanQuoteView['catalogue'];
  onChange: (line: DraftLine) => void;
  onUpload: (file: File) => Promise<{ documentId: string }>;
  onToggleBen: () => void;
  onClose: () => void;
}) {
  return (
    <Sheet title={name} onClose={onClose}>
      {(line.changedInRedraft || line.confidence === 'low' || line.confidence === 'medium') && (
        <p className="hq-chips">
          {line.changedInRedraft && <span className="hq-chip changed">Changed in the redraft</span>}
          {(line.confidence === 'low' || line.confidence === 'medium') && (
            <span className={`hq-chip ${line.confidence}`}>{CONFIDENCE_WORDS[line.confidence]}</span>
          )}
        </p>
      )}
      {isForBen(line) && (
        <p className="hs-flag">
          <b>Goes to Ben.</b> <span>{benWords(line)}</span>
        </p>
      )}
      {locked ? (
        line.materials.length > 0 && (
          <section className="hq-detail" aria-label={`Materials for ${line.description}`}>
            <h3 className="hq-ey">Materials</h3>
            <ul>
              {line.materials.map((material) => (
                <li key={material.key}>{materialLabel(material)}</li>
              ))}
            </ul>
          </section>
        )
      ) : (
        <MaterialsEditor line={line} catalogue={catalogue} onChange={onChange} onUpload={onUpload} />
      )}
      {line.assumptions.length > 0 && (
        <section className="hq-detail" aria-label="Assumptions">
          <h3 className="hq-ey">Assumptions</h3>
          <ul>
            {line.assumptions.map((assumption) => (
              <li key={assumption}>{assumption}</li>
            ))}
          </ul>
        </section>
      )}
      {line.steps.length > 0 && (
        <section className="hq-detail" aria-label="What we’ll do">
          <h3 className="hq-ey">What we’ll do</h3>
          <ol>
            {line.steps.map((step, index) => (
              <li key={`${index}-${step}`}>{step}</li>
            ))}
          </ol>
        </section>
      )}
      {line.notIncluded.length > 0 && (
        <section className="hq-detail" aria-label="Not included on this line">
          <h3 className="hq-ey">Not included</h3>
          <ul>
            {line.notIncluded.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>
      )}
      {!locked && timeable(line) && (
        <Button variant="ghost" onClick={onToggleBen}>
          {line.forBen ? 'Keep this line myself' : 'Pass this line to Ben'}
        </Button>
      )}
      <Button onClick={onClose}>Done</Button>
    </Sheet>
  );
}

/** "What's different?": one row of six icons. */
function DifferenceSheet({
  line,
  name,
  onPick,
  onClose,
}: {
  line: DraftLine;
  name: string;
  onPick: (reason: TimeChangeReason | 'usual') => void;
  onClose: () => void;
}) {
  return (
    <Sheet title="What's different?" onClose={onClose}>
      <p className="hs-tiny">{name}</p>
      <div className="hq-differences" role="group" aria-label="What is different about this job">
        {DIFFERENCES.map((item) => (
          <button
            key={item.reason}
            type="button"
            className={item.reason === 'usual' ? 'usual' : undefined}
            aria-pressed={line.reason === item.reason}
            aria-label={
              item.reason === 'usual' ? `${item.name} of ${timeWords(line.aiMinutes ?? 0)}` : item.name
            }
            onClick={() => onPick(item.reason)}
          >
            <span>
              <OutlineIcon>{item.icon}</OutlineIcon>
            </span>
            {item.label}
          </button>
        ))}
      </div>
    </Sheet>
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
  const thread = useRoute('handymanThread', { jobId });
  const { setNotice } = useQuoteSendNotice();
  const [checking, setChecking] = useState(false);
  const [conversationOpen, setConversationOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendBack, setSendBack] = useState<SendBackAsk | null>(null);
  const [questionsOpen, setQuestionsOpen] = useState(false);
  const [visitFor, setVisitFor] = useState<{ lineKey?: string } | null>(null);
  const [detailsFor, setDetailsFor] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [live, setLive] = useState<{ lineKey: string; minutes: number } | null>(null);
  const [justSet, setJustSet] = useState<string | null>(null);
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const sheet = useRoute('jobSheet', { jobId });
  const customerName = sheet.data?.visit?.customerName ?? thread.data?.customerName;
  const customerFirst = customerName?.trim().split(/\s+/)[0];
  const decide = usePost('handymanQuoteDecision', { jobId }, ['handymanQuote', 'handymanWork']);
  const preview = usePost('handymanQuotePreview', { jobId }, []);
  const upload = useJobFileUpload(jobId);
  const [forVersion, setForVersion] = useState(view.versionId);
  const [forEditable, setForEditable] = useState(view.editable);
  const [saved] = useState(() => readReview(storageKey, view));
  const [drafts, setDrafts] = useState<DraftLine[]>(() => saved?.drafts ?? everyLine(view).map(toDraft));
  const firstWaiting = (lines: readonly DraftLine[]) => Math.max(0, lines.findIndex(waiting));
  const [active, setActive] = useState(() => saved?.active ?? firstWaiting(saved?.drafts ?? []));
  const [previewed, setPreviewed] = useState<{
    payPence: number;
    needsBen: boolean;
    welcomeGift: boolean;
    forBody: string;
  } | null>(null);
  const [updating, setUpdating] = useState(false);
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(() => new Set());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const later = (run: () => void, ms: number) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      run();
    }, ms);
  };
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  if (view.editable !== forEditable || (view.versionId !== forVersion && !decide.isPending && !decide.data)) {
    const restored = readReview(storageKey, view);
    const next = restored?.drafts ?? everyLine(view).map(toDraft);
    setForVersion(view.versionId);
    setForEditable(view.editable);
    setPreviewed(null);
    setUpdating(false);
    setSendBack(null);
    setQuestionsOpen(false);
    setVisitFor(null);
    setConversationOpen(false);
    setMoreOpen(false);
    setSending(false);
    setDetailsFor(null);
    setAsking(null);
    setLive(null);
    setConfirmed(new Set());
    setDrafts(next);
    setActive(restored?.active ?? firstWaiting(next));
  }
  useEffect(() => {
    if (view.versionId !== forVersion) return;
    try {
      if (decide.data || !view.editable) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, JSON.stringify({ drafts, active }));
    } catch {
      return;
    }
  }, [storageKey, drafts, active, decide.data, view.editable, view.versionId, forVersion]);

  const locked =
    !view.editable ||
    view.sentBack === true ||
    view.visitFlagged === true ||
    checking ||
    decide.isPending ||
    decide.data != null;
  // A quote he cannot change shows every time as it stands: there is nothing for him to set.
  const isSet = (line: DraftLine) => locked || line.set === true;
  const questions = view.openQuestions ?? [];
  const body = useMemo(() => decisionBody(view, drafts), [view, drafts]);
  // His pay does not depend on why a time moved, so the preview is asked without it.
  const previewBody = useMemo(
    () => Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'timeReasons')),
    [body],
  );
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
    const wait = setTimeout(() => {
      ask(previewBody).then(
        (priced) => {
          if (!current) return;
          setPreviewed({ ...priced, forBody: JSON.stringify(previewBody) });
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
      clearTimeout(wait);
    };
  }, [previewBody, changed, locked, ask, previewAttempt, decide.isPending]);

  const currentPreview = previewed?.forBody === JSON.stringify(previewBody) ? previewed : null;
  // Any line of Ben's, or the server saying so of the edit, and the whole quote waits for him.
  const outside = drafts.some(isForBen) || currentPreview?.needsBen === true;
  const welcomeGift = changed ? currentPreview?.welcomeGift : view.welcomeGift;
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
  const toConfirm = noMedia && view.editable ? drafts.flatMap(confirmKeys) : [];
  const unconfirmed = toConfirm.filter((key) => !confirmed.has(key)).length;
  const toggleConfirmed = (key: string, checked: boolean) => {
    const next = new Set(confirmed);
    if (checked) next.add(key);
    else next.delete(key);
    setConfirmed(next);
  };
  const complete = drafts.length > 0 && !drafts.some(waiting);
  const canSend = view.editable && view.sentBack !== true && view.visitFlagged !== true;
  const submit = () => {
    if (locked || drafts.length === 0 || unconfirmed > 0 || !complete) return;
    decide.mutate(body, {
      onSuccess: (result) => {
        setSending(false);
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
      onError: () => setSending(false),
    });
  };

  const current = drafts[Math.min(active, drafts.length - 1)];
  const update = (next: DraftLine) =>
    setDrafts((lines) => lines.map((item) => (item.lineKey === next.lineKey ? next : item)));
  /** The next line still waiting on him, after the one he has just done. */
  const advanceFrom = (lines: readonly DraftLine[], from: number) => {
    const after = lines.findIndex((line, index) => index > from && waiting(line));
    const any = after >= 0 ? after : lines.findIndex(waiting);
    if (any >= 0) setActive(any);
  };
  const commit = (lineKey: string, minutes: number) => {
    setLive(null);
    if (locked || minutes <= 0) return;
    const index = drafts.findIndex((line) => line.lineKey === lineKey);
    const line = drafts[index];
    if (!line) return;
    const first = line.set !== true;
    const next: DraftLine = { ...line, minutes, set: true };
    const far = farFromUsual(next);
    if (!far) delete next.reason;
    const lines = drafts.map((item) => (item.lineKey === lineKey ? next : item));
    setDrafts(lines);
    if (first) setJustSet(lineKey);
    if (far && !next.reason) later(() => setAsking(lineKey), ASK_MS);
    else if (first) later(() => advanceFrom(lines, index), ADVANCE_MS);
  };
  const pickDifference = (lineKey: string, reason: TimeChangeReason | 'usual') => {
    const index = drafts.findIndex((line) => line.lineKey === lineKey);
    const line = drafts[index];
    setAsking(null);
    if (!line) return;
    const next: DraftLine =
      reason === 'usual' ? { ...line, minutes: line.aiMinutes ?? line.minutes } : { ...line, reason };
    if (reason === 'usual') delete next.reason;
    const lines = drafts.map((item) => (item.lineKey === lineKey ? next : item));
    setDrafts(lines);
    later(() => advanceFrom(lines, index), 250);
  };
  const select = (index: number) => {
    const line = drafts[index];
    if (!line) return;
    if (timer.current) clearTimeout(timer.current);
    if (index !== active) {
      setActive(index);
      return;
    }
    // His time is far from the usual and he has not said why: tapping the line asks again.
    if (!locked && line.set && farFromUsual(line) && !line.reason) setAsking(line.lineKey);
  };
  const toggleBen = (lineKey: string) =>
    setDrafts((lines) =>
      lines.map((item) => (item.lineKey === lineKey ? { ...item, forBen: item.forBen !== true } : item)),
    );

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

  /** The line's description, saying so when it is the either-or option for the line above it. */
  const nameOf = (line: DraftLine) =>
    view.alternatives?.some((option) => option.lineKey === line.lineKey)
      ? `Or: ${line.description}`
      : line.description;
  const detailsLine = drafts.find((line) => line.lineKey === detailsFor);
  const askingLine = drafts.find((line) => line.lineKey === asking);
  const title = sheet.data?.job.title;
  const facts = [
    customerFirst ? `For ${customerFirst}` : null,
    sheet.data?.job.area ?? null,
    sheet.data?.job.customerTimeframe?.label ?? null,
  ].filter((fact): fact is string => fact !== null);
  const shownMinutes = (line: DraftLine) =>
    live?.lineKey === line.lineKey ? live.minutes : isSet(line) ? line.minutes : 0;

  return (
    <div className="hq-review">
      <div className="hq-media">
        <QuotePhotos
          photos={photos}
          category={everyLine(view).find((item) => item.lineKey === current?.lineKey)?.category}
          fromDescription={noMedia && view.editable}
        />
        <header className="hq-top">
          <Link href="/work" className="hs-round hq-back" aria-label="Back to my work">
            <OutlineIcon>
              <path d="M9 6l-6 6 6 6M3 12h18" />
            </OutlineIcon>
          </Link>
          <div className="hq-contact">
            {thread.data && (
              <RoundButton aria-label="Conversation" onClick={() => setConversationOpen(true)}>
                <OutlineIcon>
                  <path d="M4 5h16v11H9l-5 4z" />
                </OutlineIcon>
              </RoundButton>
            )}
            {thread.data && <CallButton jobId={jobId} hint={false} round />}
            <RoundButton className="hq-more-button" aria-label="More" onClick={() => setMoreOpen(true)}>
              <OutlineIcon>
                <circle cx="5" cy="12" r="1.2" />
                <circle cx="12" cy="12" r="1.2" />
                <circle cx="19" cy="12" r="1.2" />
              </OutlineIcon>
            </RoundButton>
          </div>
        </header>
      </div>
      <div className="hq-body">
        <header className="hq-head">
          <h1>{title ?? 'Your quote'}</h1>
          {facts.length > 0 && <p>{facts.join(' · ')}</p>}
        </header>
        {view.pendingDecision && (
          <p className="hq-banner" role="status">
            Ben is checking a change.
          </p>
        )}
        {view.sentBack && (
          <p className="hq-banner" role="status">
            Sent back. It is being redrafted from your note, and the new quote comes back here.
          </p>
        )}
        {view.visitFlagged && view.editable && (
          <p className="hq-banner" role="status">
            Ben is deciding whether this job needs a visit. Your quote waits until he does.
          </p>
        )}
        {view.redraftOf && view.editable && !view.sentBack && (
          <p className="hq-banner" role="status">
            {view.status === 'revision'
              ? `The customer changed the work, so version ${view.redraftOf.versionNo} is redone with the change. Check what changed. They can still book version ${view.redraftOf.versionNo} until you approve this.`
              : `Redrafted from your note on version ${view.redraftOf.versionNo}. Check what changed.`}
          </p>
        )}
        {questions.length > 0 && view.editable && !view.sentBack && (
          <section className="hq-banner hq-open-questions" aria-label="Open questions">
            <p>
              <b>Not settled: {questions.length === 1 ? '1 question' : `${questions.length} questions`}.</b>{' '}
              Know the answer? Send it back with a note.
            </p>
            <Button variant="ghost" block={false} onClick={() => setQuestionsOpen(true)}>
              See {questions.length === 1 ? 'it' : 'them'}
            </Button>
          </section>
        )}
        {view.alternatives && view.alternatives.length > 0 && (
          // One line, however many pairs: a taller note puts the tape under the send panel.
          <p className="hq-banner">
            <b>Either-or:</b>{' '}
            {view.editable
              ? `pay shown leaves out the “Or:” ${view.alternatives.length > 1 ? 'lines' : 'line'}.`
              : `the customer keeps one${view.alternatives.length > 1 ? ' of each pair' : ''}.`}
          </p>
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
        <ul className="hq-lines" aria-label="Your quote">
          {drafts.map((line, index) => {
            const minutes = shownMinutes(line);
            const shown = isForBen(line) ? 'For Ben' : minutes > 0 ? timeWords(minutes) : '–';
            const revealed =
              timeable(line) &&
              !line.forBen &&
              isSet(line) &&
              line.allowedLowMinutes != null &&
              line.allowedHighMinutes != null;
            const why = !locked && line.set && farFromUsual(line) && !line.reason;
            return (
              <li key={line.lineKey} className={index === active ? 'on' : undefined}>
                <button
                  type="button"
                  aria-current={index === active ? 'true' : undefined}
                  aria-label={`${nameOf(line)}: ${
                    isForBen(line) ? 'goes to Ben' : minutes > 0 ? timeWords(minutes) : 'not set yet'
                  }`}
                  onClick={() => select(index)}
                >
                  <span className="hq-line-name">{nameOf(line)}</span>
                  {revealed && (
                    <span className={justSet === line.lineKey ? 'hq-reveal' : undefined}>
                      <TimeRail
                        minutes={line.minutes}
                        low={line.allowedLowMinutes!}
                        high={line.allowedHighMinutes!}
                      />
                    </span>
                  )}
                  {why && <i className="hq-why" aria-hidden="true" />}
                  <b>{shown}</b>
                </button>
                <button
                  type="button"
                  className="hq-basket"
                  aria-label={`Details and materials for ${nameOf(line)}${
                    line.materials.length ? `: ${line.materials.length} materials` : ''
                  }`}
                  onClick={() => {
                    if (timer.current) clearTimeout(timer.current);
                    setDetailsFor(line.lineKey);
                  }}
                >
                  <OutlineIcon>
                    <path d="M3 9h18l-2 11H5zM8 9l4-6 4 6" />
                  </OutlineIcon>
                  {line.materials.length > 0 && <small aria-hidden="true">{line.materials.length}</small>}
                </button>
              </li>
            );
          })}
        </ul>
        {current &&
          (isForBen(current) ? (
            <p className="hq-tape-off" role="status">
              <b>Goes to Ben.</b> <span>{benWords(current)}</span>
            </p>
          ) : (
            <QuoteTape
              label={nameOf(current)}
              minutes={shownMinutes(current)}
              band={
                isSet(current) && current.allowedLowMinutes != null && current.allowedHighMinutes != null
                  ? { low: current.allowedLowMinutes, high: current.allowedHighMinutes }
                  : null
              }
              usual={isSet(current) ? current.aiMinutes : null}
              disabled={locked}
              onLive={(minutes) => setLive({ lineKey: current.lineKey, minutes })}
              onCommit={(minutes) => commit(current.lineKey, minutes)}
            />
          ))}
        {!view.editable && (
          <div className="hq-send-panel">
            <Link href="/work" className="hs-btn hs-btn-ghost hs-grow">
              Done
            </Link>
          </div>
        )}
        {canSend && complete && (
          <div className="hq-send-panel hq-reveal" role="region" aria-label="Ready to send">
            <p className="hq-earn">
              <small>You earn</small>
              <b>{pay == null ? (updating ? '…' : 'Unavailable') : formatPence(pay)}</b>
            </p>
            {changed && !updating && currentPreview == null ? (
              <Button variant="ghost" onClick={() => setPreviewAttempt((attempt) => attempt + 1)}>
                Retry pay preview
              </Button>
            ) : (
              <Button
                size="lg"
                className="hq-send"
                busy={decide.isPending || checking}
                disabled={locked || (changed && (updating || currentPreview == null))}
                onClick={() => setSending(true)}
              >
                Send quote
              </Button>
            )}
          </div>
        )}
      </div>
      {sending && (
        <Sheet title="Before it goes" onClose={() => setSending(false)}>
          {toConfirm.length > 0 && (
            <section className="hq-confirm" aria-label="Assumptions to confirm">
              <h3 className="hq-ey">Tick to confirm</h3>
              {drafts.map((line) => (
                <fieldset key={line.lineKey}>
                  <legend>{nameOf(line)}</legend>
                  {confirmKeys(line).map((key, index) => (
                    <label key={key}>
                      <input
                        type="checkbox"
                        checked={confirmed.has(key)}
                        disabled={locked}
                        onChange={(event) => toggleConfirmed(key, event.target.checked)}
                      />
                      <span>{line.assumptions[index] ?? 'Priced from the description alone'}</span>
                    </label>
                  ))}
                </fieldset>
              ))}
            </section>
          )}
          {(view.customerVersion || changed || welcomeGift !== undefined) && (
            <dl className="hq-ready-facts">
              {view.customerVersion && (
                <div>
                  <dt>{customerFirst ?? 'The customer'} gets</dt>
                  <dd>
                    <b>{CUSTOMER_VERSION_WORDS[view.customerVersion.detail]}</b>
                    <span>{CUSTOMER_LEAD_WORDS[view.customerVersion.leadWith]}</span>
                  </dd>
                </div>
              )}
              {(changed || welcomeGift !== undefined) && (
                <div className={welcomeGift ? 'on' : undefined}>
                  <dt>Welcome gift</dt>
                  <dd>
                    <b>
                      {welcomeGift == null
                        ? updating
                          ? 'Updating welcome gift'
                          : 'Welcome gift unavailable'
                        : welcomeGift
                          ? 'Welcome gift on'
                          : 'Welcome gift off'}
                    </b>
                    <span>
                      {welcomeGift == null
                        ? 'The current quote preview is needed.'
                        : welcomeGift
                          ? 'A small free job they can add. Handy pays you for it.'
                          : 'Not on offer with this quote.'}
                    </span>
                  </dd>
                </div>
              )}
            </dl>
          )}
          {drafts.some((line) => line.notIncluded.length > 0) && (
            <section className="hq-detail" aria-label="Not included">
              <h3 className="hq-ey">Not included</h3>
              <ul>
                {[...new Set(drafts.flatMap((line) => line.notIncluded))].map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </section>
          )}
          {outside && (
            <p className="hs-tiny">
              Ben finishes this quote and sends it. {customerFirst ?? 'The customer'} does not have it yet.
            </p>
          )}
          {unconfirmed > 0 && <p className="hs-tiny">{unconfirmed} left to tick</p>}
          <Button
            size="lg"
            className="hq-send"
            busy={decide.isPending || checking}
            disabled={locked || unconfirmed > 0 || (changed && (updating || currentPreview == null))}
            onClick={submit}
          >
            {outside ? 'Send to Ben' : `Send to ${customerFirst ?? 'the customer'}`}
          </Button>
        </Sheet>
      )}
      {moreOpen && (
        <Sheet title="More" onClose={() => setMoreOpen(false)}>
          {view.status === 'revision' && (
            <p className="hs-tiny">
              The customer asked for this change, so you can't send it back or ask to see it first. They can
              still book the version you approved.
            </p>
          )}
          <Button
            variant="ghost"
            disabled={locked || view.status === 'revision'}
            onClick={() => {
              setMoreOpen(false);
              setSendBack(current ? { lineKey: current.lineKey } : {});
            }}
          >
            Send back with a note
          </Button>
          <Button
            variant="ghost"
            disabled={locked || view.status === 'revision'}
            onClick={() => {
              setMoreOpen(false);
              setVisitFor(current ? { lineKey: current.lineKey } : {});
            }}
          >
            Need to see it first?
          </Button>
        </Sheet>
      )}
      {detailsLine && (
        <LineSheet
          line={detailsLine}
          name={nameOf(detailsLine)}
          locked={locked}
          catalogue={view.catalogue}
          onChange={update}
          onUpload={(file) => upload(file, 'price_photo')}
          onToggleBen={() => toggleBen(detailsLine.lineKey)}
          onClose={() => setDetailsFor(null)}
        />
      )}
      {askingLine && (
        <DifferenceSheet
          line={askingLine}
          name={nameOf(askingLine)}
          onPick={(reason) => pickDifference(askingLine.lineKey, reason)}
          onClose={() => setAsking(null)}
        />
      )}
      {sendBack && (
        <SendBackSheet
          jobId={jobId}
          versionId={view.versionId}
          lines={drafts}
          nameOf={nameOf}
          ask={sendBack}
          onClose={() => setSendBack(null)}
          onVisit={(lineKey) => {
            setSendBack(null);
            setVisitFor(lineKey ? { lineKey } : {});
          }}
        />
      )}
      {visitFor && (
        <VisitSheet
          jobId={jobId}
          versionId={view.versionId}
          lines={drafts}
          nameOf={nameOf}
          {...(visitFor.lineKey ? { lineKey: visitFor.lineKey } : {})}
          onClose={() => setVisitFor(null)}
        />
      )}
      {questionsOpen && (
        <Sheet title="Open questions" onClose={() => setQuestionsOpen(false)}>
          <OpenQuestions questions={questions} />
          <p>Know the answer and it changes the quote? Send it back with a note, and it is redrafted.</p>
          <Button
            onClick={() => {
              setQuestionsOpen(false);
              setSendBack({});
            }}
          >
            Answer in a note
          </Button>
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
  if (me.isPending) return <CardsSkeleton label="Loading your review" cards={3} />;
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
  // While the draft is being redrafted, look for the redraft until it stands.
  // While Ben decides on a visit, look for his decision as the rest of the app looks for news.
  const [watching, setWatching] = useState<number | null>(null);
  const quote = useRoute('handymanQuote', { jobId }, watching ? { refetchInterval: watching } : {});
  const interval = quote.data?.sentBack ? REDRAFT_POLL_MS : quote.data?.visitFlagged ? LIVE_REFRESH_MS : null;
  if (interval !== watching) setWatching(interval);
  const [shown, setShown] = useState(false);
  const editable = quote.data?.editable === true;
  if (editable && !shown) setShown(true);

  if (quote.isPending) return <CardsSkeleton label="Loading the quote" cards={3} />;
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
