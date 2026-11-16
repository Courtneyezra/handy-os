/**
 * What the customer's quote page shows of the business: its Google rating and reviews, copied from
 * its Google profile as they appear there, and a gallery of example work. Both are the business's to
 * curate (the founder or Ben), never a handyman's, and the quote page hides each while it is empty.
 * Nothing here is pre-filled or invented. The API refuses what this page offers wrongly.
 */
import {
  BUSINESS_REVIEWS_MAX,
  BusinessReviews,
  WORK_EXAMPLE_TYPES,
  WORK_GALLERY_MAX,
  type QuoteShowcaseView,
} from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { refusalOf, useApiClient, useRoute } from '../api/hooks';
import { uploadHeroImage, uploadWorkExample } from '../lib/files';
import { Muted, PageTitle, Section } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';

const REFUSAL_WORDS: Readonly<Record<string, string>> = {
  invalid: 'Handy could not accept that. Check each field and try again.',
  not_found: 'That example is no longer there. Read the page again.',
  not_uploaded: 'The file did not reach the store. Choose it again.',
  gallery_full: `The gallery holds ${WORK_GALLERY_MAX} examples. Remove one first.`,
};
const refused = (error: unknown, fallback: string) => REFUSAL_WORDS[refusalOf(error) ?? ''] ?? fallback;

const ACCEPT = Object.keys(WORK_EXAMPLE_TYPES).join(',');

interface ReviewDraft {
  author: string;
  stars: string;
  text: string;
  on: string;
}
interface ReviewsDraft {
  rating: string;
  count: string;
  url: string;
  checkedOn: string;
  reviews: ReviewDraft[];
}

const draftOf = (reviews: QuoteShowcaseView['reviews']): ReviewsDraft => ({
  rating: reviews ? String(reviews.rating) : '',
  count: reviews ? String(reviews.count) : '',
  url: reviews?.url ?? '',
  checkedOn: reviews?.checkedOn ?? '',
  reviews: (reviews?.reviews ?? []).map((review) => ({
    author: review.author,
    stars: String(review.stars),
    text: review.text,
    on: review.on,
  })),
});

/** The reviews the draft says, or the words for what is wrong with it. */
function reviewsOf(draft: ReviewsDraft) {
  const parsed = BusinessReviews.safeParse({
    source: 'google',
    rating: Number(draft.rating),
    count: Number(draft.count),
    url: draft.url.trim(),
    checkedOn: draft.checkedOn,
    reviews: draft.reviews.map((review) => ({
      author: review.author,
      stars: Number(review.stars),
      text: review.text,
      on: review.on,
    })),
  });
  return parsed.success
    ? { reviews: parsed.data }
    : {
        error:
          'Check the figures: a rating from 1 to 5 with one decimal, a review count, an https address, the date you checked, and for each review its author, stars, words and date.',
      };
}

