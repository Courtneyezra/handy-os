/**
 * Who books: of the quote links opened in the last three months, how many were paid for, by what the
 * desk read of the customer, their area and channel, the way they booked and the page test their link
 * was shown. Each share carries its 95% range, so a small group reads as the guess it is. The tests are
 * switched on and off here through the settings editor, which previews a change before it goes live.
 */
import {
  BOOKINGS_WINDOW_DAYS,
  QUOTE_PAGE_TEST_WORDS,
  WEBSITE_PAGE_TEST_WORDS,
  type Channel,
  type PaidJobGroup,
  type QuotePageExperiment,
  type FounderBookings as FounderBookingsView,
  type QuoteWay,
} from '@handy-os/contracts';
import { Button, Kpi } from '@handy-os/ui';
import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { useRoute } from '../api/hooks';
import { percentLabel } from '../lib/format';
import { Muted, PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { FounderSettingEditor } from './FounderSettingEditor';
import { MeasuringAgentPanel } from './MeasuringAgentPanel';

const DIMENSION_LABEL: Record<FounderBookingsView['dimensions'][number]['dimension'], string> = {
  property: 'Whose property',
  urgency: 'Urgency',
  priceFocus: 'Price focus',
  worries: 'Worries',
  area: 'Postcode district',
  channel: 'Channel',
  offer: 'Offer',
};

const WORDS: Record<string, string> = {
  unknown: 'Not read',
  own_home: 'Their own home',
  landlord: 'A landlord',
  managing_agent: 'A managing agent',
  business_premises: 'Business premises',
  none: 'None',
  preferred_by: 'A date in mind',
  urgent: 'Urgent',
  danger: 'Danger',
  explicitly_comparing: 'Comparing quotes',
  explicitly_budget_limited: 'Limited budget',
  best_price_requested: 'Asked for the best price',
  scope_certainty: 'Price staying fixed',
  disruption: 'Disruption',
  timing: 'Timing',
  invoice_records: 'Invoice for records',
  proof_of_work: 'Proof of the work',
  vetting: 'Who is coming',
  materials: 'Materials',
  workmanship: 'Done properly',
  reliability: 'Turning up',
  whatsapp: 'WhatsApp',
  sms: 'Text message',
  email: 'Email',
  form: 'Web form',
  call: 'Phone call',
  express: 'Express page',
  live: 'Earlier page',
  preset: 'Day already chosen',
  required: 'Day to pick',
  dark: 'Dark bar',
  light: 'Light bar',
  shown: 'Gift card shown',
  hidden: 'Gift card hidden',
};
const word = (value: string) => WORDS[value] ?? value;

const WAY_LABEL: Record<QuoteWay, string> = {
  let_us_pick: 'Let us pick',
  pick_a_day: 'Pick a day',
  priority: 'Priority',
};

const range = (row: { low: number | null; high: number | null }) =>
  row.low === null || row.high === null ? '—' : `${percentLabel(row.low)} to ${percentLabel(row.high)}`;

function Share({
  caption,
  head,
  opened = 'Opened',
  rows,
}: {
  caption: string;
  head: string;
  opened?: string;
  rows: {
    name: string;
    opened: number;
    booked: number;
    rate: number | null;
    low: number | null;
    high: number | null;
  }[];
}) {
  if (rows.length === 0) return <Muted>Nothing to show yet.</Muted>;
  return (
    <div style={{ overflowX: 'auto' }}>
      <table className="fp-share" aria-label={caption}>
        <thead>
          <tr>
            <th scope="col">{head}</th>
            <th scope="col">{opened}</th>
            <th scope="col">Booked</th>
            <th scope="col">Share</th>
            <th scope="col">Range</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.name}>
              <th scope="row">{row.name}</th>
              <td>{row.opened}</td>
              <td>{row.booked}</td>
              <td>{percentLabel(row.rate)}</td>
              <td>{range(row)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="fp-sec">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

const dateLabel = (iso: string) => iso.slice(0, 10);

/** Jobs paid in full by one tag, each count opening the jobs behind it. */
function PaidBy({ caption, head, groups }: { caption: string; head: string; groups: PaidJobGroup[] }) {
  const [open, setOpen] = useState<string | null>(null);
  if (groups.length === 0) return <Muted>No job has been paid in full in this window.</Muted>;
  return (
    <div style={{ overflowX: 'auto' }}>
      <table className="fp-share" aria-label={caption}>
        <thead>
          <tr>
            <th scope="col">{head}</th>
            <th scope="col">Paid jobs</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((row) => (
            <tr key={row.group}>
              <th scope="row">{row.group === 'unknown' ? 'Not recorded' : row.group}</th>
              <td>
                <button
                  type="button"
                  className="fp-count"
                  aria-expanded={open === row.group}
                  aria-label={`${row.paid} paid jobs: ${row.group === 'unknown' ? 'not recorded' : row.group}`}
                  onClick={() => setOpen(open === row.group ? null : row.group)}
                >
                  {row.paid}
                </button>
                {open === row.group && (
                  <ul aria-label={`Jobs paid: ${row.group}`}>
                    {row.jobs.map((job) => (
                      <li key={job.jobId}>
                        <Link href={`/jobs/${job.jobId}`}>
                          {job.customer}, paid {dateLabel(job.paidAt)}
                        </Link>
                      </li>
                    ))}
                    {row.paid > row.jobs.length && <li>and {row.paid - row.jobs.length} more</li>}
                  </ul>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Tests({ tests }: { tests: FounderBookingsView['tests'] }) {
  const [editing, setEditing] = useState(false);
  const running = Object.fromEntries(tests.map((t) => [t.test, t.running])) as Record<
    QuotePageExperiment,
    boolean
  >;
  return (
    <Section title="Page tests">
      <Muted>
        A running test splits links by a stable hash of the link, evenly until the measuring agent below moves
        the split, and a link keeps its variant. No price changes under a test.
      </Muted>
      <div className="fp-tables">
        {tests.map((test) => (
          <div key={test.test} className="hs-stack">
            <p>
              <strong>{QUOTE_PAGE_TEST_WORDS[test.test]}</strong>: {test.running ? 'running' : 'off'}
            </p>
            {test.variants.length ? (
              <Share
                caption={`Booked share by ${QUOTE_PAGE_TEST_WORDS[test.test]}`}
                head="Variant"
                rows={test.variants.map((v) => ({ ...v, name: word(v.variant) }))}
              />
            ) : (
              <Muted>No link has been opened under this test yet.</Muted>
            )}
          </div>
        ))}
      </div>
      {editing ? (
        <FounderSettingEditor
          id="quote_page_tests"
          label="Quote page tests"
          edit={running}
          onDone={() => setEditing(false)}
        />
      ) : (
        <div>
          <Button variant="slate" size="sm" block={false} onClick={() => setEditing(true)}>
            Change which tests run
          </Button>
        </div>
      )}
    </Section>
  );
}

const VERSION_WORDS: Record<string, string> = {
  standard: 'Standard page',
  'price-first': 'Price-first page',
};

/** The website's page tests: start, stop or lock one here, and read the paid jobs by the version each customer first saw. */
function WebsiteTests({ tests }: { tests: FounderBookingsView['websiteTests'] }) {
  const [editing, setEditing] = useState(false);
  const current = Object.fromEntries(
    tests.map((t) => [t.test, { state: t.state, share: t.share, lockedTo: t.lockedTo }]),
  );
  return (
    <Section title="Website page tests">
      <Muted>
        A running test shows each new visitor one of two built versions of a website page and keeps them on it
        in their browser. Search engines and bots always see the standard page. The version travels with the
        enquiry to the job, and a job counts here when it is paid in full. No price changes under a test.
      </Muted>
      <div className="fp-tables">
        {tests.map((test) => (
          <div key={test.test} className="hs-stack">
            <p>
              <strong>{WEBSITE_PAGE_TEST_WORDS[test.test]}</strong>:{' '}
              {test.state === 'running'
                ? `running, ${test.share}% of new visitors see the price-first page`
                : test.state === 'locked'
                  ? `locked, everyone sees the ${test.lockedTo === 'standard' ? 'standard' : 'price-first'} page`
                  : 'off'}
            </p>
            <PaidBy
              caption={`Paid jobs by version: ${WEBSITE_PAGE_TEST_WORDS[test.test]}`}
              head="Version"
              groups={test.versions.map((v) => ({
                ...v,
                group: VERSION_WORDS[v.group.replace(`${test.test}-`, '')] ?? v.group,
              }))}
            />
          </div>
        ))}
      </div>
      {editing ? (
        <FounderSettingEditor
          id="website_page_tests"
          label="Website page tests"
          edit={current}
          onDone={() => setEditing(false)}
        />
      ) : (
        <div>
          <Button variant="slate" size="sm" block={false} onClick={() => setEditing(true)}>
            Start, stop or lock a website test
          </Button>
        </div>
      )}
    </Section>
  );
}

const signedPoints = (n: number) => `${n > 0 ? '+' : ''}${n.toFixed(1)}`;

type TailoringView = FounderBookingsView['tailoring'];

function TailoringTable({
  caption,
  tailored,
  standard,
}: {
  caption: string;
  tailored: TailoringView['tailored'];
  standard: TailoringView['standard'];
}) {
  const rows = [
    { name: 'Tailored', ...tailored },
    { name: 'Standard', ...standard },
  ];
  return (
    <div style={{ overflowX: 'auto' }}>
      <table className="fp-share" aria-label={caption}>
        <thead>
          <tr>
            <th scope="col">Version</th>
            <th scope="col">Quoted</th>
            <th scope="col">Booked</th>
            <th scope="col">Share</th>
            <th scope="col">Range</th>
            <th scope="col">Opened quote</th>
            <th scope="col">Tapped Book</th>
            <th scope="col">Wrote back in a day</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.name}>
              <th scope="row">{row.name}</th>
              <td>{row.opened}</td>
              <td>{row.booked}</td>
              <td>{percentLabel(row.rate)}</td>
              <td>{range(row)}</td>
              <td>{row.quoteOpened}</td>
              <td>{row.bookTapped}</td>
              <td>{row.wroteBack}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Tailoring({ data }: { data: TailoringView }) {
  const [editing, setEditing] = useState(false);
  const since = data.since?.slice(0, 10) ?? null;
  return (
    <Section title="Tailored against standard">
      {data.enabled ? (
        <Muted>
          {data.standardPercent}% of new customers see the standard version: the standard page order and
          opening, no lines for what they said, replies not matched to how they write, and your fixed reminder
          words. Counted from {since} over every quoted customer, placed once and kept. No price changes.
        </Muted>
      ) : (
        <Muted>
          {data.since
            ? 'Off: no new customer is placed, and those already placed keep their version. Switching it on again places each new customer once and counts them from then on.'
            : 'Off: every customer is tailored and nothing is compared. Switching it on places each new customer once, in the standard or the tailored version, and counts them from then on.'}
        </Muted>
      )}
      {data.tailored.opened + data.standard.opened === 0 ? (
        <Muted>
          {since ? `No customer placed since ${since} has been quoted yet.` : 'Nobody placed yet.'}
        </Muted>
      ) : (
        <>
          <TailoringTable
            caption="Booked share, tailored against standard"
            tailored={data.tailored}
            standard={data.standard}
          />
          <p>
            <strong>Difference:</strong>{' '}
            {data.difference
              ? `standard minus tailored ${signedPoints(data.difference.points)} points, likely range ${signedPoints(data.difference.low)} to ${signedPoints(data.difference.high)}`
              : 'not yet: each version needs a quoted customer'}
            . A range that spans zero is no answer yet.
            {data.periods.length > 1
              ? ' With more than one period this combines each period’s own difference.'
              : ''}
          </p>
          {data.periods.length > 1 && data.byCueFrom ? (
            <Muted>
              The split by cue counts customers placed from {data.byCueFrom.slice(0, 10)}, the latest period.
            </Muted>
          ) : null}
          <div className="fp-tables">
            {data.byCue.map((row) => (
              <div key={String(row.saidCue)} className="hs-stack">
                <p>
                  <strong>{row.saidCue ? 'Said a cue' : 'Said no cue'}</strong>
                </p>
                <Share
                  caption={`Booked share by version, ${row.saidCue ? 'said a cue' : 'said no cue'}`}
                  head="Version"
                  opened="Quoted"
                  rows={[
                    { name: 'Tailored', ...row.tailored },
                    { name: 'Standard', ...row.standard },
                  ]}
                />
              </div>
            ))}
          </div>
          {data.periods.length > 1 ? (
            <div className="hs-stack">
              <p>
                <strong>By period</strong>: the share has moved, so each period is counted on its own.
              </p>
              {data.periods.map((period) => (
                <div key={period.from} className="hs-stack">
                  <p>
                    <strong>{`From ${period.from.slice(0, 10)}, ${period.standardPercent}% standard`}</strong>
                  </p>
                  <TailoringTable
                    caption={`From ${period.from.slice(0, 10)}, ${period.standardPercent}% standard`}
                    tailored={period.tailored}
                    standard={period.standard}
                  />
                  <p>
                    {period.difference
                      ? `This period: standard minus tailored ${signedPoints(period.difference.points)} points, likely range ${signedPoints(period.difference.low)} to ${signedPoints(period.difference.high)}`
                      : 'This period: not yet, each version needs a quoted customer'}
                  </p>
                </div>
              ))}
            </div>
          ) : null}
        </>
      )}
      {data.excluded ? (
        <Muted>
          {data.excluded} tenant {data.excluded === 1 ? 'repair' : 'repairs'} a landlord pays for left out:
          they always get the tailored version.
        </Muted>
      ) : null}
      {editing ? (
        <FounderSettingEditor
          id="tailoring"
          label="Customers who see the standard version"
          edit={{ enabled: data.enabled, standardPercent: data.standardPercent }}
          onDone={() => setEditing(false)}
        />
      ) : (
        <div>
          <Button variant="slate" size="sm" block={false} onClick={() => setEditing(true)}>
            Change the share on the standard version
          </Button>
        </div>
      )}
    </Section>
  );
}

export function FounderBookings() {
  const view = useRoute('founderBookings');
  if (view.isPending) return <Loading label="Loading who books" />;
  if (view.isError) return <Failed what="who books" onRetry={() => void view.refetch()} />;
  const data = view.data;
  const channelNames = (value: string) => word(value as Channel);
  const empty = data.funnel.opened === 0;

  return (
    <div className="fp-page">
      <div className="fp-head">
        <div>
          <PageTitle title="Who books" />
          <p className="fp-when">
            Last {BOOKINGS_WINDOW_DAYS} days, to {data.to}
          </p>
        </div>
      </div>
      <div className="hs-kpis">
        <Kpi label="Quote links sent" value={String(data.funnel.sent)} />
        <Kpi label="Opened" value={String(data.funnel.opened)} />
        <Kpi label="Book tapped" value={String(data.funnel.bookTapped)} />
        <Kpi label="Booked" value={String(data.funnel.booked)} />
      </div>
      {empty ? (
        <Empty title="No quote link has been opened yet">
          Shares appear here once customers open their quotes.
        </Empty>
      ) : (
        <>
          <Muted>
            Share is booked over opened. The range is where the true share most likely lies: a small group is
            a guess.
          </Muted>
          <div className="fp-tables">
            {data.dimensions.map((dimension) => (
              <Section key={dimension.dimension} title={DIMENSION_LABEL[dimension.dimension]}>
                <Share
                  caption={`Booked share by ${DIMENSION_LABEL[dimension.dimension].toLowerCase()}`}
                  head={DIMENSION_LABEL[dimension.dimension]}
                  rows={dimension.groups.map((g) => ({
                    ...g,
                    name: dimension.dimension === 'channel' ? channelNames(g.group) : word(g.group),
                  }))}
                />
              </Section>
            ))}
            <Section title="Way to book">
              <Muted>Share is paid over checkouts opened with that way, not over links opened.</Muted>
              <Share
                caption="Booked share by way to book"
                head="Way to book"
                opened="Checkouts opened"
                rows={data.ways.map((w) => ({ ...w, name: WAY_LABEL[w.way] }))}
              />
            </Section>
          </div>
        </>
      )}
      <Section title="Paid jobs by page">
        <Muted>
          Jobs paid in full (the balance invoice, not a deposit), by the website page the customer first
          landed on. Select a number to see the jobs.
        </Muted>
        <PaidBy caption="Paid jobs by first page" head="Page" groups={data.paidBy.page} />
      </Section>
      <Section title="Paid jobs by campaign">
        <PaidBy caption="Paid jobs by campaign" head="Campaign" groups={data.paidBy.campaign} />
      </Section>
      <Tests tests={data.tests} />
      <WebsiteTests tests={data.websiteTests} />
      <Tailoring data={data.tailoring} />
      <MeasuringAgentPanel />
    </div>
  );
}
