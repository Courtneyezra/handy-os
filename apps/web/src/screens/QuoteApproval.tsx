/**
 * The handyman's quote: he approves it, or he changes a line's time by the steps and the materials
 * on it, and the engine prices the result. His pay is the only money on the screen. A material not
 * on the price list goes on with what he paid and a photo of the receipt.
 */
import type { HandymanQuoteLine, HandymanQuoteView } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button, Card, TimeStepper } from '@handy-os/ui';
import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { useJobFileUpload, usePost, useRoute } from '../api/hooks';
import { minutesLabel } from '../lib/format';
import { Muted, PageTitle } from '../ui/chrome';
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
  <Link href="/work" className="hs-tiny">
    Back
  </Link>
);

function LineEditor({
  line,
  catalogue,
  locked,
  onChange,
  onAskBen,
  onUpload,
}: {
  line: DraftLine;
  catalogue: HandymanQuoteView['catalogue'];
  locked: boolean;
  onChange: (line: DraftLine) => void;
  onAskBen: (line: DraftLine) => void;
  onUpload: (file: File) => Promise<{ documentId: string }>;
}) {
  const [query, setQuery] = useState('');
  const step = line.stepMinutes;
  const ai = line.aiMinutes;
  const needle = query.trim().toLowerCase();
  const shown = catalogue.filter((item) => item.name.toLowerCase().includes(needle));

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
      {locked ? (
        line.materials.length > 0 && (
          <ul className="hs-stack">
            {line.materials.map((material) => (
              <li key={material.key}>
                {material.name} × {material.quantity}
                {material.receipt ? ' receipt photo' : ''}
              </li>
            ))}
          </ul>
        )
      ) : (
        <div className="hs-stack">
          <label className="hs-stack">
            Search the price list
            <input value={query} onChange={(event) => setQuery(event.target.value)} className="hs-field" />
          </label>
          {shown.length === 0 ? (
            <p>Nothing on the list matches. Add it with a photo of the receipt.</p>
          ) : (
            <ul className="hs-stack">
              {shown.map((item) => {
                const onLine = line.materials.find((material) => material.skuCode === item.skuCode);
                return (
                  <li key={item.skuCode} className="hs-row hs-sp">
                    <span>{item.name}</span>
                    {onLine ? (
                      <span className="hs-row">
                        <Button
                          variant="ghost"
                          onClick={() => setQuantity(item.skuCode, onLine.quantity - 1)}
                        >
                          Fewer {item.name}
                        </Button>
                        <span>{onLine.quantity}</span>
                        <Button
                          variant="ghost"
                          onClick={() => setQuantity(item.skuCode, onLine.quantity + 1)}
                        >
                          More {item.name}
                        </Button>
                      </span>
                    ) : (
                      <Button variant="ghost" onClick={() => setQuantity(item.skuCode, 1)}>
                        Add {item.name}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {line.materials.some((material) => material.receipt) && (
            <ul className="hs-stack">
              {line.materials
                .filter((material) => material.receipt)
                .map((material) => (
                  <li key={material.key}>
                    {material.name} × {material.quantity} receipt photo
                  </li>
                ))}
            </ul>
          )}
          <ReceiptForm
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
        </div>
      )}
    </Card>
  );
}

export function QuoteApproval({ jobId }: { jobId: string }) {
  const quote = useRoute('handymanQuote', { jobId });
  const decide = usePost('handymanQuoteDecision', { jobId }, ['handymanQuote', 'handymanWork']);
  const upload = useJobFileUpload(jobId);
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
      <p className="hs-big">Your pay {formatPence(decide.data?.payPence ?? view.payPence)}</p>
      <div className="hs-row">
        <CallButton jobId={jobId} />
        <Link href={`/jobs/${jobId}/messages`}>Message</Link>
      </div>
      {view.pendingDecision && <p style={{ color: 'var(--amber-700)' }}>Ben is checking a change.</p>}
      {!view.editable && <Muted>This quote has gone to the customer.</Muted>}
      {decide.isError && (
        <p role="alert" style={{ color: 'var(--amber-700)' }}>
          That change was not saved. Reload and try again.
        </p>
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
            onUpload={(file) => upload(file, 'receipt')}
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