function ReviewsForm({
  saved,
  onSaved,
  said,
  setSaid,
}: {
  saved: QuoteShowcaseView['reviews'];
  onSaved: (view: QuoteShowcaseView) => void;
  said: string | null;
  setSaid: (words: string | null) => void;
}) {
  const client = useApiClient();
  const [draft, setDraft] = useState(() => draftOf(saved));
  const [busy, setBusy] = useState(false);
  const field = (name: 'rating' | 'count' | 'url' | 'checkedOn') => (event: { target: { value: string } }) =>
    setDraft((held) => ({ ...held, [name]: event.target.value }));
  const review = (index: number, name: keyof ReviewDraft) => (event: { target: { value: string } }) =>
    setDraft((held) => ({
      ...held,
      reviews: held.reviews.map((one, at) => (at === index ? { ...one, [name]: event.target.value } : one)),
    }));

  const send = (reviews: ReturnType<typeof reviewsOf>['reviews'] | null, done: string) => {
    setBusy(true);
    setSaid(null);
    void client
      .post('deskQuoteReviews', {}, { reviews })
      .then((view) => {
        setDraft(draftOf(view.reviews));
        onSaved(view);
        setSaid(done);
      })
      .catch((error: unknown) => setSaid(refused(error, 'The reviews were not saved. Try again.')))
      .finally(() => setBusy(false));
  };

  const save = () => {
    const result = reviewsOf(draft);
    if (!result.reviews) return setSaid(result.error ?? null);
    send(result.reviews, 'The reviews are saved.');
  };

  return (
    <form
      className="hs-stack"
      aria-label="Google reviews"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <Muted>
        Copy these from your Google profile exactly as they appear. The quote page shows them as your
        business&apos;s reviews, never a handyman&apos;s.
      </Muted>
      <label className="hs-stack">
        Rating
        <input
          className="hs-field"
          inputMode="decimal"
          placeholder="4.8"
          value={draft.rating}
          onChange={field('rating')}
        />
      </label>
      <label className="hs-stack">
        Number of reviews
        <input className="hs-field" inputMode="numeric" value={draft.count} onChange={field('count')} />
      </label>
      <label className="hs-stack">
        Google profile address
        <input
          className="hs-field"
          type="url"
          placeholder="https://"
          value={draft.url}
          onChange={field('url')}
        />
      </label>
      <label className="hs-stack">
        Date checked
        <input className="hs-field" type="date" value={draft.checkedOn} onChange={field('checkedOn')} />
      </label>
      {draft.reviews.map((one, index) => (
        <fieldset key={index} className="hs-stack">
          <legend>Review {index + 1}</legend>
          <label className="hs-stack">
            Author {index + 1}
            <input
              className="hs-field"
              maxLength={60}
              value={one.author}
              onChange={review(index, 'author')}
            />
          </label>
          <label className="hs-stack">
            Stars {index + 1}
            <select className="hs-field" value={one.stars} onChange={review(index, 'stars')}>
              {[5, 4, 3, 2, 1].map((stars) => (
                <option key={stars} value={stars}>
                  {stars}
                </option>
              ))}
            </select>
          </label>
          <label className="hs-stack">
            Words {index + 1}
            <textarea
              className="hs-field"
              rows={3}
              maxLength={600}
              value={one.text}
              onChange={review(index, 'text')}
            />
          </label>
          <label className="hs-stack">
            Date {index + 1}
            <input className="hs-field" type="date" value={one.on} onChange={review(index, 'on')} />
          </label>
          <Button
            variant="ghost"
            type="button"
            onClick={() =>
              setDraft((held) => ({ ...held, reviews: held.reviews.filter((_, at) => at !== index) }))
            }
          >
            Remove review {index + 1}
          </Button>
        </fieldset>
      ))}
      {draft.reviews.length < BUSINESS_REVIEWS_MAX && (
        <Button
          variant="ghost"
          type="button"
          onClick={() =>
            setDraft((held) => ({
              ...held,
              reviews: [...held.reviews, { author: '', stars: '5', text: '', on: '' }],
            }))
          }
        >
          Add a review
        </Button>
      )}
      <Muted>Up to {BUSINESS_REVIEWS_MAX} reviews.</Muted>
      <div className="hs-row">
        <Button variant="dark" type="submit" disabled={busy}>
          Save reviews
        </Button>
        <Button
          variant="ghost"
          type="button"
          disabled={busy || !saved}
          onClick={() => send(null, 'The reviews are cleared. The quote page no longer shows them.')}
        >
          Clear reviews
        </Button>
      </div>
      {said && <p role="status">{said}</p>}
    </form>
  );
}

interface GalleryRow {
  documentId: string;
  media: 'photo' | 'video';
  caption: string;
  url: string | null;
}

function Thumb({ row }: { row: GalleryRow }) {
  if (!row.url) return <span className="hs-tiny hs-mut">No preview</span>;
  const style = { width: 72, height: 72, objectFit: 'cover', borderRadius: 8, flex: 'none' } as const;
  return row.media === 'video' ? (
    <video src={row.url} muted playsInline preload="metadata" style={style} aria-label="Video preview" />
  ) : (
    <img src={row.url} alt="" width={72} height={72} style={style} />
  );
}

