/**
 * "Waiting for your yes": the pages and offers the Handy agent drafted, each with a preview, the
 * figures that chose it (each opening its jobs) and the founder's three answers: Approve, Change
 * (edit, then approve; recorded as edited) and Reject with a reason. Approving an offer adds it to the
 * Offers page. Approving a page publishes it on the website (a page record). A page draft has a
 * preview link that expires, and "Live pages" lists what is published, each with Unpublish.
 */
import {
  CAMPAIGN_PHOTOS,
  MAPS_GRID_SIZE,
  MAX_WAITING_GROWTH_DRAFTS,
  mapsRankMoves,
  mapsReviewGap,
  type GrowthMapsRank,
  offerGiftRevision,
  offerPounds,
  type CampaignDraftFields,
  pageIndexCause,
  pageIndexReasonWords,
  type PageIndexingNews,
  type GrowthDraftInput,
  type GrowthDraftsView,
  type TregStop,
  type GrowthDraftView,
  type OfferDraftViewFields,
  type PageRecordView,
  type PageDraftFields,
} from '@handy-os/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@handy-os/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { refusalOf, usePost, useRoute } from '../api/hooks';
import { jobHref } from './HandymanWork';
import { REFUSAL_WORDS } from './offerRefusals';

const changes = ['growthDrafts', 'founderView', 'pageRecords'] as const;

const SOURCE_WORDS: Record<string, string> = {
  paid_jobs_by_page: 'Paid jobs by page',
  paid_jobs_by_campaign: 'Paid jobs by campaign',
  page_test: 'Page test',
  paid_jobs_by_offer: 'Paid jobs by offer',
  search_console: 'Searches',
  diary_room: 'Room in the diary',
  paid_jobs_by_trade: 'Paid jobs by trade',
  live_offer: 'The live offer',
};

/** The API's refusal, in plain words: a failed content check names its field. */
function refusalWords(error: unknown, kind: GrowthDraftView['kind']): string {
  const code = refusalOf(error) ?? 'failed';
  if (code.startsWith('content: ')) return `Not saved. ${code.slice('content: '.length)}.`;
  if (code === 'not_found' && kind === 'page') return 'That page draft is no longer there: reload the page.';
  // An approved offer goes through the Offers page's own save, so its refusals read as they do there.
  if (kind === 'offer' && REFUSAL_WORDS[code] && code !== 'forbidden') return REFUSAL_WORDS[code]!;
  if (code === 'not_waiting') return 'This draft was already answered or has lapsed.';
  if (code === 'gift_changed')
    return 'The gift terms changed since you read them. They are shown again above: read them, then approve.';
  if (code === 'preview_unavailable') return 'Previews are not set up on this server yet.';
  if (code === 'page_test_running')
    return 'A page test is running, so this version waits. Stop the test on the who-books screen, then approve it.';
  return 'That did not work. Try again.';
}

/** What the code fills into a brief's words: the live offer's minimum spend, from its own gift. */
const filled = (text: string, draft: GrowthDraftView) =>
  draft.gift ? text.replaceAll('{minimum}', offerPounds(draft.gift.minQuotePence)) : text;

