/**
 * "Waiting for your yes": the pages and offers the Handy agent drafted, each with a preview, the
 * figures that chose it (each opening its jobs) and the founder's three answers: Approve, Change
 * (edit, then approve; recorded as edited) and Reject with a reason. Nothing here publishes a page or
 * an offer; an approved draft is a record the later pieces act on.
 */
import {
  MAX_WAITING_GROWTH_DRAFTS,
  type GrowthDraftInput,
  type GrowthDraftsView,
  type GrowthDraftView,
  type OfferDraftFields,
  type PageDraftFields,
} from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useState } from 'react';
import { Link } from 'wouter';
import { refusalOf, usePost, useRoute } from '../api/hooks';
import { jobHref } from './HandymanWork';

const changes = ['growthDrafts', 'founderView'] as const;

const SOURCE_WORDS: Record<string, string> = {
  paid_jobs_by_page: 'Paid jobs by page',
  paid_jobs_by_campaign: 'Paid jobs by campaign',
  page_test: 'Page test',
  paid_jobs_by_offer: 'Paid jobs by offer',
  search_console: 'Searches',
  diary_room: 'Room in the diary',
};

/** The API's refusal, in plain words: a failed content check names its field. */
function refusalWords(error: unknown): string {
  const code = refusalOf(error) ?? 'failed';
  if (code.startsWith('content: ')) return `Not saved. ${code.slice('content: '.length)}.`;
  if (code === 'not_waiting') return 'This draft was already answered or has lapsed.';
  return 'That did not work. Try again.';
}

function Preview({ draft }: { draft: GrowthDraftView }) {
  if (draft.kind === 'offer') {
    const f = draft.fields as OfferDraftFields;
    return (
      <div className="hs-stack">
        <h3>{f.name}</h3>
        <p>{f.pageWords}</p>
        <p className="hs-mut">
          Live {f.startDay} to {f.endDay}. WhatsApp opens with: “{f.whatsappWords}”
        </p>
      </div>
    );
  }
  const f = draft.fields as PageDraftFields;
  return (
    <div className="hs-stack">
      <h3>{f.title}</h3>
      <p className="hs-mut">
        {f.trade} in {f.suburb ?? f.city}. Kept out of search results until you approve it.
      </p>
      <p>{f.intro}</p>
      {f.sections.slice(0, 1).map((s) => (
        <p key={s.heading}>
          <b>{s.heading}.</b> {s.body}
        </p>
      ))}
    </div>
  );
}

