/**
 * Extra work a handyman described that Handy could not settle (`found_work`): his words and photos,
 * what Handy made of it, and the operator's own time and parts. The price card works out the money,
 * and the price goes straight to the customer.
 */
import { JOB_CATEGORIES, type ExceptionItem, type FoundWorkBenReason } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button } from '@handy-os/ui';
import { useState } from 'react';
import { refusalOf, usePost } from '../api/hooks';
import { minutesLabel, wordsOf } from '../lib/format';
import { MediaStrip } from '../ui/MediaStrip';
import { MaterialPicker, type ChosenMaterial } from './MaterialPicker';

type FoundWork = Extract<ExceptionItem, { kind: 'found_work' }>;

export const FOUND_WORK_REASON_WORDS: Readonly<Record<FoundWorkBenReason, string>> = {
  no_price: 'Handy had no price in time.',
  checks: 'A check every quote gets held Handy’s price.',
  margin: 'Handy’s price does not cover its costs.',
  corrected: 'The handyman said twice that Handy’s reading was not right.',
};

export function FoundWorkFacts({ item }: { item: FoundWork }) {
  return (
    <div className="hs-stack">
      <p>{item.handymanName} found more work on site:</p>
      <blockquote>{item.description}</blockquote>
      <MediaStrip
        items={item.photos.flatMap((photo, index) =>
          photo.url
            ? [
                {
                  url: photo.url,
                  kind: 'photo' as const,
                  label: `Photo ${index + 1} of ${item.photos.length}`,
                },
              ]
            : [],
        )}
      />
      {item.estimate.length === 0 ? (
        <p>Handy has no price for it.</p>
      ) : (
        <ul aria-label="Handy’s estimate">
          {item.estimate.map((line) => (
            <li key={line.lineKey}>
              {line.title}: {minutesLabel(line.minutes)}, {formatPence(line.pricePence)}
              {line.parts.length > 0 &&
                ` (${line.parts.map((part) => `${part.quantity} × ${part.name}`).join(', ')})`}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type Category = (typeof JOB_CATEGORIES)[number];

interface Line {
  lineKey?: string;
  title: string;
  category: Category | '';
  minutes: string;
  parts: ChosenMaterial[];
  removed: boolean;
}

const startingLines = (item: FoundWork): Line[] =>
  item.estimate.length
    ? item.estimate.map((line) => ({
        lineKey: line.lineKey,
        title: line.title,
        category: line.category,
        minutes: String(line.minutes),
        parts: line.parts.map((part) => ({ ...part })),
        removed: false,
      }))
    : [{ title: '', category: '', minutes: '', parts: [], removed: false }];

const wholeMinutes = (typed: string) => {
  const minutes = Number(typed);
  return Number.isInteger(minutes) && minutes > 0 ? minutes : null;
};

export function FoundWorkPrice({ item }: { item: FoundWork }) {
  const price = usePost('deskFoundWorkPrice', { exceptionId: item.id }, ['deskExceptions']);
  const [lines, setLines] = useState<Line[]>(() => startingLines(item));
  const change = (index: number, next: Partial<Line>) =>
    setLines((held) => held.map((line, at) => (at === index ? { ...line, ...next } : line)));
  const kept = lines.filter((line) => !line.removed);
  const ready =
    kept.length > 0 &&
    kept.every((line) => line.title.trim() && line.category && wholeMinutes(line.minutes) !== null);

  const submit = () =>
    price.mutate({
      lines: kept.map((line) => ({
        ...(line.lineKey ? { lineKey: line.lineKey } : {}),
        title: line.title.trim(),
        category: line.category,
        minutes: wholeMinutes(line.minutes),
        parts: line.parts.map(({ skuCode, name, quantity }) =>
          skuCode ? { skuCode, quantity } : { name, quantity },
        ),
      })),
    });

  return (
    <details className="dv-more">
      <summary>Set the time and parts</summary>
      <div className="hs-stack">
        {lines.map((line, index) => {
          const nth = lines.length > 1 ? ` ${index + 1}` : '';
          return (
            <fieldset key={line.lineKey ?? index} className="hs-card hs-stack hs-found-line">
              <legend>Work{nth}</legend>
              <label className="hs-stack">
                What the work is{nth}
                <input
                  value={line.title}
                  maxLength={160}
                  disabled={line.removed}
                  onChange={(event) => change(index, { title: event.target.value })}
                  className="hs-field"
                />
              </label>
              <label className="hs-stack">
                Category{nth}
                <select
                  value={line.category}
                  disabled={line.removed}
                  onChange={(event) => change(index, { category: event.target.value as Category })}
                  className="hs-field"
                >
                  <option value="">Choose a category</option>
                  {JOB_CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                      {wordsOf(category)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="hs-stack">
                Minutes{nth}
                <input
                  type="number"
                  min={1}
                  inputMode="numeric"
                  value={line.minutes}
                  disabled={line.removed}
                  onChange={(event) => change(index, { minutes: event.target.value })}
                  className="hs-field"
                />
              </label>
              {!line.removed && (
                <MaterialPicker
                  label={`Materials for work${nth || ' found'}`}
                  chosen={line.parts}
                  onChange={(parts) => change(index, { parts })}
                />
              )}
              {lines.length > 1 && (
                <label className="hs-row">
                  <input
                    type="checkbox"
                    checked={line.removed}
                    onChange={(event) => change(index, { removed: event.target.checked })}
                  />
                  Take off work{nth}
                </label>
              )}
            </fieldset>
          );
        })}
        <Button variant="dark" block={false} disabled={!ready} busy={price.isPending} onClick={submit}>
          Send my price to the customer
        </Button>
        {price.isError && (
          <p role="alert" className="hs-alert">
            {refusalOf(price.error) === 'stale'
              ? 'A price has already gone to the customer, or the work was answered.'
              : 'That price was not accepted. Check the times and parts.'}
          </p>
        )}
      </div>
    </details>
  );
}
