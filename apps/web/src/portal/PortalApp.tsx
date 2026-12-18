/**
 * A homeowner's page in Handy Home, on its own private link: Home (the next visit and
 * who is coming), Jobs (every job, each opening its own link, with its invoice and finished-work
 * photos), Your home (the home record) and Account (leave, privacy). Tabs stay on screen as they do
 * on the landlord's page, and it wears the same customer look.
 */
import type { MyPortalView, PortalHome, PortalJob } from '@handy-os/contracts';
import { BOOK_AGAIN_NOTE_MAX, HANDY_HOME_PATH, QUOTE_ACCESS_NOTE_MAX } from '@handy-os/contracts';
import { Button, Card, Chip, CustomerPage, OutlineIcon } from '@handy-os/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { trackPortal } from '../analytics/analytics';
import { LIVE_REFRESH_MS, refusalOf, routeKey, usePost, useRoute } from '../api/hooks';
import { firstName } from '../landlord/mine/words';
import { PrivacyLink } from '../privacy/PrivacyLink';
import { dayLabel, pounds, whatsappLink } from '../quote/format';
import { Failed, Loading } from '../ui/states';

const HOME_PATH = HANDY_HOME_PATH;
const TABS = [
  { href: HOME_PATH, label: 'Home', icon: <path d="M4 11l8-7 8 7M6 10v10h12V10M10 20v-5h4v5" /> },
  {
    href: `${HOME_PATH}/jobs`,
    label: 'Jobs',
    icon: <path d="M14.7 6.3a4 4 0 0 0-5 5L4 17l3 3 5.7-5.7a4 4 0 0 0 5-5l-2.4 2.4-2.3-.7-.7-2.3z" />,
  },
  {
    href: `${HOME_PATH}/home`,
    label: 'Your home',
    icon: <path d="M3 21h18M5 21V7l7-4 7 4v14M9 11h2M13 11h2M9 15h2M13 15h2" />,
  },
  {
    href: `${HOME_PATH}/account`,
    label: 'Account',
    icon: <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.6-6 8-6s8 2 8 6" />,
  },
] as const;

const PRIVATE_WORDS =
  'This is your private page. Do not forward your link: anyone who has it can see your jobs and your home.';

/** Message Handy opens the customer's own chat, with the job named. */
const messageLink = (whatsapp: string, job: Pick<PortalJob, 'title' | 'address'>) =>
  whatsappLink(whatsapp, `About my job: ${job.title}${job.address ? ` at ${job.address}` : ''}. `);

const STATE_WORDS: Readonly<Record<PortalJob['state'], { tone: 'a' | 'g' | 's'; words: string }>> = {
  with_handy: { tone: 'a', words: 'Price waiting' },
  cancelled: { tone: 's', words: 'Cancelled' },
  booked: { tone: 'g', words: 'Booked' },
  done: { tone: 'g', words: 'Done' },
};

/** A signed photo address stops working after ten minutes (`signDocumentRead`), so it is read again before then. */
const PHOTO_RENEW_MS = 8 * 60_000;

/**
 * One job's photos, read only while its card is on screen: the history is never signed in one batch,
 * and a card scrolled to later or left open still shows photos that load.
 */
