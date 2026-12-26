/** One job on the desk's quote card: its row, and the details its arrow opens. */
import {
  JOB_CATEGORIES,
  MAX_LINE_MINUTES,
  MAX_MATERIAL_QUANTITY,
  MAX_TITLE_LENGTH,
  subcategoriesOf,
  type ManualQuoteJob,
  type ManualQuoteMaterial,
  type ManualQuotePreview,
} from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { useState, type ReactNode } from 'react';
import { minutesLabel } from '../lib/format';
import { tradeWords } from './handymanWords';
import { MaterialPicker, type ChosenMaterial } from './MaterialPicker';

const CATEGORY_WORDS: Partial<Record<ManualQuoteJob['category'], string>> = {
  plumbing_minor: 'Small plumbing',
  electrical_minor: 'Small electrical',
};
const categoryWords = (category: ManualQuoteJob['category']) =>
  CATEGORY_WORDS[category] ?? tradeWords(category);

const MINUTES_STEP = 15;

export type PricedJob = ManualQuotePreview['jobs'][number];

type SkuPart = Extract<ManualQuoteMaterial, { skuCode: string }>;
const isSku = (part: ManualQuoteMaterial): part is SkuPart => 'skuCode' in part;

const partName = (part: ManualQuoteMaterial, names: Record<string, string>) =>
  isSku(part) ? (names[part.skuCode] ?? part.skuCode) : part.name;

export const partsWords = (job: ManualQuoteJob, names: Record<string, string>) =>
  job.materials.length
    ? job.materials.map((part) => `${part.quantity} × ${partName(part, names)}`).join(', ')
    : 'No parts';

const poundsOf = (pence: number) => (pence % 100 ? (pence / 100).toFixed(2) : String(pence / 100));

/** Pence from what is typed in a pounds field; null where it is not an amount. */
export function penceOf(text: string): number | null {
  const found = /^\s*£?\s*(\d{1,7})(?:\.(\d{0,2}))?\s*$/.exec(text);
  if (!found) return null;
  const pence = Number(found[1]) * 100 + Number((found[2] ?? '').padEnd(2, '0'));
  return pence > 0 ? pence : null;
}

function PriceField({
  job,
  priced,
  locked,
  onChange,
}: {
  job: ManualQuoteJob;
  priced: PricedJob | undefined;
  /** An emergency is priced at the published rate, and an either-or option by Handy: neither is typed. */
  locked: boolean;
  onChange: (typedPricePence: number | undefined) => void;
}) {
  // What is in the field while it is being typed: "12." is not yet an amount to hold the price to.
  const [text, setText] = useState<string | null>(null);
  const shown = job.typedPricePence ?? priced?.amountPence;
  return (
    <label className="hq-price">
      <span aria-hidden="true">£</span>
      <input
        inputMode="decimal"
        aria-label={`Price of ${job.title || 'this job'}, in pounds`}
        aria-invalid={priced?.tooLow || undefined}
        readOnly={locked}
        value={text ?? (shown === undefined ? '' : poundsOf(shown))}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          const pence = penceOf(next);
          if (pence !== null) onChange(pence);
          else if (!next.trim()) onChange(undefined);
        }}
        onBlur={() => setText(null)}
      />
    </label>
  );
}

/** Short lines, one to a row of the box, as the contract takes them. */
function Lines({
  label,
  value,
  max,
  length,
  onChange,
}: {
  label: string;
  value: readonly string[];
  max: number;
  length: number;
  onChange: (next: string[]) => void;
}) {
  const [text, setText] = useState(() => value.join('\n'));
  return (
    <label className="hq-field">
      <span>
        {label} <small>one to a line</small>
      </span>
      <textarea
        className="hs-field"
        rows={Math.min(max, Math.max(2, text.split('\n').length))}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          onChange(
            event.target.value
              .split('\n')
              .map((line) => line.trim().slice(0, length).trim())
              .filter(Boolean)
              .slice(0, max),
          );
        }}
      />
    </label>
  );
}

