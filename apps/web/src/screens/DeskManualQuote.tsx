import {
  JOB_CATEGORIES,
  MAX_MATERIAL_QUANTITY,
  MAX_TITLE_LENGTH,
  MAX_LINE_MINUTES,
  type QuoteLineEdit,
  type ManualQuotePreview,
} from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button } from '@handy-os/ui';
import { useState } from 'react';
import { Link } from 'wouter';
import { usePost, useRoute } from '../api/hooks';
import { PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';

export function DeskManualQuote({ jobId }: { jobId: string }) {
  const start = useRoute('deskManualQuote', { jobId });
  const jobs = useRoute('deskJobs');
  const preview = usePost('deskManualQuotePreview', { jobId }, []);
  const send = usePost('deskManualQuoteSend', { jobId }, ['deskJobs', 'deskManualQuote']);
  const [lines, setLines] = useState<QuoteLineEdit[]>([]);
  const [review, setReview] = useState<ManualQuotePreview | null>(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<(typeof JOB_CATEGORIES)[number]>('general_fixing');
  const [minutes, setMinutes] = useState(60);
  const [skuCode, setSkuCode] = useState('');
  const [unitCount, setUnitCount] = useState(1);
  const [tier, setTier] = useState('');
  const [material, setMaterial] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [receipt, setReceipt] = useState('');
  const [receiptName, setReceiptName] = useState('');
  const [receiptCost, setReceiptCost] = useState('');
  const [emergency, setEmergency] = useState(false);
  const locked = preview.isPending || send.isPending;
  const change = (next: QuoteLineEdit[]) => {
    setLines(next);
    setReview(null);
    preview.reset();
    send.reset();
  };
  const add = (line: QuoteLineEdit['add']) => {
    change([...lines, { lineKey: crypto.randomUUID(), add: line }]);
    setTitle('');
  };
  const addMaterial = (index: number, item: NonNullable<QuoteLineEdit['materials']>[number]) =>
    change(lines.map((l, i) => (i === index ? { ...l, materials: [...(l.materials ?? []), item] } : l)));
  if (send.isSuccess)
    return (
      <div className="hs-stack">
        <DeskTabs />
        <PageTitle
          title="Quote sent for handyman review"
          about="The handyman can accept the work and review the quote. Their approved quote then goes to the customer to choose a date and pay the deposit."
        />
        <Link href="/desk/jobs">Back to all jobs</Link>
      </div>
    );
  if (start.isPending || jobs.isPending) return <Loading label="Loading quote builder" />;
  if (start.isError || jobs.isError)
    return (
      <Failed
        what="the quote builder"
        onRetry={() => {
          void start.refetch();
          void jobs.refetch();
        }}
      />
    );
  if (!start.data.available)
    return (
      <Empty title="This job already has a quote or is past scoping">
        <Link href="/desk/jobs">Back to all jobs</Link>
      </Empty>
    );
  const job = jobs.data.jobs.find((j) => j.jobId === jobId);
  const catalogue = start.data;
  const service = catalogue.services.find((s) => s.skuCode === skuCode);
  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle
        title="Build a quote"
        about={`${job?.title ?? 'Existing job'} · For ${job?.customerName ?? 'this customer'}. Add the work, time and materials, then review the engine price.`}
      />
      <fieldset className="hs-card hs-stack" disabled={locked || !!review}>
        <legend>Emergency</legend>
        <label className="hs-row">
          <input
            type="checkbox"
            checked={emergency}
            disabled={!catalogue.emergencyRate}
            onChange={(e) => {
              setEmergency(e.target.checked);
              setReview(null);
              preview.reset();
              send.reset();
            }}
          />
          <span>Price as an emergency</span>
        </label>
        <p className="hs-tiny hs-mut">
          {catalogue.emergencyRate ? (
            <>
              Emergency attendance rate: {formatPence(catalogue.emergencyRate.hourlyPence)} an hour, at least{' '}
              {formatPence(catalogue.emergencyRate.minimumChargePence)}. The business publishes it; every
              line's labour is priced at it.
            </>
          ) : (
            'Set the emergency attendance rate in settings first'
          )}
        </p>
      </fieldset>
      <fieldset className="hs-card hs-stack" disabled={locked || !!review}>
        <legend>Custom work</legend>
        <label>
          Work description
          <input
            className="hs-field"
            value={title}
            maxLength={MAX_TITLE_LENGTH}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          Category
          <select
            className="hs-field"
            value={category}
            onChange={(e) => setCategory(e.target.value as typeof category)}
          >
            {JOB_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c.replaceAll('_', ' ')}
              </option>
            ))}
          </select>
        </label>
        <label>
          Time on site (minutes)
          <input
            className="hs-field"
            type="number"
            min={1}
            max={MAX_LINE_MINUTES}
            value={minutes}
            onChange={(e) => setMinutes(Number(e.target.value))}
          />
        </label>
        <Button
          disabled={
            !title.trim() ||
            !Number.isInteger(minutes) ||
            minutes < 1 ||
            minutes > MAX_LINE_MINUTES ||
            lines.length >= 100
          }
          onClick={() => add({ title, category, minutes })}
        >
          Add custom work
        </Button>
      </fieldset>
      <fieldset className="hs-card hs-stack" disabled={locked || !!review}>
        <legend>Price-list work</legend>
        <label>
          Service
          <select
            className="hs-field"
            value={skuCode}
            onChange={(e) => {
              setSkuCode(e.target.value);
              setTier('');
            }}
          >
            <option value="">Choose a service</option>
            {catalogue.services.map((s) => (
              <option key={s.skuCode} value={s.skuCode}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        {service?.shape === 'per_unit' && (
          <label>
            Units
            <input
              className="hs-field"
              type="number"
              min={1}
              max={MAX_MATERIAL_QUANTITY}
              value={unitCount}
              onChange={(e) => setUnitCount(Number(e.target.value))}
            />
          </label>
        )}
        {service?.shape === 'tiered' && (
          <label>
            Service size
            <select className="hs-field" value={tier} onChange={(e) => setTier(e.target.value)}>
              <option value="">Choose a size</option>
              {service.tiers.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
        )}
        <p className="hs-tiny hs-mut">Price-list work uses its listed time and price.</p>
        <Button
          disabled={
            !service ||
            (service.shape === 'tiered' && !tier) ||
            (service.shape === 'per_unit' &&
              (!Number.isInteger(unitCount) || unitCount < 1 || unitCount > MAX_MATERIAL_QUANTITY)) ||
            lines.length >= 100
          }
          onClick={() =>
            add({
              skuCode,
              ...(service?.shape === 'per_unit' ? { unitCount } : {}),
              ...(tier ? { selectedTier: tier } : {}),
            })
          }
        >
          Add price-list work
        </Button>
      </fieldset>
      <fieldset className="hs-stack" disabled={locked || !!review}>
        <legend>Work on this quote</legend>
        <label>
          Price-list material
          <select className="hs-field" value={material} onChange={(e) => setMaterial(e.target.value)}>
            <option value="">Choose a material</option>
            {catalogue.materials.map((m) => (
              <option key={m.skuCode} value={m.skuCode}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Material quantity
          <input
            className="hs-field"
            type="number"
            min={1}
            max={MAX_MATERIAL_QUANTITY}
            value={quantity}
            onChange={(e) => setQuantity(Number(e.target.value))}
          />
        </label>
        {catalogue.receipts.length > 0 && (
          <div className="hs-stack">
            <label>
              Receipt already on this job
              <select className="hs-field" value={receipt} onChange={(e) => setReceipt(e.target.value)}>
                <option value="">Choose a receipt</option>
                {catalogue.receipts.map((r, i) => (
                  <option key={r.documentId} value={r.documentId}>
                    Receipt {i + 1} · {new Date(r.createdAt).toLocaleDateString('en-GB')}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Receipt material name
              <input
                className="hs-field"
                value={receiptName}
                maxLength={80}
                onChange={(e) => setReceiptName(e.target.value)}
              />
            </label>
            <label>
              Unit cost on receipt (£)
              <input
                className="hs-field"
                type="number"
                min="0.01"
                step="0.01"
                value={receiptCost}
                onChange={(e) => setReceiptCost(e.target.value)}
              />
            </label>
          </div>
        )}
        {lines.map((l, i) => (
          <div className="hs-card hs-stack" key={l.lineKey}>
            <h2>
              {l.add &&
                ('title' in l.add
                  ? l.add.title
                  : catalogue.services.find(
                      (s) => s.skuCode === (l.add && 'skuCode' in l.add ? l.add.skuCode : ''),
                    )?.name)}
            </h2>
            {l.add && 'minutes' in l.add && <p>{l.add.minutes} minutes</p>}
            {(l.materials ?? []).map((m, mi) => (
              <div className="hs-row" key={mi}>
                <span>
                  {m.quantity} ×{' '}
                  {'name' in m ? m.name : catalogue.materials.find((s) => s.skuCode === m.skuCode)?.name}
                </span>
                <Button
                  variant="ghost"
                  onClick={() =>
                    change(
                      lines.map((line, n) =>
                        n === i ? { ...line, materials: line.materials?.filter((_, n) => n !== mi) } : line,
                      ),
                    )
                  }
                >
                  Remove material
                </Button>
              </div>
            ))}
            <div className="hs-row">
              <Button
                disabled={
                  !material || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_MATERIAL_QUANTITY
                }
                onClick={() => addMaterial(i, { skuCode: material, quantity })}
              >
                Add material to line {i + 1}
              </Button>
              {catalogue.receipts.length > 0 && (
                <Button
                  disabled={
                    !receipt ||
                    !receiptName.trim() ||
                    !(Number(receiptCost) > 0) ||
                    !Number.isInteger(quantity) ||
                    quantity < 1 ||
                    quantity > MAX_MATERIAL_QUANTITY
                  }
                  onClick={() =>
                    addMaterial(i, {
                      name: receiptName,
                      quantity,
                      receiptDocumentId: receipt,
                      receiptUnitPence: Math.round(Number(receiptCost) * 100),
                    })
                  }
                >
                  Add receipt to line {i + 1}
                </Button>
              )}
              <Button variant="ghost" onClick={() => change(lines.filter((_, n) => n !== i))}>
                Remove work
              </Button>
            </div>
          </div>
        ))}
      </fieldset>
      {!review && (
        <Button
          disabled={locked || !lines.length}
          onClick={() =>
            preview.mutate({ lines, ...(emergency ? { emergency } : {}) }, { onSuccess: setReview })
          }
        >
          {preview.isPending ? 'Pricing…' : 'Preview engine price'}
        </Button>
      )}
      {(preview.isError || send.isError) && (
        <p role="alert">
          The quote could not be priced or sent. Check the inputs; if the job or price changed, reload and
          review again.
        </p>
      )}
      {review && (
        <section className="hs-card hs-stack" aria-label="Review quote">
          <h2>Review before sending</h2>
          {review.emergencyRate && (
            <p>
              Emergency: labour at {formatPence(review.emergencyRate.hourlyPence)} an hour, at least{' '}
              {formatPence(review.emergencyRate.minimumChargePence)}.
            </p>
          )}
          {review.lines.map((l) => (
            <div key={l.lineKey}>
              <p>
                {l.description} · {l.minutes} minutes · {formatPence(l.amountPence)}
              </p>
              {l.materials.map((m, i) => (
                <p key={i}>
                  {m.quantity} × {m.name}
                </p>
              ))}
            </div>
          ))}
          <p>
            Customer total: <strong>{formatPence(review.totalPence)}</strong>
          </p>
          <p>Deposit: {formatPence(review.depositPence)}</p>
          <p>
            The handyman reviews this first. Their approved quote goes to the customer for booking and
            deposit.
          </p>
          <div className="hs-row">
            <Button
              disabled={locked}
              onClick={() =>
                send.mutate({ lines, previewKey: review.previewKey, ...(emergency ? { emergency } : {}) })
              }
            >
              {send.isPending ? 'Sending…' : 'Send for handyman review'}
            </Button>
            <Button variant="ghost" disabled={locked} onClick={() => setReview(null)}>
              Back to editing
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
