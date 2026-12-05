/**
 * Extra or changed work a handyman filmed that Handy could not settle (`found_work`): his video,
 * words and photos, what Handy heard, asked and made of it, and the operator's own time, parts and
 * agreed lines to take off. The price card works out the money, and the price goes straight to the
 * customer.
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
  gas: 'It names gas work, which Handy never prices: it needs a Gas Safe registered engineer.',
  asbestos: 'It names asbestos, which Handy never prices: it needs an asbestos specialist.',
};

export function FoundWorkFacts({ item }: { item: FoundWork }) {
  return (
    <div className="hs-stack">
      <p>{item.handymanName} found extra or changed work on site.</p>
      {item.description && <blockquote>{item.description}</blockquote>}
      <MediaStrip
        items={[
          ...(item.video?.url
            ? [{ url: item.video.url, kind: 'video' as const, label: 'Video of the work' }]
            : []),
          ...item.photos.flatMap((photo, index) =>
            photo.url
              ? [
                  {
                    url: photo.url,
                    kind: 'photo' as const,
                    label: `Photo ${index + 1} of ${item.photos.length}`,
                  },
                ]
              : [],
          ),
        ]}
      />
      {item.videoWords && <p className="hs-found-heard">{item.videoWords}</p>}
      {item.questions.length > 0 && (
        <dl aria-label="Handy’s questions" className="hs-found-asked">
          {item.questions.map(({ question, answer }, index) => (
            <div key={index}>
              <dt>{question}</dt>
              <dd>{answer ?? 'Not answered yet.'}</dd>
            </div>
          ))}
        </dl>
      )}
      {item.estimate.length === 0 && item.removeLineKeys.length === 0 ? (
        <p>Handy has no price for it.</p>
      ) : (
        <ul aria-label="Handy’s estimate">
          {item.estimate.map((line) => (
            <li key={line.lineKey}>
              {line.title}
              {line.replaces ? `, instead of ${agreedTitle(item, line.replaces)}` : ''}:{' '}
              {minutesLabel(line.minutes)}, {formatPence(line.pricePence)}
              {line.parts.length > 0 &&
                ` (${line.parts.map((part) => `${part.quantity} × ${part.name}`).join(', ')})`}
            </li>
          ))}
          {item.removeLineKeys.map((key) => (
            <li key={key}>Take off: {agreedTitle(item, key)}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

const agreedTitle = (item: FoundWork, lineKey: string) =>
  item.agreed.find((line) => line.lineKey === lineKey)?.title ?? 'agreed work';

type Category = (typeof JOB_CATEGORIES)[number];

interface Line {
  lineKey?: string;
  /** The agreed line this one redoes; empty when it is new work. */
  replaces: string;
  title: string;
  category: Category | '';
  minutes: string;
  parts: ChosenMaterial[];
  removed: boolean;
}

const blankLine = (): Line => ({
  replaces: '',
  title: '',
  category: '',
  minutes: '',
  parts: [],
  removed: false,
});

/** Handy's lines to start from. With none of them and nothing to take off, one empty line. */
const startingLines = (item: FoundWork): Line[] =>
  item.estimate.length
    ? item.estimate.map((line) => ({
        lineKey: line.lineKey,
        replaces: line.replaces ?? '',
        title: line.title,
        category: line.category,
        minutes: String(line.minutes),
        parts: line.parts.map((part) => ({ ...part })),
        removed: false,
      }))
    : item.removeLineKeys.length
      ? []
      : [blankLine()];

const wholeMinutes = (typed: string) => {
  const minutes = Number(typed);
  return Number.isInteger(minutes) && minutes > 0 ? minutes : null;
};

export function FoundWorkPrice({ item }: { item: FoundWork }) {
  const price = usePost('deskFoundWorkPrice', { exceptionId: item.id }, ['deskExceptions']);
  const [lines, setLines] = useState<Line[]>(() => startingLines(item));
  const change = (index: number, next: Partial<Line>) =>
    setLines((held) => held.map((line, at) => (at === index ? { ...line, ...next } : line)));
  const [takenOff, setTakenOff] = useState<string[]>(() => [...item.removeLineKeys]);
  const kept = lines.filter((line) => !line.removed);
  const redone = kept.flatMap((line) => (line.replaces ? [line.replaces] : []));
  const off = takenOff.filter((key) => !redone.includes(key));
  const ready =
    (kept.length > 0 || off.length > 0) &&
    (kept.length > 0 || off.length < item.agreed.length) &&
    new Set(redone).size === redone.length &&
    kept.every((line) => line.title.trim() && line.category && wholeMinutes(line.minutes) !== null);

  const submit = () =>
    price.mutate({
      lines: kept.map((line) => ({
        ...(line.lineKey ? { lineKey: line.lineKey } : {}),
        ...(line.replaces ? { replaces: line.replaces } : {}),
        title: line.title.trim(),
        category: line.category,
        minutes: wholeMinutes(line.minutes),
        parts: line.parts.map(({ skuCode, name, quantity }) =>
          skuCode ? { skuCode, quantity } : { name, quantity },
        ),
      })),
      ...(off.length ? { removeLineKeys: off } : {}),
    });

  return (
    <details className="dv-more">
      <summary>Set the time, parts and changes</summary>
      <div className="hs-stack">
        {lines.map((line, index) => {
          const nth = lines.length > 1 ? ` ${index + 1}` : '';
          return (
            <fieldset key={line.lineKey ?? index} className="hs-card hs-stack hs-found-line">
              <legend>Work{nth}</legend>
              {item.agreed.length > 0 && (
                <label className="hs-stack">
                  What it replaces{nth}
                  <select
                    value={line.replaces}
                    disabled={line.removed}
                    onChange={(event) => change(index, { replaces: event.target.value })}
                    className="hs-field"
                  >
                    <option value="">Nothing: it is new work</option>
                    {item.agreed.map((agreed) => (
                      <option key={agreed.lineKey} value={agreed.lineKey}>
                        {agreed.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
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
              {(lines.length > 1 || item.agreed.length > 0) && (
                <label className="hs-row">
                  <input
                    type="checkbox"
                    checked={line.removed}
                    onChange={(event) => change(index, { removed: event.target.checked })}
                  />
                  Leave out work{nth}
                </label>
              )}
            </fieldset>
          );
        })}
        <Button
          variant="ghost"
          block={false}
          disabled={lines.length >= 12}
          onClick={() => setLines((held) => [...held, blankLine()])}
        >
          Add a line of work
        </Button>
        {item.agreed.length > 0 && (
          <fieldset className="hs-card hs-stack">
            <legend>Agreed work to take off</legend>
            {item.agreed.map((agreed) => (
              <label key={agreed.lineKey} className="hs-row">
                <input
                  type="checkbox"
                  checked={takenOff.includes(agreed.lineKey) && !redone.includes(agreed.lineKey)}
                  disabled={redone.includes(agreed.lineKey)}
                  onChange={(event) =>
                    setTakenOff((held) =>
                      event.target.checked
                        ? [...held, agreed.lineKey]
                        : held.filter((key) => key !== agreed.lineKey),
                    )
                  }
                />
                {agreed.title}, {formatPence(agreed.pricePence)}
              </label>
            ))}
          </fieldset>
        )}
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