function TypedPart({ onAdd }: { onAdd: (part: ManualQuoteMaterial) => void }) {
  const [name, setName] = useState('');
  const [cost, setCost] = useState('');
  const [quantity, setQuantity] = useState('1');
  const unitCostPence = penceOf(cost);
  const count = Number(quantity);
  const ready =
    !!name.trim() &&
    unitCostPence !== null &&
    Number.isInteger(count) &&
    count >= 1 &&
    count <= MAX_MATERIAL_QUANTITY;
  return (
    <fieldset className="hq-typed">
      <legend>A part that is not on the price list</legend>
      <label className="hq-field">
        <span>Part</span>
        <input className="hs-field" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="hq-field">
        <span>Cost each, in pounds</span>
        <input
          className="hs-field"
          inputMode="decimal"
          value={cost}
          onChange={(e) => setCost(e.target.value)}
        />
      </label>
      <label className="hq-field">
        <span>How many</span>
        <input
          className="hs-field"
          inputMode="numeric"
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
        />
      </label>
      <button
        type="button"
        className="hb-btn"
        disabled={!ready}
        onClick={() => {
          onAdd({ name: name.trim(), quantity: count, unitCostPence: unitCostPence! });
          setName('');
          setCost('');
          setQuantity('1');
        }}
      >
        Add this part
      </button>
      <small>The customer sees it as an estimate.</small>
    </fieldset>
  );
}

/**
 * The skills a job needs inside its kind of work. None ticked is the whole kind, which a specialist
 * for one part of it (a tree surgeon for hedges and shrubs) cannot meet.
 */
function Skills({ job, onChange }: { job: ManualQuoteJob; onChange: (next: ManualQuoteJob) => void }) {
  const entries = subcategoriesOf(job.category);
  if (entries.length < 2) return null;
  const ticked = job.subcategories ?? [];
  return (
    <fieldset className="hq-field">
      <legend>Skills it needs</legend>
      {entries.map((entry) => (
        <label key={entry.key}>
          <input
            type="checkbox"
            checked={ticked.includes(entry.key)}
            onChange={(event) => {
              const keys = event.target.checked
                ? [...ticked, entry.key]
                : ticked.filter((key) => key !== entry.key);
              const next = { ...job };
              if (keys.length) next.subcategories = keys;
              else delete next.subcategories;
              onChange(next);
            }}
          />{' '}
          {entry.label}
        </label>
      ))}
      <small>Leave all unticked for the whole kind of work.</small>
    </fieldset>
  );
}

