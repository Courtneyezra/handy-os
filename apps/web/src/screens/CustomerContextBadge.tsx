/**
 * The legacy reading remains markable alongside the evidence-backed picture and optional call
 * checklist. Presentation rules and correction authority live in packages/desk/src/customer-picture.ts.
 */
import {
  CONTEXT_NEED,
  CONTEXT_PROPERTY,
  type ContextNeed,
  type ContextProperty,
  type CustomerContextView,
  type CustomerPicture,
} from '@handy-os/contracts';
import { Button, Chip } from '@handy-os/ui';
import { useState } from 'react';
import { LIVE_REFRESH_MS, refusalOf, usePost, useRoute } from '../api/hooks';
import { Muted } from '../ui/chrome';

const PROPERTY_WORDS: Record<ContextProperty, string> = {
  unknown: 'Property not known',
  own_home: 'Own home',
  landlord: 'Landlord',
  managing_agent: 'Letting agent or manager',
  business_premises: 'Business premises',
};

const NEED_WORDS: Record<ContextNeed, string> = {
  none: 'Nothing in particular',
  hands_off: 'Hands-off',
  list: 'List of small jobs',
  urgent: 'Urgent',
  price_focused: 'Price-focused',
  reassurance: 'Reassurance',
};

type Evidence = CustomerContextView['evidence'][number];

/** An observed signal in words; a said one is the customer's own. */
function evidenceWords(e: Evidence): string {
  if (e.quote) return `“${e.quote}”`;
  switch (e.kind) {
    case 'company_name_given':
      return 'Named a company';
    case 'company_email_domain':
      return 'Writes from a company email';
    case 'jobs_listed':
      return `${String(e.value)} jobs listed`;
    case 'timeframe_urgent':
      return 'Said it is urgent';
    case 'router_price_negotiation':
      return 'Asked to bring the price down';
    case 'staff_set': {
      const value = String(e.value);
      return `Set by the desk: ${PROPERTY_WORDS[value as ContextProperty] ?? NEED_WORDS[value as ContextNeed] ?? value}`;
    }
    default:
      return e.kind.replaceAll('_', ' ');
  }
}

const REFUSED: Record<string, string> = {
  reading_moved_on: 'The reading changed while you were looking. Check it again.',
  no_reading: 'There is nothing read yet.',
};

export function CustomerContextBadge({ jobId }: { jobId: string }) {
  const current = useRoute('deskJobContext', { jobId }, { refetchInterval: LIVE_REFRESH_MS });
  const mark = usePost('deskMarkContext', { jobId }, ['deskJobContext']);
  const [draft, setDraft] = useState<{
    reading: number;
    property: ContextProperty;
    need: ContextNeed;
  } | null>(null);
  const reading = current.data?.reading;
  if (!reading)
    return current.data?.picture || current.data?.callChecklist?.length ? (
      <div className="hs-stack" aria-label="Customer context">
        <PictureDetails view={current.data ?? null} />
        <CallPictureChecklist jobId={jobId} view={current.data ?? null} />
      </div>
    ) : null;
  const marked = current.data?.mark;
  const refused = mark.isError
    ? (REFUSED[refusalOf(mark.error) ?? ''] ?? 'That did not go through. Try again.')
    : null;
  const send = (body: Record<string, unknown>) =>
    mark.mutate({ reading: reading.n, ...body }, { onSuccess: () => setDraft(null) });
  return (
    <div className="hs-stack" aria-label="Customer context">
      <Muted>Context for clear replies and quotes. It never changes the price.</Muted>
      <PictureDetails view={current.data ?? null} />
      <CallPictureChecklist jobId={jobId} view={current.data ?? null} />
      <div className="hs-row">
        <Chip tone={reading.propertyBand === 'high' ? 'a' : 's'}>{PROPERTY_WORDS[reading.property]}</Chip>
        {reading.need !== 'none' && (
          <Chip tone={reading.needBand === 'high' ? 'a' : 's'}>{NEED_WORDS[reading.need]}</Chip>
        )}
      </div>
      {current.data!.evidence.length ? (
        <ul className="hs-tiny" aria-label="What it read">
          {current.data!.evidence.map((e, i) => (
            <li key={`${e.kind}-${i}`}>{evidenceWords(e)}</li>
          ))}
        </ul>
      ) : (
        <Muted>Nothing read yet, so the standard quote.</Muted>
      )}
      {marked && !draft ? (
        <p role="status" className="hs-tiny">
          Marked {marked.verdict}.
        </p>
      ) : draft ? (
        <div className="hs-stack">
          <label className="hs-stack">
            Whose property
            <select
              className="hs-field"
              value={draft.property}
              onChange={(event) => setDraft({ ...draft, property: event.target.value as ContextProperty })}
            >
              {CONTEXT_PROPERTY.map((value) => (
                <option key={value} value={value}>
                  {PROPERTY_WORDS[value]}
                </option>
              ))}
            </select>
          </label>
          <label className="hs-stack">
            What matters most
            <select
              className="hs-field"
              value={draft.need}
              onChange={(event) => setDraft({ ...draft, need: event.target.value as ContextNeed })}
            >
              {CONTEXT_NEED.map((value) => (
                <option key={value} value={value}>
                  {NEED_WORDS[value]}
                </option>
              ))}
            </select>
          </label>
          <div className="hs-row">
            <Button
              variant="dark"
              block={false}
              size="sm"
              busy={mark.isPending}
              onClick={() => send({ ...draft, verdict: 'wrong' })}
            >
              Save
            </Button>
            <Button variant="ghost" block={false} size="sm" onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="hs-row">
          <Button
            variant="ghost"
            block={false}
            size="sm"
            busy={mark.isPending}
            onClick={() => send({ verdict: 'right' })}
          >
            Right
          </Button>
          <Button
            variant="ghost"
            block={false}
            size="sm"
            onClick={() => setDraft({ reading: reading.n, property: reading.property, need: reading.need })}
          >
            Wrong
          </Button>
        </div>
      )}
      {refused && <span role="alert">{refused}</span>}
    </div>
  );
}

