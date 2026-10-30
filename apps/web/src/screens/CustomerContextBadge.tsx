/**
 * What the desk read of the customer's situation (the segmentation design, slice 1, the shadow
 * version), for Ben: whose property the job is in and what matters most to them, with the evidence
 * it read, the customer's own words first. He marks it right, or wrong with what it should have read;
 * his marks are how precise the reading is, and nothing the customer sees changes until they show it
 * is. It never changes a price.
 */
import {
  CONTEXT_NEED,
  CONTEXT_PROPERTY,
  type ContextNeed,
  type ContextProperty,
  type CustomerContextView,
} from '@handy-os/contracts';
import { Button, Chip } from '@handy-os/ui';
import { useState } from 'react';
import { LIVE_REFRESH_MS, refusalOf, usePost, useRoute } from '../api/hooks';
import { Muted } from '../ui/chrome';

const PROPERTY_WORDS: Record<ContextProperty, string> = {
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
  if (!reading) return null;
  const marked = current.data?.mark;
  const refused = mark.isError
    ? (REFUSED[refusalOf(mark.error) ?? ''] ?? 'That did not go through. Try again.')
    : null;
  const send = (body: Record<string, unknown>) =>
    mark.mutate({ reading: reading.n, ...body }, { onSuccess: () => setDraft(null) });
  return (
    <div className="hs-stack" aria-label="Customer context">
      <Muted>How we read them. Shown to nobody else, and it never changes the price.</Muted>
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