function Reason({ draft, titles }: { draft: GrowthDraftView; titles: ReadonlyMap<string, string> }) {
  return (
    <ul className="fp-lines" aria-label="Why it was drafted">
      {draft.reason.figures.map((figure, i) => (
        <li key={`${figure.source}:${i}`}>
          <span>{SOURCE_WORDS[figure.source] ?? figure.source}: </span>
          {figure.jobIds.length ? (
            <details>
              <summary>
                {figure.label}: <span className="fp-num">{figure.value}</span>
              </summary>
              <ul aria-label={`The ${figure.jobIds.length} jobs behind ${figure.label}`}>
                {figure.jobIds.map((jobId) => (
                  <li key={jobId}>
                    <Link href={jobHref(jobId)}>{titles.get(jobId) ?? 'A job'}</Link>
                  </li>
                ))}
              </ul>
            </details>
          ) : (
            <span>
              {figure.label}: <span className="fp-num">{figure.value}</span>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function Field({
  label,
  value,
  onChange,
  long,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  long?: boolean;
}) {
  return (
    <label className="hs-stack">
      {label}
      {long ? (
        <textarea className="hs-field" rows={4} value={value} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input className="hs-field" value={value} onChange={(e) => onChange(e.target.value)} />
      )}
    </label>
  );
}

/** The words of a draft the founder may edit; the shape, trade, place and dates stay the agent's. */
function Editor({
  draft,
  onSave,
  busy,
}: {
  draft: GrowthDraftView;
  onSave: (input: GrowthDraftInput) => void;
  busy: boolean;
}) {
  const [fields, setFields] = useState(draft.fields);
  const set = (patch: Record<string, unknown>) => setFields((f) => ({ ...f, ...patch }) as typeof f);
  if (draft.kind === 'offer') {
    const f = fields as OfferDraftFields;
    return (
      <form
        className="hs-stack"
        aria-label="Change the offer"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({ kind: 'offer', fields: f });
        }}
      >
        <Field label="Name" value={f.name} onChange={(name) => set({ name })} />
        <Field
          label="The offer in one line"
          value={f.pageWords}
          onChange={(pageWords) => set({ pageWords })}
        />
        <Field
          label="First words of the WhatsApp message"
          value={f.whatsappWords}
          onChange={(whatsappWords) => set({ whatsappWords })}
        />
        <Button type="submit" busy={busy}>
          Save and approve
        </Button>
      </form>
    );
  }
  const f = fields as PageDraftFields;
  return (
    <form
      className="hs-stack"
      aria-label="Change the page"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ kind: 'page', fields: f });
      }}
    >
      <Field label="Title" value={f.title} onChange={(title) => set({ title })} />
      <Field
        label="Search description"
        value={f.metaDescription}
        onChange={(metaDescription) => set({ metaDescription })}
      />
      <Field label="Introduction" long value={f.intro} onChange={(intro) => set({ intro })} />
      {f.sections.map((section, i) => (
        <Field
          key={section.heading}
          label={`Section: ${section.heading}`}
          long
          value={section.body}
          onChange={(body) => set({ sections: f.sections.map((s, j) => (j === i ? { ...s, body } : s)) })}
        />
      ))}
      <Button type="submit" busy={busy}>
        Save and approve
      </Button>
    </form>
  );
}

function Draft({ draft, titles }: { draft: GrowthDraftView; titles: ReadonlyMap<string, string> }) {
  const approve = usePost('growthDraftApprove', { id: draft.id }, changes);
  const change = usePost('growthDraftChange', { id: draft.id }, changes);
  const reject = usePost('growthDraftReject', { id: draft.id }, changes);
  const [mode, setMode] = useState<'none' | 'change' | 'reject'>('none');
  const [reason, setReason] = useState('');
  const [refused, setRefused] = useState<string | null>(null);
  const failed = (error: unknown) => setRefused(refusalWords(error));
  return (
    <li className="hs-card hs-stack" aria-label={draft.kind === 'offer' ? 'Offer draft' : 'Page draft'}>
      <Preview draft={draft} />
      <Reason draft={draft} titles={titles} />
      {mode === 'change' && (
        <Editor
          draft={draft}
          busy={change.isPending}
          onSave={(input) => {
            setRefused(null);
            change.mutate({ draft: input }, { onError: failed });
          }}
        />
      )}
      {mode === 'reject' && (
        <form
          className="hs-stack"
          aria-label="Reject the draft"
          onSubmit={(e) => {
            e.preventDefault();
            setRefused(null);
            reject.mutate({ reason: reason.trim() }, { onError: failed });
          }}
        >
          <Field label="Why not" value={reason} onChange={setReason} />
          <Button type="submit" variant="ghost" busy={reject.isPending} disabled={reason.trim() === ''}>
            Reject
          </Button>
        </form>
      )}
      {refused && <p role="alert">{refused}</p>}
      <div className="fp-actions">
        <Button
          busy={approve.isPending}
          block={false}
          onClick={() => {
            setRefused(null);
            approve.mutate({}, { onError: failed });
          }}
        >
          Approve
        </Button>
        <Button variant="ghost" block={false} onClick={() => setMode(mode === 'change' ? 'none' : 'change')}>
          Change
        </Button>
        <Button variant="ghost" block={false} onClick={() => setMode(mode === 'reject' ? 'none' : 'reject')}>
          Reject
        </Button>
      </div>
    </li>
  );
}

export function GrowthDrafts({ waiting }: { waiting: number }) {
  const drafts = useRoute('growthDrafts', undefined, { enabled: waiting > 0 });
  const view: GrowthDraftsView | undefined = drafts.data;
  const titles = new Map((view?.jobs ?? []).map((job) => [job.jobId, job.title]));
  return (
    <section aria-label="Waiting for your yes" className="fp-sec">
      <h2>Waiting for your yes</h2>
      <p className="fp-num" aria-label="Drafts waiting">
        {waiting} of {MAX_WAITING_GROWTH_DRAFTS} places in use
      </p>
      {waiting === 0 ? (
        <p className="hs-mut">No page or offer is waiting for you.</p>
      ) : drafts.isPending ? (
        <p className="hs-mut">Loading the drafts…</p>
      ) : drafts.isError ? (
        <p role="alert">The drafts could not be loaded.</p>
      ) : (
        <ul className="hs-stack" style={{ listStyle: 'none', padding: 0 }}>
          {(view?.waiting ?? []).map((draft) => (
            <Draft key={draft.id} draft={draft} titles={titles} />
          ))}
        </ul>
      )}
    </section>
  );
}