function JobPhotos({ jobId }: { jobId: string }) {
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  const [spot, setSpot] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!spot || typeof IntersectionObserver === 'undefined') return;
    const watch = new IntersectionObserver((entries) => setNear(entries.some((e) => e.isIntersecting)), {
      rootMargin: '200px',
    });
    watch.observe(spot);
    return () => watch.disconnect();
  }, [spot]);
  const read = useRoute('myPortalPhotos', { jobId }, { enabled: near, refetchInterval: PHOTO_RENEW_MS });
  return (
    <div ref={setSpot}>
      {read.data && read.data.photos.length > 0 && (
        <div className="hs-mine-photos" aria-label="Photos of the finished work">
          {read.data.photos.map((photo) => (
            <img key={photo.url} src={photo.url} alt="Finished work" loading="lazy" />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Book again, in one tap, on a finished job. The tap needs no typing: the new job is at the same home,
 * with the words about getting in already on file, and its day is offered to the handyman who did this
 * one first, where he fits. The note is only for what is different this time.
 */
function BookAgain({
  job,
  again,
  home,
  whatsapp,
}: {
  job: PortalJob;
  again: NonNullable<PortalJob['bookAgain']>;
  home: PortalHome | undefined;
  whatsapp: string | null;
}) {
  // The home's own words, as last saved on this page, over those the job was read with.
  const accessNotes = home ? home.accessNotes : again.accessNotes;
  const parkingNotes = home ? home.parkingNotes : again.parkingNotes;
  const note = useId();
  const [words, setWords] = useState('');
  const book = usePost('myPortalBookAgain', { jobId: job.jobId }, ['myPortal']);
  const started = again.started || book.isSuccess;
  return (
    <section className="hs-stack hs-mine-again" aria-label={`Book ${job.title} again`}>
      <h3>Book this again</h3>
      <p className="hs-mine-sub">
        {job.address ? `${job.address}. ` : ''}
        {accessNotes ? `Getting in: ${accessNotes}. ` : ''}
        {parkingNotes ? `Parking: ${parkingNotes}. ` : ''}
        {again.handyman ? `${again.handyman} is asked first.` : 'The handyman who did it is asked first.'}
      </p>
      {started ? (
        <p role="status">
          We have it. Your price comes here and by message shortly.
          {whatsapp && (
            <>
              {' '}
              <a href={whatsappLink(whatsapp, `About booking again: ${job.title}. `)}>Anything different?</a>
            </>
          )}
        </p>
      ) : (
        <>
          <label htmlFor={note}>Anything different this time? (optional)</label>
          <textarea
            id={note}
            rows={2}
            maxLength={BOOK_AGAIN_NOTE_MAX}
            value={words}
            onChange={(event) => setWords(event.target.value)}
          />
          <Button
            variant="hy"
            busy={book.isPending}
            onClick={() =>
              book.mutate(words.trim() ? { note: words.trim() } : {}, {
                onSuccess: (made) => {
                  if (made.created) trackPortal('portal_book_again');
                },
              })
            }
          >
            Book again
          </Button>
          {book.isError && <p role="alert">That did not go through. Please try again.</p>}
        </>
      )}
    </section>
  );
}

function JobCard({ job, homes, whatsapp }: { job: PortalJob; homes: PortalHome[]; whatsapp: string | null }) {
  return (
    <Card className="hs-stack">
      <p>
        <Chip tone={STATE_WORDS[job.state].tone}>{STATE_WORDS[job.state].words}</Chip>
      </p>
      <h2>{job.title}</h2>
      {job.address && <p className="hs-mine-sub">{job.address}</p>}
      {job.day && (
        <p>
          {dayLabel(job.day)}
          {job.handyman ? `, with ${job.handyman}` : ''}
        </p>
      )}
      {job.paidPence > 0 && <p className="hs-mine-sub">Paid {pounds(job.paidPence)}</p>}
      {job.invoice && (
        <p>
          Invoice {job.invoice.number}, {pounds(job.invoice.totalPence)}
          {job.invoice.url && (
            <>
              {' '}
              <a href={job.invoice.url}>Open the invoice</a>
            </>
          )}
        </p>
      )}
      {job.photoCount > 0 && <JobPhotos jobId={job.jobId} />}
      {job.bookAgain && (
        <BookAgain
          job={job}
          again={job.bookAgain}
          home={homes.find((home) => home.propertyId === job.bookAgain!.propertyId)}
          whatsapp={whatsapp}
        />
      )}
      <div className="hs-mine-ask">
        {job.quotePath && (
          <a className="hs-btn hs-btn-line hs-mine-action" href={job.quotePath}>
            Open this job
          </a>
        )}
        {whatsapp && (
          <a className="hs-btn hs-btn-line hs-mine-action" href={messageLink(whatsapp, job)}>
            Message Handy
          </a>
        )}
      </div>
    </Card>
  );
}

function HomeTab({ view }: { view: MyPortalView }) {
  const next = view.next && view.jobs.find((job) => job.jobId === view.next!.jobId);
  return (
    <div className="hs-stack">
      {next ? (
        <Card className="hs-stack">
          <h2>Your next visit</h2>
          <p>
            <b>{next.title}</b>
          </p>
          <p>
            {next.day ? dayLabel(next.day) : 'Your day is being arranged'}
            {next.handyman
              ? `. ${next.handyman} is coming.`
              : '. Your handyman will be named once the day is booked.'}
          </p>
          {next.address && <p className="hs-mine-sub">{next.address}</p>}
          {view.whatsapp && (
            <a className="hs-btn hs-btn-line" href={messageLink(view.whatsapp, next)}>
              Message Handy
            </a>
          )}
        </Card>
      ) : (
        <Card className="hs-stack">
          <h2>No visit booked</h2>
          <p>When you book a job, its day and who is coming appear here.</p>
        </Card>
      )}
      <Perks view={view} />
      <Link className="hs-btn hs-btn-line" href={`${HOME_PATH}/jobs`}>
        All your jobs ({view.jobs.length})
      </Link>
    </div>
  );
}

/** What having Handy Home gives, in the words the account's holder reads on Home. */
function Perks({ view }: { view: MyPortalView }) {
  const finished = view.jobs.filter((job) => job.bookAgain).length;
  return (
    <Card className="hs-stack">
      <h2>What your account gives you</h2>
      <h3>Book again in one tap</h3>
      <p>
        {finished
          ? 'Open Jobs and tap Book again on a finished job. We use the same address and the words you left about getting in, and ask the handyman who did it first.'
          : 'Once a job is finished, you can book it again here in one tap, with the same address and getting-in words, asking the same handyman first.'}
      </p>
      <h3>Seasonal reminders</h3>
      <p>
        {view.perks.reminders === 'on'
          ? 'You get an occasional seasonal maintenance reminder on WhatsApp. Reply STOP any time and they end.'
          : view.perks.reminders === 'waiting'
            ? 'You have said yes to offers and news. We have not started sending seasonal maintenance reminders yet; when we do, they come on WhatsApp and you can reply STOP any time.'
            : 'Say yes to offers and news when you book and we will send an occasional seasonal maintenance reminder. You can stop them any time.'}
      </p>
    </Card>
  );
}

function JobsTab({ view }: { view: MyPortalView }) {
  if (!view.jobs.length)
    return (
      <Card className="hs-stack">
        <p>Your jobs will be listed here.</p>
      </Card>
    );
  return (
    <div className="hs-stack">
      {view.jobs.map((job) => (
        <JobCard key={job.jobId} job={job} homes={view.homes} whatsapp={view.whatsapp} />
      ))}
    </div>
  );
}

function HomeRecord({ home }: { home: PortalHome }) {
  const ids = useId();
  // The answer is the home as it now stands: it replaces that home in what is shown, with no second read.
  const queries = useQueryClient();
  const save = usePost('myPortalAccess', { propertyId: home.propertyId }, []);
  const [access, setAccess] = useState(home.fromBooking?.accessNotes ?? home.accessNotes ?? '');
  const [parking, setParking] = useState(home.fromBooking?.parkingNotes ?? home.parkingNotes ?? '');
  const refused = refusalOf(save.error) === 'not_available';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate(
      { accessNotes: access.trim(), parkingNotes: parking.trim() },
      {
        onSuccess: (saved) =>
          queries.setQueryData<MyPortalView>(routeKey('myPortal'), (old) =>
            old
              ? {
                  ...old,
                  homes: old.homes.map((each) => (each.propertyId === saved.propertyId ? saved : each)),
                }
              : old,
          ),
      },
    );
  };
  return (
    <Card className="hs-stack">
      <h2>{home.address}</h2>
      {home.editable ? (
        <form className="hs-stack" onSubmit={submit}>
          {home.fromBooking && (
            <p role="note">
              You left these words for a visit. They are used for that visit only. Save them here to use them
              for every visit to this home.
            </p>
          )}
          <label htmlFor={`${ids}-access`}>Getting in</label>
          <textarea
            id={`${ids}-access`}
            rows={2}
            maxLength={QUOTE_ACCESS_NOTE_MAX}
            value={access}
            onChange={(event) => setAccess(event.target.value)}
          />
          <label htmlFor={`${ids}-parking`}>Parking</label>
          <textarea
            id={`${ids}-parking`}
            rows={2}
            maxLength={QUOTE_ACCESS_NOTE_MAX}
            value={parking}
            onChange={(event) => setParking(event.target.value)}
          />
          <Button variant="hy" type="submit" busy={save.isPending}>
            Save
          </Button>
          {save.isSuccess && <p role="status">Saved for every visit to this home.</p>}
          {save.isError && (
            <p role="alert">
              {refused
                ? 'We could not save that here. Please message us instead.'
                : 'That was not saved. Please try again.'}
            </p>
          )}
        </form>
      ) : (
        <p>Handy keeps how to get in on file. Message us to change it.</p>
      )}
    </Card>
  );
}

function HomesTab({ view }: { view: MyPortalView }) {
  if (!view.homes.length)
    return (
      <Card className="hs-stack">
        <p>Your home will appear here once a job has its address.</p>
      </Card>
    );
  return (
    <div className="hs-stack">
      {view.homes.map((home) => (
        <HomeRecord key={home.propertyId} home={home} />
      ))}
    </div>
  );
}

function AccountTab({ view, onLeave }: { view: MyPortalView; onLeave: () => void }) {
  const leave = usePost('myPortalLeave', {}, []);
  const [sure, setSure] = useState(false);
  return (
    <div className="hs-stack">
      <Card className="hs-stack">
        <h2>{view.name}</h2>
        <p>
          You signed in with a private link to your number: there is no password. Ask for a new link any time
          from this page with the same number.
        </p>
        {view.whatsapp && (
          <a className="hs-btn hs-btn-line" href={whatsappLink(view.whatsapp, 'Hello Handy: ')}>
            Message Handy
          </a>
        )}
        <PrivacyLink />
      </Card>
      <Card className="hs-stack">
        <h2>Leave Handy Home</h2>
        <p>
          Your link stops opening. Your jobs, invoices and your home's record stay with Handy as they are, and
          each job still opens on its own link.
        </p>
        {sure ? (
          <>
            <Button
              variant="line"
              busy={leave.isPending}
              onClick={() => leave.mutate(undefined, { onSuccess: onLeave })}
            >
              Yes, close my account
            </Button>
            <Button variant="line" onClick={() => setSure(false)}>
              Keep it
            </Button>
          </>
        ) : (
          <Button variant="line" onClick={() => setSure(true)}>
            Leave Handy Home
          </Button>
        )}
        {leave.isError && <p role="alert">That did not go through. Please try again.</p>}
      </Card>
    </div>
  );
}

export function PortalApp({
  onEnded,
  onSignOut,
}: {
  /** The private link stopped opening while the page was up. */
  onEnded?: () => void;
  /** Closes the session on this device. */
  onSignOut: () => void;
}) {
  const [location] = useLocation();
  const read = useRoute('myPortal', undefined, { refetchInterval: LIVE_REFRESH_MS });
  // A refusal ends the page: what was last read is private and is not kept on screen after it.
  const code = refusalOf(read.error);
  const ended = code === 'unauthenticated' || code === 'forbidden';
  const view = ended ? undefined : read.data;
  useEffect(() => {
    if (ended) onEnded?.();
  }, [ended, onEnded]);
  // Counted once the page has really opened, not when it was only asked for.
  const opened = !!view;
  useEffect(() => {
    if (opened) trackPortal('portal_visit');
  }, [opened]);
  const tab = TABS.find((each) => each.href === location)?.href ?? HOME_PATH;
  const label = TABS.find((each) => each.href === tab)!.label;

  let page: ReactNode;
  if (read.isPending) page = <Loading label="Opening Handy Home" />;
  else if (ended) page = <Loading label="Closing this page" />;
  else if (!view) page = <Failed what="Handy Home" onRetry={() => void read.refetch()} />;
  else if (tab === `${HOME_PATH}/jobs`) page = <JobsTab view={view} />;
  else if (tab === `${HOME_PATH}/home`) page = <HomesTab view={view} />;
  else if (tab === `${HOME_PATH}/account`) page = <AccountTab view={view} onLeave={onSignOut} />;
  else page = <HomeTab view={view} />;

  return (
    <CustomerPage
      className="hs-mine-app"
      bar={
        <nav aria-label="Handy Home" className="hs-mine-tabs">
          {TABS.map((each) => (
            <Link
              key={each.href}
              href={each.href}
              className="hs-mine-tab"
              aria-current={tab === each.href ? 'page' : undefined}
            >
              <OutlineIcon>{each.icon}</OutlineIcon>
              <span>{each.label}</span>
            </Link>
          ))}
        </nav>
      }
      lead={
        <h1 className="hs-mine-title">
          {tab === HOME_PATH && view ? `Hello ${firstName(view.name)}` : label}
        </h1>
      }
    >
      {page}
      <p className="hs-tiny hs-mut">{PRIVATE_WORDS}</p>
    </CustomerPage>
  );
}