function Details({
  job,
  names,
  onChange,
  onNames,
  onRemove,
}: {
  job: ManualQuoteJob;
  names: Record<string, string>;
  onChange: (next: ManualQuoteJob) => void;
  onNames: (names: Record<string, string>) => void;
  onRemove: () => void;
}) {
  const listed = job.materials.filter(isSku);
  const other = job.materials.filter((part) => !isSku(part));
  const chosen: ChosenMaterial[] = listed.map((part) => ({
    skuCode: part.skuCode,
    name: names[part.skuCode] ?? part.skuCode,
    quantity: part.quantity,
  }));
  return (
    <div className="hq-details">
      <label className="hq-field">
        <span>What the customer reads</span>
        <input
          className="hs-field"
          maxLength={MAX_TITLE_LENGTH}
          value={job.title}
          onChange={(event) => {
            // Handy filed the skills to the words it read; new words are other work until it files them again.
            const next = { ...job, title: event.target.value };
            delete next.subcategories;
            onChange(next);
          }}
        />
      </label>
      <label className="hq-field">
        <span>Kind of work</span>
        <select
          className="hs-field"
          value={job.category}
          onChange={(event) => {
            // The time on extras, the count and the skills were read for the kind of work Handy chose.
            const next = { ...job, category: event.target.value as typeof job.category };
            delete next.extraMinutes;
            delete next.unitCount;
            delete next.subcategories;
            onChange(next);
          }}
        >
          {JOB_CATEGORIES.map((category) => (
            <option key={category} value={category}>
              {categoryWords(category)}
            </option>
          ))}
        </select>
      </label>
      <Skills job={job} onChange={onChange} />
      <MaterialPicker
        label="Parts"
        chosen={chosen}
        onChange={(next) => {
          onNames(Object.fromEntries(next.map((part) => [part.skuCode!, part.name])));
          onChange({
            ...job,
            materials: [
              ...next.map((part) => ({
                ...listed.find((was) => was.skuCode === part.skuCode),
                skuCode: part.skuCode!,
                quantity: part.quantity,
              })),
              ...other,
            ],
          });
        }}
      />
      {other.length > 0 && (
        <ul className="hq-parts">
          {other.map((part, index) => (
            <li key={index}>
              <span>
                {part.quantity} × {partName(part, names)}
                <small>
                  {'receiptUnitPence' in part
                    ? ` · ${formatPence(part.receiptUnitPence)} each, from a receipt`
                    : 'unitCostPence' in part
                      ? ` · ${formatPence(part.unitCostPence)} each, an estimate`
                      : ''}
                </small>
              </span>
              <button
                type="button"
                className="hb-btn"
                aria-label={`Remove ${partName(part, names)}`}
                onClick={() => onChange({ ...job, materials: job.materials.filter((one) => one !== part) })}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <TypedPart onAdd={(part) => onChange({ ...job, materials: [...job.materials, part] })} />
      <Lines
        label="What's included"
        value={job.steps}
        max={6}
        length={120}
        onChange={(steps) => onChange({ ...job, steps })}
      />
      <Lines
        label="What the price assumes"
        value={job.assumptions}
        max={12}
        length={240}
        onChange={(assumptions) => onChange({ ...job, assumptions })}
      />
      <Lines
        label="What's not included"
        value={job.notIncluded}
        max={8}
        length={120}
        onChange={(notIncluded) => onChange({ ...job, notIncluded })}
      />
      <button type="button" className="hb-btn hq-remove" onClick={onRemove}>
        Remove job
      </button>
    </div>
  );
}

export function QuoteJobRow({
  job,
  priced,
  names,
  open,
  emergency,
  insteadOf,
  handy,
  onOpen,
  onChange,
  onNames,
  onRemove,
}: {
  job: ManualQuoteJob;
  /** The last price read for this job; undefined until one is. */
  priced: PricedJob | undefined;
  names: Record<string, string>;
  open: boolean;
  emergency: boolean;
  /** The title of the job this one is the other option of. */
  insteadOf?: string;
  /** Where Handy stands with a job Ben typed. */
  handy?: ReactNode;
  onOpen: () => void;
  onChange: (next: ManualQuoteJob) => void;
  onNames: (names: Record<string, string>) => void;
  onRemove: () => void;
}) {
  const called = job.title || 'Job with no title';
  const timed = (minutes: number) =>
    onChange({ ...job, minutes: Math.min(MAX_LINE_MINUTES, Math.max(MINUTES_STEP, minutes)) });
  const withTyped = (typedPricePence: number | undefined) => {
    const rest = { ...job };
    if (typedPricePence === undefined) delete rest.typedPricePence;
    else rest.typedPricePence = typedPricePence;
    onChange(rest);
  };
  return (
    <li className="hq-job" aria-label={called}>
      <div className="hq-row">
        <button
          type="button"
          className="hb-icon"
          aria-expanded={open}
          aria-label={`Details of ${called}`}
          onClick={onOpen}
        >
          <span aria-hidden="true">{open ? '▾' : '▸'}</span>
        </button>
        <span className="hq-name">
          <b>{called}</b>
          {insteadOf !== undefined && (
            <small>{emergency ? 'Not offered on an emergency' : `Or instead of ${insteadOf}`}</small>
          )}
          <small>{partsWords(job, names)}</small>
        </span>
        <span className="hq-time" role="group" aria-label={`Time for ${called}`}>
          <button
            type="button"
            className="hb-icon"
            aria-label={`Less time for ${called}`}
            disabled={job.minutes <= MINUTES_STEP}
            onClick={() => timed(job.minutes - MINUTES_STEP)}
          >
            −
          </button>
          <span aria-live="polite">{minutesLabel(job.minutes)}</span>
          <button
            type="button"
            className="hb-icon"
            aria-label={`More time for ${called}`}
            disabled={job.minutes >= MAX_LINE_MINUTES}
            onClick={() => timed(job.minutes + MINUTES_STEP)}
          >
            +
          </button>
        </span>
        <PriceField job={job} priced={priced} locked={emergency || !!job.insteadOf} onChange={withTyped} />
      </div>
      {handy}
      {!emergency && job.typedPricePence !== undefined && priced?.typed && (
        <div className="hq-under">
          {priced.tooLow && (
            <p className="hq-low" role="alert">
              Too low to make a profit.
              {priced.leastPence !== undefined && ` The least is ${formatPence(priced.leastPence)}.`}
            </p>
          )}
          <span>Handy's price is {formatPence(priced.handyAmountPence)}.</span>
          <button type="button" className="dk-link" onClick={() => withTyped(undefined)}>
            Use {formatPence(priced.handyAmountPence)}
          </button>
        </div>
      )}
      {open && <Details job={job} names={names} onChange={onChange} onNames={onNames} onRemove={onRemove} />}
    </li>
  );
}