function CallPictureChecklist({ jobId, view }: { jobId: string; view: CustomerContextView | null }) {
  const save = usePost('deskSetPicture', { jobId }, ['deskJobContext']);
  const [choices, setChoices] = useState<Record<string, string>>({});
  if (!view?.callChecklist?.length) return null;
  return (
    <details className="hs-stack">
      <summary>Optional call checklist</summary>
      <Muted>
        Only gaps are shown. Capture what they tell you if it comes up naturally. Leave anything unknown. A
        suggestion counts after the customer agrees.
      </Muted>
      {view.callChecklist.map((gap) => (
        <div className="hs-stack" key={gap.dimension}>
          <label>
            {gap.prompt}
            <select
              className="hs-field"
              aria-label={gap.prompt}
              value={choices[gap.dimension] ?? 'unknown'}
              onChange={(e) => setChoices({ ...choices, [gap.dimension]: e.target.value })}
            >
              {gap.options.map((value) => (
                <option key={value} value={value}>
                  {value.replaceAll('_', ' ')}
                </option>
              ))}
            </select>
          </label>
          <div className="hs-row">
            <Button
              size="sm"
              block={false}
              busy={save.isPending}
              disabled={!choices[gap.dimension] || choices[gap.dimension] === 'unknown'}
              onClick={() =>
                save.mutate({
                  pictureVersion: view.picture?.version ?? 0,
                  dimension: gap.dimension,
                  value: choices[gap.dimension],
                  basis: 'staff_set',
                })
              }
            >
              Record customer fact
            </Button>
            <Button
              size="sm"
              variant="ghost"
              block={false}
              busy={save.isPending}
              disabled={!choices[gap.dimension] || choices[gap.dimension] === 'unknown'}
              onClick={() =>
                save.mutate({
                  pictureVersion: view.picture?.version ?? 0,
                  dimension: gap.dimension,
                  value: choices[gap.dimension],
                  basis: 'staff_suggested',
                })
              }
            >
              Suggestion only
            </Button>
          </div>
        </div>
      ))}
      {save.isError && (
        <span role="alert">The picture may have changed. Refresh and check before saving.</span>
      )}
    </details>
  );
}

/**
 * Statements the picture could not take at its word (a "no" or "not" in or near the customer's
 * words). They confirm nothing and move no money; they are here to read, not on the queue.
 */
export function PictureNotices({ notices }: { notices: CustomerPicture['notices'] }) {
  if (!notices?.length) return null;
  return (
    <ul className="hs-tiny" aria-label="Customer statements to check">
      {notices.map((notice) => (
        <li key={notice.id}>
          To check, not confirmed: {notice.dimension.replaceAll(/([a-z])([A-Z])/g, '$1 $2')}{' '}
          {notice.polarity === 'negated' ? 'not ' : ''}
          {notice.value.replaceAll('_', ' ')} — “{notice.quote}”
        </li>
      ))}
    </ul>
  );
}

function PictureDetails({ view }: { view: CustomerContextView | null }) {
  if (!view?.picture) return null;
  const picture = view.picture;
  const known = picture.facts.filter((f) => f.value !== null);
  const latest = view.presentationHistory?.at(-1);
  return (
    <div className="hs-stack">
      {known.length > 0 && (
        <ul className="hs-tiny" aria-label="Customer facts">
          {known.map((fact) => (
            <li key={fact.id}>
              {fact.dimension.replaceAll(/([a-z])([A-Z])/g, '$1 $2')}: {fact.value!.replaceAll('_', ' ')} (
              {fact.basis === 'staff_suggested' ? 'suggestion, awaiting customer agreement' : fact.status})
              {picture.evidence
                .filter((e) => fact.evidenceIds.includes(e.id) && e.quote)
                .map((e) => (
                  <span key={e.id}> — “{e.quote}”</span>
                ))}
            </li>
          ))}
        </ul>
      )}
      <PictureNotices notices={picture.notices} />
      {view.presentation && (
        <Muted>
          Quote focus: {view.presentation.leadWith.replaceAll('_', ' ')}. Detail: {view.presentation.detail}.
        </Muted>
      )}
      {latest && (
        <Muted>
          Latest {latest.purpose} used picture {latest.pictureVersion}
          {latest.replyTurnId ? ' and was sent' : latest.quoteVersionId ? ' and was drafted' : ''}.
        </Muted>
      )}
    </div>
  );
}