function Preview({ draft }: { draft: GrowthDraftView }) {
  if (draft.kind === 'campaign') {
    const f = draft.fields as CampaignDraftFields;
    return (
      <div className="hs-stack">
        <h3>Campaign brief for {f.month}</h3>
        <ol aria-label="Angles" className="hs-stack">
          {f.angles.map((angle, i) => (
            <li key={i} aria-label={`Angle ${i + 1}`}>
              <b>{filled(angle.headline, draft)}</b>
              <p>{filled(angle.lines[0], draft)}</p>
              <p>{filled(angle.lines[1], draft)}</p>
              <p className="hs-mut">
                {SOURCE_WORDS[angle.source] ?? angle.source}
                {angle.trade ? `, ${angle.trade.replace(/_/g, ' ')}` : ''}. Photo from our website:{' '}
                {CAMPAIGN_PHOTOS[angle.photo] ?? angle.photo}.
              </p>
            </li>
          ))}
        </ol>
      </div>
    );
  }
  if (draft.kind === 'offer') {
    const f = draft.fields as OfferDraftViewFields;
    return (
      <div className="hs-stack">
        <h3>{f.name}</h3>
        <p>{f.pageWords}</p>
        <p className="hs-mut">
          Live {f.startDay} to {f.endDay}
          {draft.snow ? ', with snow on the website' : ''}. WhatsApp opens with: “{f.whatsappWords}”
        </p>
        {draft.gift ? (
          <p className="hs-mut">
            Gift terms, copied by code from the last offer you approved, or from the welcome gift if you have
            approved none: one job of up to {draft.gift.maxMinutes} minutes on a booking of £
            {draft.gift.minQuotePence / 100} or more
            {draft.gift.firstTimeOnly ? ', for first-time customers only' : ''}
            {draft.gift.excludeQuotedCategories
              ? ', in a category the quote does not already have'
              : ', in any category'}
            , and the handyman paid {draft.gift.handymanPayBps / 100}% of the normal rate for it. The agent
            does not set them.
          </p>
        ) : null}
      </div>
    );
  }
  const f = draft.fields as PageDraftFields;
  return (
    <div className="hs-stack">
      <h3>{f.title}</h3>
      <p className="hs-mut">
        {f.trade} in {f.suburb ?? f.city}. Search description: {f.metaDescription}
      </p>
      <p>{f.intro}</p>
      <ul aria-label="Benefits">
        {f.benefits.map((benefit) => (
          <li key={benefit}>{benefit}</li>
        ))}
      </ul>
      {f.sections.map((s) => (
        <p key={s.heading}>
          <b>{s.heading}.</b> {s.body}
        </p>
      ))}
      <dl aria-label="Questions">
        {f.faq.map((item) => (
          <div key={item.q}>
            <dt>{item.q}</dt>
            <dd>{item.a}</dd>
          </div>
        ))}
      </dl>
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
              <span className="hs-mut"> (no jobs behind this figure)</span>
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
  onPreview,
  onEdited,
  busy,
  cancel,
  previewed,
}: {
  draft: GrowthDraftView;
  onSave: (input: GrowthDraftInput) => void;
  /** Preview the words as typed now, before Save and approve publishes them. */
  onPreview: (input: GrowthDraftInput) => void;
  /** The typed words changed, so a preview link made before is of words no longer on screen. */
  onEdited: () => void;
  busy: boolean;
  cancel: ReactNode;
  /** What came of the preview of these words (working, its link or its refusal), shown beside its button. */
  previewed: ReactNode;
}) {
  const [fields, setFields] = useState(draft.fields);
  // Kept as typed, so a new line can be started; split into benefits on save.
  const [benefitsText, setBenefitsText] = useState(
    draft.kind === 'page' ? (draft.fields as PageDraftFields).benefits.join('\n') : '',
  );
  const [snow, setSnow] = useState(draft.snow);
  const set = (patch: Record<string, unknown>) => {
    onEdited();
    setFields((f) => ({ ...f, ...patch }) as typeof f);
  };
  if (draft.kind === 'campaign') {
    const f = fields as CampaignDraftFields;
    const angle = (i: number, patch: Partial<CampaignDraftFields['angles'][number]>) =>
      set({ angles: f.angles.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
    return (
      <form
        className="hs-stack"
        aria-label="Change the brief"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({ kind: 'campaign', fields: f });
        }}
      >
        {f.angles.map((a, i) => (
          <div className="hs-stack" key={i}>
            <Field
              label={`Angle ${i + 1} headline`}
              value={a.headline}
              onChange={(headline) => angle(i, { headline })}
            />
            <Field
              label={`Angle ${i + 1} line 1`}
              value={a.lines[0]}
              onChange={(line) => angle(i, { lines: [line, a.lines[1]] })}
            />
            <Field
              label={`Angle ${i + 1} line 2`}
              value={a.lines[1]}
              onChange={(line) => angle(i, { lines: [a.lines[0], line] })}
            />
          </div>
        ))}
        <Button type="submit" busy={busy}>
          Save and approve
        </Button>
        {cancel}
      </form>
    );
  }
  if (draft.kind === 'offer') {
    const f = fields as OfferDraftViewFields;
    return (
      <form
        className="hs-stack"
        aria-label="Change the offer"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({ kind: 'offer', fields: { ...f, snow } });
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
        <label className="hs-row">
          <input type="checkbox" checked={snow} onChange={(e) => setSnow(e.target.checked)} />
          Snow falls on the website while it is live
        </label>
        <Button type="submit" busy={busy}>
          Save and approve
        </Button>
        {cancel}
      </form>
    );
  }
  const f = fields as PageDraftFields;
  const typed = (): GrowthDraftInput => ({
    kind: 'page',
    fields: { ...f, benefits: benefitsText.split('\n').filter((line) => line.trim() !== '') },
  });
  return (
    <form
      className="hs-stack"
      aria-label="Change the page"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(typed());
      }}
    >
      <Field label="Title" value={f.title} onChange={(title) => set({ title })} />
      <Field
        label="Search description"
        long
        value={f.metaDescription}
        onChange={(metaDescription) => set({ metaDescription })}
      />
      <Field label="Introduction" long value={f.intro} onChange={(intro) => set({ intro })} />
      <Field
        label="Benefits, one to a line"
        long
        value={benefitsText}
        onChange={(text) => {
          onEdited();
          setBenefitsText(text);
        }}
      />
      {f.sections.map((section, i) => (
        <div className="hs-stack" key={i}>
          <Field
            label={`Section ${i + 1} heading`}
            value={section.heading}
            onChange={(heading) =>
              set({ sections: f.sections.map((s, j) => (j === i ? { ...s, heading } : s)) })
            }
          />
          <Field
            label={`Section ${i + 1} text`}
            long
            value={section.body}
            onChange={(body) => set({ sections: f.sections.map((s, j) => (j === i ? { ...s, body } : s)) })}
          />
        </div>
      ))}
      {f.faq.map((item, i) => (
        <div className="hs-stack" key={i}>
          <Field
            label={`Question ${i + 1}`}
            value={item.q}
            onChange={(q) => set({ faq: f.faq.map((x, j) => (j === i ? { ...x, q } : x)) })}
          />
          <Field
            label={`Answer ${i + 1}`}
            long
            value={item.a}
            onChange={(a) => set({ faq: f.faq.map((x, j) => (j === i ? { ...x, a } : x)) })}
          />
        </div>
      ))}
      <Button variant="ghost" block={false} onClick={() => onPreview(typed())}>
        Preview these words
      </Button>
      {previewed}
      <Button type="submit" busy={busy}>
        Save and approve
      </Button>
      {cancel}
    </form>
  );
}