function GalleryEditor({
  saved,
  onSaved,
  said,
  setSaid,
}: {
  saved: QuoteShowcaseView['gallery'];
  onSaved: (view: QuoteShowcaseView) => void;
  said: string | null;
  setSaid: (words: string | null) => void;
}) {
  const client = useApiClient();
  const [rows, setRows] = useState<GalleryRow[]>(() => saved.map((row) => ({ ...row })));
  const [busy, setBusy] = useState(false);
  const [caption, setCaption] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [picked, setPicked] = useState(0);

  const changed =
    rows.length !== saved.length ||
    rows.some((row, at) => row.documentId !== saved[at]?.documentId || row.caption !== saved[at]?.caption);
  const blank = rows.some((row) => !row.caption.trim());

  const move = (index: number, by: -1 | 1) =>
    setRows((held) => {
      const next = [...held];
      const [one] = next.splice(index, 1);
      next.splice(index + by, 0, one!);
      return next;
    });

  const save = () => {
    setBusy(true);
    setSaid(null);
    void client
      .post(
        'deskWorkGallery',
        {},
        { items: rows.map((row) => ({ documentId: row.documentId, caption: row.caption.trim() })) },
      )
      .then((view) => {
        onSaved(view);
        setSaid('The gallery is saved.');
      })
      .catch((error: unknown) => setSaid(refused(error, 'The gallery was not saved. Try again.')))
      .finally(() => setBusy(false));
  };

  const upload = () => {
    if (!file) return setSaid('Choose a photo or a short video.');
    const type = WORK_EXAMPLE_TYPES[file.type.toLowerCase()];
    if (!type) return setSaid('Choose a JPEG, PNG or WebP photo, or an MP4 or WebM video.');
    if (file.size > type.maxBytes)
      return setSaid(`That file is over ${type.maxBytes / (1024 * 1024)} MB. Choose a smaller one.`);
    if (!caption.trim()) return setSaid('Say what kind of work it shows.');
    setBusy(true);
    setSaid(null);
    void uploadWorkExample(client, file, caption.trim())
      .then((view) => {
        setFile(null);
        setCaption('');
        setPicked((count) => count + 1);
        onSaved(view);
        setSaid('The example is added.');
      })
      .catch((error: unknown) => setSaid(refused(error, 'The example was not added. Try again.')))
      .finally(() => setBusy(false));
  };

  return (
    <div className="hs-stack">
      <Muted>
        These show on every quote as examples of the kind of work we do, labelled as examples. Never a
        customer&apos;s photo.
      </Muted>
      <form
        className="hs-stack"
        aria-label="Add an example"
        onSubmit={(event) => {
          event.preventDefault();
          upload();
        }}
      >
        <label className="hs-stack">
          Photo or video
          <input
            key={picked}
            type="file"
            accept={ACCEPT}
            disabled={busy}
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />
        </label>
        <label className="hs-stack">
          Caption
          <input
            className="hs-field"
            maxLength={80}
            value={caption}
            onChange={(event) => setCaption(event.target.value)}
          />
        </label>
        <Muted>What kind of work it shows, never whose or where. {caption.length} of 80.</Muted>
        <Button variant="dark" type="submit" disabled={busy || rows.length >= WORK_GALLERY_MAX}>
          Upload example
        </Button>
      </form>
      {rows.length === 0 ? (
        <Empty title="No examples yet">The quote page hides the gallery until there is one.</Empty>
      ) : (
        <ul className="hs-stack" aria-label="Examples">
          {rows.map((row, index) => (
            <li key={row.documentId} className="hs-card hs-stack" aria-label={`Example ${index + 1}`}>
              <div className="hs-row">
                <Thumb row={row} />
                <label className="hs-stack" style={{ flex: 1 }}>
                  Caption {index + 1}
                  <input
                    className="hs-field"
                    maxLength={80}
                    value={row.caption}
                    onChange={(event) =>
                      setRows((held) =>
                        held.map((one, at) => (at === index ? { ...one, caption: event.target.value } : one)),
                      )
                    }
                  />
                </label>
              </div>
              <div className="hs-row">
                <Button variant="ghost" type="button" disabled={index === 0} onClick={() => move(index, -1)}>
                  Move {index + 1} up
                </Button>
                <Button
                  variant="ghost"
                  type="button"
                  disabled={index === rows.length - 1}
                  onClick={() => move(index, 1)}
                >
                  Move {index + 1} down
                </Button>
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() => setRows((held) => held.filter((_, at) => at !== index))}
                >
                  Remove {index + 1}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <Muted>
        {rows.length} of {WORK_GALLERY_MAX} examples.
      </Muted>
      {rows.length > 0 || changed ? (
        <Button variant="dark" type="button" disabled={busy || !changed || blank} onClick={save}>
          Save gallery
        </Button>
      ) : null}
      {said && <p role="status">{said}</p>}
    </div>
  );
}

const HERO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

function HeroEditor({
  hero,
  onSaved,
  said,
  setSaid,
}: {
  hero: QuoteShowcaseView['hero'];
  onSaved: (view: QuoteShowcaseView) => void;
  said: string | null;
  setSaid: (words: string | null) => void;
}) {
  const client = useApiClient();
  const [busy, setBusy] = useState(false);

  const choose = (file: File | undefined) => {
    if (!file) return;
    if (!HERO_TYPES.includes(file.type.toLowerCase())) return setSaid('Choose a JPEG, PNG or WebP photo.');
    if (file.size > 8 * 1024 * 1024) return setSaid('That photo is over 8 MB. Choose a smaller one.');
    setBusy(true);
    setSaid(null);
    void uploadHeroImage(client, file)
      .then((view) => {
        onSaved(view);
        setSaid('The hero image is saved.');
      })
      .catch((error: unknown) => setSaid(refused(error, 'The hero image was not saved. Try again.')))
      .finally(() => setBusy(false));
  };

  const remove = () => {
    setBusy(true);
    setSaid(null);
    void client
      .post('deskHeroImage', {}, { documentId: null })
      .then((view) => {
        onSaved(view);
        setSaid('The hero image is removed.');
      })
      .catch((error: unknown) => setSaid(refused(error, 'The hero image was not removed. Try again.')))
      .finally(() => setBusy(false));
  };

  return (
    <div className="hs-stack">
      <Muted>
        Shown behind the greeting on every quote, darkened. Decoration only, never a photo of a
        customer&apos;s job or of a handyman&apos;s work.
      </Muted>
      {hero ? (
        hero.url ? (
          <img
            src={hero.url}
            alt="Hero image preview"
            style={{ width: '100%', maxHeight: 160, objectFit: 'cover', borderRadius: 8 }}
          />
        ) : (
          <Muted>The hero image is set, but its preview is not available.</Muted>
        )
      ) : (
        <Muted>No hero image: the page shows the plain dark hero.</Muted>
      )}
      <label className="hs-stack">
        {hero ? 'Replace hero photo' : 'Choose hero photo'}
        <input
          type="file"
          accept={HERO_TYPES.join(',')}
          disabled={busy}
          onChange={(event) => {
            choose(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </label>
      {hero && (
        <Button variant="ghost" type="button" disabled={busy} onClick={remove}>
          Remove hero image
        </Button>
      )}
      {said && <p role="status">{said}</p>}
    </div>
  );
}

export function DeskQuotePage() {
  const showcase = useRoute('deskQuoteShowcase');
  const queries = useQueryClient();
  // The words live here: a save changes the data, which remounts the form that said them.
  const [heroSaid, setHeroSaid] = useState<string | null>(null);
  const [reviewsSaid, setReviewsSaid] = useState<string | null>(null);
  const [gallerySaid, setGallerySaid] = useState<string | null>(null);
  const keep = (view: QuoteShowcaseView) => queries.setQueryData(['deskQuoteShowcase', null], view);

  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle
        title="Quote page"
        about="What the customer's quote page shows of the business, beyond the quote."
      />
      {showcase.isPending ? (
        <Loading label="Loading the quote page" />
      ) : showcase.isError ? (
        <Failed what="the quote page" onRetry={() => void showcase.refetch()} />
      ) : (
        <>
          <Section title="Hero image">
            <HeroEditor hero={showcase.data.hero} onSaved={keep} said={heroSaid} setSaid={setHeroSaid} />
          </Section>
          <Section title="Google reviews">
            <ReviewsForm
              key={JSON.stringify(showcase.data.reviews)}
              saved={showcase.data.reviews}
              onSaved={keep}
              said={reviewsSaid}
              setSaid={setReviewsSaid}
            />
          </Section>
          <Section title="Work gallery" count={showcase.data.gallery.length}>
            <GalleryEditor
              key={JSON.stringify(showcase.data.gallery.map((row) => [row.documentId, row.caption]))}
              saved={showcase.data.gallery}
              onSaved={keep}
              said={gallerySaid}
              setSaid={setGallerySaid}
            />
          </Section>
        </>
      )}
    </div>
  );
}