function Draft({ draft, titles }: { draft: GrowthDraftView; titles: ReadonlyMap<string, string> }) {
  const approve = usePost('growthDraftApprove', { id: draft.id }, changes);
  const change = usePost('growthDraftChange', { id: draft.id }, changes);
  const reject = usePost('growthDraftReject', { id: draft.id }, changes);
  const preview = usePost('growthDraftPreview', { id: draft.id }, []);
  const [mode, setMode] = useState<'none' | 'change' | 'reject'>('none');
  const [reason, setReason] = useState('');
  const [refused, setRefused] = useState<string | null>(null);
  const queries = useQueryClient();
  const failed = (error: unknown) => {
    setRefused(refusalWords(error, draft.kind));
    // A stale gift is read again, so the founder sees the terms the next yes would publish.
    if (refusalOf(error) === 'gift_changed') void queries.invalidateQueries({ queryKey: ['growthDrafts'] });
  };
  // A server from before offers were published cannot approve one: only Reject is offered then.
  const cannotPublish = draft.kind === 'offer' && !draft.gift;
  // A preview that was refused is said beside the button that asked, which for the edited words is the one
  // by Save and approve, not at the foot of the draft.
  const [previewRefused, setPreviewRefused] = useState<string | null>(null);
  // One preview request at a time: the API keeps the newest one's words, and a request that finished its
  // write late would otherwise replace them and end the link on screen. A preview asked for meanwhile
  // waits and is sent when the one before it has answered; typing again drops it.
  const flying = useRef(false);
  const waitingFor = useRef<{ draft?: GrowthDraftInput } | null>(null);
  // Counts the edits and cancels; a reply to a request sent before the latest one describes words no longer
  // on screen, so its error is not shown.
  const epoch = useRef(0);
  const supersede = () => {
    epoch.current += 1;
    waitingFor.current = null;
    setPreviewRefused(null);
    preview.reset();
  };
  const requestPreview = async (body: { draft?: GrowthDraftInput }) => {
    if (flying.current) {
      waitingFor.current = body;
      return;
    }
    flying.current = true;
    setPreviewRefused(null);
    const sent = epoch.current;
    try {
      await preview.mutateAsync(body);
    } catch (error) {
      if (sent === epoch.current) setPreviewRefused(refusalWords(error, draft.kind));
    } finally {
      flying.current = false;
      const next = waitingFor.current;
      waitingFor.current = null;
      if (next) void requestPreview(next);
    }
  };
  const previewResult = (
    <>
      {preview.isPending && <span className="hs-mut">Making the preview…</span>}
      {preview.data && (
        <span>
          <a href={preview.data.url} target="_blank" rel="noreferrer">
            Open the preview
          </a>
          <span className="hs-mut">
            {' '}
            (link ends {new Date(preview.data.expiresAt).toLocaleString('en-GB')})
          </span>
        </span>
      )}
      {previewRefused && <p role="alert">{previewRefused}</p>}
    </>
  );
  // One verdict at a time: while one is on its way no other can be sent.
  const sending = approve.isPending || change.isPending || reject.isPending;
  const back = (
    <Button
      variant="ghost"
      block={false}
      disabled={sending}
      onClick={() => {
        setMode('none');
        setRefused(null);
        supersede();
      }}
    >
      Cancel
    </Button>
  );
  return (
    <li
      className="hs-card hs-stack"
      aria-label={
        draft.kind === 'offer' ? 'Offer draft' : draft.kind === 'campaign' ? 'Campaign brief' : 'Page draft'
      }
    >
      <Preview draft={draft} />
      <Reason draft={draft} titles={titles} />
      {draft.kind === 'campaign' ? (
        <p className="hs-mut">
          Approving keeps this brief. Nothing goes live: a campaign is made, paused, by hand on request, and
          starts only when you start it.
        </p>
      ) : draft.kind === 'page' ? (
        <>
          <p className="hs-mut">
            Approving puts this page on the website within a minute. Unpublish takes it down again.
          </p>
          <div className="fp-actions">
            {mode !== 'change' && (
              <Button
                variant="ghost"
                block={false}
                busy={preview.isPending}
                onClick={() => {
                  setRefused(null);
                  void requestPreview({});
                }}
              >
                Preview on the website
              </Button>
            )}
            {mode !== 'change' && previewResult}
          </div>
        </>
      ) : (
        <p className="hs-mut">Approving adds this offer to the Offers page, live on its first day.</p>
      )}
      {mode === 'change' && (
        <Editor
          draft={draft}
          busy={change.isPending}
          cancel={back}
          previewed={previewResult}
          onEdited={supersede}
          onPreview={(input) => {
            setRefused(null);
            void requestPreview({ draft: input });
          }}
          onSave={(input) => {
            setRefused(null);
            change.mutate(
              { draft: input, ...(draft.gift ? { giftRevision: offerGiftRevision(draft.gift) } : {}) },
              { onError: failed },
            );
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
          {back}
        </form>
      )}
      {cannotPublish && (
        <p className="hs-mut">
          This server cannot add an offer to the Offers page yet, so only Reject is offered until it is
          updated.
        </p>
      )}
      {refused && <p role="alert">{refused}</p>}
      {mode === 'none' && (
        <div className="fp-actions">
          {!cannotPublish && (
            <Button
              busy={approve.isPending}
              disabled={sending}
              block={false}
              onClick={() => {
                setRefused(null);
                approve.mutate(draft.gift ? { giftRevision: offerGiftRevision(draft.gift) } : {}, {
                  onError: failed,
                });
              }}
            >
              Approve
            </Button>
          )}
          {!cannotPublish && (
            <Button variant="ghost" block={false} disabled={sending} onClick={() => setMode('change')}>
              Change
            </Button>
          )}
          <Button variant="ghost" block={false} disabled={sending} onClick={() => setMode('reject')}>
            Reject
          </Button>
        </div>
      )}
    </li>
  );
}

/** Where the weekly run is switched: Founder settings, with a preview of what it does. */
function DraftingNote() {
  return (
    <p className="hs-mut">
      The agent drafts each Monday while Growth drafts is on.{' '}
      <Link href="/desk/settings">Switch it in Settings</Link>.
    </p>
  );
}

const cellWords = (rank: number | null) => (rank === null ? 'not in the list' : `number ${rank}`);

/**
 * What a stop of treg's reads meant for the founder, said of the day it happened: the panel lists a stop until
 * it is shown, so one can be weeks old and is never worded as happening now. A run cut short says some reads had gone.
 */
function tregStopWords(stop: TregStop): string {
  const on = new Date(stop.at).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const cut = stop.partial
    ? ', part-way through that week’s reads, so some were sent and the rest were not'
    : '';
  if (stop.reason === 'uncertain')
    return `On ${on} a call to treg got no answer${cut}, so the agent could not tell whether it was billed. It was counted at its most for that month, was not sent again by itself, and that week’s reads stopped. Check the treg account.`;
  if (stop.reason === 'cap')
    return `On ${on} the monthly cap on calls through the treg caller stopped the agent${
      stop.partial ? cut : ', so nothing was sent to treg that week'
    }. Raise the cap in Founder settings if more should be read.`;
  switch (stop.refusal) {
    case 'unauthorized':
      return `On ${on} treg refused the key the agent reads with${cut}; its reads stopped until a working key is added.`;
    case 'insufficient_balance':
    case 'funds_required':
      return `On ${on} treg had no balance left for the agent’s reads${cut}; they stopped until you add funds to the treg account.`;
    case 'route_max_cost':
      return `On ${on} treg would have charged more for a read than the ceiling the agent sets${cut}; that read was not made.`;
    case 'member_spend_cap_reached':
      return `On ${on} the agent’s daily spend limit on treg was reached${cut}; its reads stopped until the limit resets or a treg admin raises it.`;
    default:
      return `On ${on} treg refused the agent’s reads${cut}.`;
  }
}

const figures = (f: { rating: number | null; reviewCount: number | null }) =>
  `${f.rating === null ? 'no rating' : `${f.rating} stars`}, ${f.reviewCount === null ? 'reviews not shown' : `${f.reviewCount} reviews`}`;

/**
 * Where the Business Profile ranks in the Google Maps list at each point of the grid around the premises,
 * one small grid for each search, north at the top. A change is named only for a search where a rank moved.
 */
function MapsRank({ read }: { read: GrowthMapsRank }) {
  const searches = [...new Set(read.thisWeek.points.map((p) => p.search))];
  const moves = mapsRankMoves(read);
  const size = Array.from({ length: MAPS_GRID_SIZE }, (_, i) => i);
  return (
    <section aria-label="Google Maps rank" className="hs-stack">
      <h3>Google Maps rank, week of {read.thisWeek.runOn}</h3>
      <p className="hs-mut">
        Where the profile comes in the Maps list at points 2 km apart around the premises. A dash means it is
        not in the list.
      </p>
      {moves.length > 0 ? (
        <ul aria-label="What moved since last week">
          {moves.map((move) => (
            <li key={move.search}>
              {move.search}: {move.up > 0 ? `up at ${move.up} ${move.up === 1 ? 'point' : 'points'}` : ''}
              {move.up > 0 && move.down > 0 ? ', ' : ''}
              {move.down > 0 ? `down at ${move.down} ${move.down === 1 ? 'point' : 'points'}` : ''}
            </li>
          ))}
        </ul>
      ) : null}
      {read.thisWeek.rivals.length > 0 ? (
        <div aria-label="Top of the Maps list">
          <h4>Who tops the list at the centre</h4>
          {read.thisWeek.rivals.map((rivals) => {
            const gap = mapsReviewGap(rivals);
            return (
              <div key={rivals.search}>
                <p>
                  <strong>{rivals.search}</strong>
                  {rivals.own
                    ? `: Handy is number ${rivals.own.rank}, ${figures(rivals.own)}`
                    : ': Handy is not in the list'}
                  {gap !== null && gap > 0 ? `; ${gap} reviews behind the leader` : ''}
                </p>
                <ol aria-label={`Top three for ${rivals.search}`}>
                  {rivals.top.slice(0, 3).map((rival) => (
                    <li key={rival.placeId}>
                      {rival.name}, {figures(rival)}
                    </li>
                  ))}
                </ol>
              </div>
            );
          })}
        </div>
      ) : null}
      {searches.map((search) => (
        <table key={search} aria-label={`Rank for ${search}`}>
          <caption>{search}</caption>
          <tbody>
            {size.map((row) => (
              <tr key={row}>
                {size.map((col) => {
                  const point = read.thisWeek.points.find(
                    (p) => p.search === search && p.row === row && p.col === col,
                  );
                  return (
                    <td key={col} className="fp-num" aria-label={point ? cellWords(point.rank) : 'not read'}>
                      {point ? (point.rank ?? '–') : ''}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      ))}
    </section>
  );
}

/** What changed in Google's listing of the website's pages, each page marked as the site's fault or Google's. */
function IndexingNews({ news }: { news: PageIndexingNews }) {
  return (
    <div role="status" aria-label="Google listing">
      <p>
        Google has {news.inGoogle} of the {news.listed} pages your website lists.
      </p>
      {news.pages.length > 0 ? (
        // Folded: a long list must not push the drafts waiting for a yes out of reach.
        <details>
          <summary>
            {news.pages.length} {news.pages.length === 1 ? 'page' : 'pages'} to look at
          </summary>
          <ul>
            {news.pages.map((page) => (
              <li key={page.path}>
                {page.path} {page.change === 'left_index' ? 'left Google' : 'is not in Google'}:{' '}
                {pageIndexReasonWords(page.reason)} (
                {pageIndexCause(page.reason) === 'site' ? "the site's fault" : "Google's side"}).
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

export function GrowthDrafts({ waiting }: { waiting: number }) {
  // Always read: the answer also carries the one-time word that Google refused the Search Console key.
  const drafts = useRoute('growthDrafts', undefined);
  const view: GrowthDraftsView | undefined = drafts.data;
  // The server tells it once and a refetch no longer carries it, so it is held here while the panel is open.
  const [refusedAt, setRefusedAt] = useState<string | null>(null);
  const [cappedAt, setCappedAt] = useState<string | null>(null);
  const [metaEmptyAt, setMetaEmptyAt] = useState<string | null>(null);
  const metaEmptyTold = view?.adScanMetaEmpty?.at;
  useEffect(() => {
    if (metaEmptyTold) setMetaEmptyAt(metaEmptyTold);
  }, [metaEmptyTold]);
  const cappedTold = view?.mapsRankCapped?.at;
  useEffect(() => {
    if (cappedTold) setCappedAt(cappedTold);
  }, [cappedTold]);
  // The server lists each kind of stop until the panel says it has shown it; it is held here while the panel is open.
  const [tregStops, setTregStops] = useState<TregStop[]>([]);
  const tregTold = view?.tregStops;
  const shown = usePost('growthTregStopsShown', {}, []);
  const sent = useRef(new Set<string>());
  useEffect(() => {
    if (!tregTold?.length) return;
    setTregStops((held) => [
      ...held.filter((h) => !tregTold.some((t) => t.reason === h.reason && t.refusal === h.refusal)),
      ...tregTold,
    ]);
  }, [tregTold]);
  // Only after a stop is drawn is it marked told, so a page that failed to draw it shows it again.
  useEffect(() => {
    const fresh = tregStops.flatMap((stop) => stop.ids).filter((id) => !sent.current.has(id));
    if (fresh.length === 0) return;
    for (const id of fresh) sent.current.add(id);
    shown.mutate({ ids: fresh }, { onError: () => fresh.forEach((id) => sent.current.delete(id)) });
  }, [tregStops, shown]);
  const told = view?.searchConsoleRefused?.at;
  useEffect(() => {
    if (told) setRefusedAt(told);
  }, [told]);
  const [indexing, setIndexing] = useState<PageIndexingNews | null>(null);
  const toldIndexing = view?.pageIndexing;
  useEffect(() => {
    if (toldIndexing) setIndexing(toldIndexing);
  }, [toldIndexing]);
  const titles = new Map((view?.jobs ?? []).map((job) => [job.jobId, job.title]));
  return (
    <section aria-label="Waiting for your yes" className="fp-sec">
      <h2>Waiting for your yes</h2>
      <p className="fp-num" aria-label="Drafts waiting">
        {waiting} of {MAX_WAITING_GROWTH_DRAFTS} places in use
      </p>
      <DraftingNote />
      {refusedAt ? (
        <p role="alert">
          Google refused the key the agent reads your website&apos;s search figures with, so the figures stop
          until a working key is added. The agent still drafts from paid jobs and the diary.
        </p>
      ) : null}
      {cappedAt ? (
        <p role="alert">
          The monthly spend cap on the Google Maps rank check stopped this week&apos;s run, so it sent
          nothing. Raise the cap to read Maps again this month.
        </p>
      ) : null}
      {metaEmptyAt ? (
        <p role="alert">
          Meta&apos;s ad library returned no UK ads for this month&apos;s rival-ad scan, so the scan and the
          campaign brief rest on Google&apos;s Ads Transparency Center alone.
        </p>
      ) : null}
      {tregStops.map((stop) => (
        <p role="alert" key={`${stop.reason}:${stop.refusal ?? ''}`}>
          {tregStopWords(stop)}
        </p>
      ))}
      {view?.mapsRank ? <MapsRank read={view.mapsRank} /> : null}
      {indexing ? <IndexingNews news={indexing} /> : null}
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

function LivePage({ page }: { page: PageRecordView }) {
  const unpublish = usePost('pageRecordUnpublish', { id: page.id }, changes);
  const [refused, setRefused] = useState(false);
  return (
    <li className="hs-card hs-stack">
      <h3>{page.title}</h3>
      <p className="hs-mut">
        {page.path} ·{' '}
        {page.state === 'held' ? 'A newer version, shown only by a running page test' : 'Live on the website'}
      </p>
      {refused && <p role="alert">That did not work. Try again.</p>}
      <Button
        variant="ghost"
        block={false}
        busy={unpublish.isPending}
        onClick={() => {
          setRefused(false);
          unpublish.mutate({}, { onError: () => setRefused(true) });
        }}
      >
        Unpublish
      </Button>
    </li>
  );
}

/** The pages that are live on the website and the revisions held beside them, each with Unpublish. */
export function LivePages() {
  const pages = useRoute('pageRecords');
  const live = pages.data?.live ?? [];
  if (pages.isError)
    return (
      <section aria-label="Live pages" className="fp-sec">
        <h2>Live pages</h2>
        <p role="alert">The live pages could not be loaded, so nothing can be taken down from here yet.</p>
        <Button variant="ghost" block={false} onClick={() => void pages.refetch()}>
          Try again
        </Button>
      </section>
    );
  if (live.length === 0) return null;
  return (
    <section aria-label="Live pages" className="fp-sec">
      <h2>Live pages</h2>
      <ul className="hs-stack" style={{ listStyle: 'none', padding: 0 }}>
        {live.map((page) => (
          <LivePage key={page.id} page={page} />
        ))}
      </ul>
    </section>
  );
}
