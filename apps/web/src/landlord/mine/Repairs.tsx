/** A landlord's repairs: one card each, and a repair's own view with the tenant's messages. */
import {
  LANDLORD_REPAIR_STEPS,
  type MyLandlordView,
  type MyRepair,
  type MyRepairDetail,
} from '@handy-os/contracts';
import { Card, Chip, OutlineIcon } from '@handy-os/ui';
import { useState } from 'react';
import { Link } from 'wouter';
import { useRoute } from '../../api/hooks';
import { phoneWords } from '../../screens/DeskHandymen';
import { visitDayWords } from '../../visits/words';
import { whatsappLink } from '../../quote/format';
import { Empty, Failed, Loading } from '../../ui/states';
import { Address } from './Address';
import { LimitLine } from './Limits';
import { money } from './money';
import { bookedWords, firstName, instantDate, chipOf, paidWords, STEP_WORDS, tenantDaysWords } from './words';

export const HOME_PATH = '/my-homes';
export const REPAIRS_PATH = `${HOME_PATH}/repairs`;
export const repairPath = (jobId: string) => `${REPAIRS_PATH}/${jobId}`;

function Home({ repair }: { repair: MyRepair }) {
  const { tenant } = repair;
  return (
    <div className="hs-mine-sub">
      <p>
        <Address address={repair.address} />
      </p>
      {tenant && (
        <p>
          {tenant.name}
          {tenant.movedOut && ', moved out'}
          {tenant.mobile && (
            <>
              {', '}
              <a className="hs-mine-tel" href={`tel:${tenant.mobile}`}>
                {phoneWords(tenant.mobile)}
              </a>
            </>
          )}
        </p>
      )}
    </div>
  );
}

function Bar({ step }: { step: MyRepair['step'] }) {
  const reached = LANDLORD_REPAIR_STEPS.indexOf(step);
  return (
    <ol aria-label="Progress" className="hs-mine-bar">
      {LANDLORD_REPAIR_STEPS.map((each, index) => (
        <li
          key={each}
          className={index <= reached ? 'hs-mine-reached' : undefined}
          aria-current={index === reached ? 'step' : undefined}
        >
          {STEP_WORDS[each]}
        </li>
      ))}
    </ol>
  );
}

function AskHandy({ repair, whatsapp }: { repair: MyRepair; whatsapp: string | null }) {
  if (!whatsapp) return null;
  return (
    <a
      className="hs-btn hs-btn-line hs-mine-action"
      href={whatsappLink(whatsapp, `About "${repair.title}" at ${repair.address}: `)}
      target="_blank"
      rel="noreferrer"
    >
      Ask Handy
    </a>
  );
}

function Content({ repair, whatsapp }: { repair: MyRepair; whatsapp: string | null }) {
  const { tenant, price } = repair;
  const approve = (words: string) =>
    repair.quotePath && (
      <a className="hs-btn hs-btn-hy hs-mine-action" href={repair.quotePath}>
        {words}
      </a>
    );
  if (price)
    return (
      <>
        <p className="hs-mine-big">{money(price.totalPence)}</p>
        {!!price.days.length && (
          <p>
            {tenant ? firstName(tenant.name) : 'Someone'} can be in {tenantDaysWords(price.days)}.
          </p>
        )}
        {tenant && <p className="hs-mine-sub">Arranging access and a photo report are included.</p>}
        {price.lapsed && <p>That price has run out. Open it to get today&apos;s price.</p>}
        {approve(price.lapsed ? "Get today's price" : `Review and approve ${money(price.totalPence)}`)}
        <AskHandy repair={repair} whatsapp={whatsapp} />
      </>
    );
  if (repair.signOff !== 'none')
    return (
      <>
        <p>
          {repair.signOff === 'checking'
            ? 'You confirmed it. Handy is checking it.'
            : 'You asked Handy to look at it.'}
        </p>
        <AskHandy repair={repair} whatsapp={whatsapp} />
      </>
    );
  if (repair.toConfirm)
    return (
      <>
        <p>
          {repair.booking?.handyman ?? 'Your handyman'} has finished the work. Check it and confirm it, or
          tell us what is wrong.
        </p>
        {approve('Confirm the work')}
        <AskHandy repair={repair} whatsapp={whatsapp} />
      </>
    );
  if (repair.state === 'with_handy')
    return (
      <>
        <p>
          {tenant ? `${firstName(tenant.name)} reported this` : 'This was reported'} on{' '}
          {instantDate(repair.reportedAt)}. A price is coming.
        </p>
        <AskHandy repair={repair} whatsapp={whatsapp} />
      </>
    );
  if (repair.state === 'booked') {
    const { head, line } = bookedWords(repair);
    const paid = paidWords(repair);
    return (
      <>
        <p className="hs-cday">{head}</p>
        <p>{line}</p>
        {paid && <p className="hs-mine-sub">Approved, and {paid}</p>}
        <AskHandy repair={repair} whatsapp={whatsapp} />
      </>
    );
  }
  return (
    <>
      <p>
        {repair.finishedAt
          ? `${repair.confirmed ? 'You confirmed it' : 'Finished'} on ${instantDate(repair.finishedAt)}.`
          : 'This repair is finished.'}
      </p>
      {repair.invoicePence !== null && (
        <p className="hs-mine-sub">
          The photos and {money(repair.invoicePence)} invoice are kept with {repair.address.split(',')[0]}.
        </p>
      )}
      {repair.owedPence > 0 && (
        <>
          <p className="hs-mine-big">{money(repair.owedPence)} to pay</p>
          {repair.payUrl ? (
            <a className="hs-btn hs-btn-hy hs-mine-action" href={repair.payUrl}>
              Pay {money(repair.owedPence)}
            </a>
          ) : (
            <p className="hs-mine-sub">Your bill is being prepared. The pay link comes here.</p>
          )}
        </>
      )}
      {repair.invoicePence !== null && repair.owedPence === 0 && <p>Paid</p>}
    </>
  );
}

function RepairCard({ repair, whatsapp }: { repair: MyRepair; whatsapp: string | null }) {
  const chip = chipOf(repair);
  return (
    <Card className="hs-stack">
      <p>
        <Chip tone={chip.tone}>{chip.words}</Chip>
      </p>
      <h1>{repair.title}</h1>
      <Home repair={repair} />
      <Bar step={repair.step} />
      <Content repair={repair} whatsapp={whatsapp} />
    </Card>
  );
}

/** One line of a repair: what it is, where, where it stands, and the price when it waits for a yes. */
export function RepairRow({ repair }: { repair: MyRepair }) {
  const chip = chipOf(repair);
  const line =
    repair.state === 'booked' && repair.signOff === 'none' && repair.booking?.day
      ? `Booked for ${visitDayWords(repair.booking.day)}`
      : repair.signOff === 'checking'
        ? 'You confirmed it, Handy is checking it'
        : repair.signOff === 'asked'
          ? 'You asked Handy to look at it'
          : repair.toConfirm
            ? 'Finished, waiting for you to confirm'
            : repair.state === 'done' && repair.invoicePence !== null && repair.owedPence > 0
              ? `${money(repair.owedPence)} to pay`
              : repair.state === 'done' && repair.finishedAt
                ? `Finished ${instantDate(repair.finishedAt)}`
                : repair.state === 'with_handy'
                  ? `Reported ${instantDate(repair.reportedAt)}`
                  : repair.tenant
                    ? `${firstName(repair.tenant.name)} reported this`
                    : 'Waiting for your yes';
  return (
    <Card className="hs-mine-pressable hs-mine-rowcard">
      <span className="hs-mine-rowtext">
        <Chip tone={chip.tone}>{chip.words}</Chip>
        <h2>
          <Link className="hs-mine-open" href={repairPath(repair.jobId)}>
            {repair.title}
          </Link>
        </h2>
        <span className="hs-mine-sub">
          <Address address={repair.address} /> · {line}
        </span>
      </span>
      {repair.price && !repair.price.lapsed && <b>{money(repair.price.totalPence)}</b>}
      <OutlineIcon>
        <path d="M9 5l7 7-7 7" />
      </OutlineIcon>
    </Card>
  );
}

export function Repairs({ view }: { view: MyLandlordView }) {
  const [filter, setFilter] = useState<'open' | 'done'>('open');
  if (!view.repairs.length)
    return <Empty title="No repairs yet">When a tenant reports something, you will see it here.</Empty>;
  const open = view.repairs.filter((repair) => repair.state !== 'done');
  const done = view.repairs.filter((repair) => repair.state === 'done');
  const shown = filter === 'open' ? open : done;
  return (
    <>
      <LimitLine />
      <div role="group" aria-label="Show" className="hs-mine-filters">
        {(
          [
            ['open', 'Open', open.length],
            ['done', 'Done', done.length],
          ] as const
        ).map(([key, words, count]) => (
          <button
            key={key}
            type="button"
            className="hs-mine-filter"
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
          >
            {words} {count}
          </button>
        ))}
      </div>
      {shown.length ? (
        <ul aria-label="Repairs" className="hs-stack">
          {shown.map((repair) => (
            <li key={repair.jobId}>
              <RepairRow repair={repair} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="hs-mine-sub">{filter === 'open' ? 'Nothing open.' : 'Nothing finished yet.'}</p>
      )}
    </>
  );
}

function Messages({ detail }: { detail: MyRepairDetail }) {
  const { tenant } = detail.repair;
  const [open, setOpen] = useState(false);
  if (!tenant) return null;
  const who = firstName(tenant.name);
  const title = `${who}'s messages with Handy`;
  const quiet = detail.messagesHeld
    ? `${who}'s messages show here once Handy has welcomed them and told them you can read them.`
    : !detail.messages.length
      ? 'No messages about this repair.'
      : null;
  if (quiet)
    return (
      <section aria-label={`${who}'s messages`} className="hs-stack">
        <h2>{title}</h2>
        <p className="hs-mine-sub">{quiet}</p>
      </section>
    );
  const count = detail.messages.length;
  const last = detail.messages[count - 1]!;
  return (
    <section aria-label={`${who}'s messages`} className="hs-stack">
      <button
        type="button"
        className="hs-mine-fold"
        aria-expanded={open}
        aria-controls="hs-mine-messages"
        onClick={() => setOpen((now) => !now)}
      >
        <span>
          <b>{title}</b>
          <span className="hs-mine-sub">
            {count} {count === 1 ? 'message' : 'messages'} · last on {instantDate(last.at)}
          </span>
        </span>
        <OutlineIcon>{open ? <path d="M6 15l6-6 6 6" /> : <path d="M6 9l6 6 6-6" />}</OutlineIcon>
      </button>
      {open && (
        <ol id="hs-mine-messages" className="hs-stack">
          {detail.messages.map((message, index) => (
            <li key={index} className={`hs-mine-message hs-mine-${message.from}`}>
              <p className="hs-mine-sub">
                {message.from === 'tenant' ? who : 'Handy'} · {instantDate(message.at)}
              </p>
              {message.kind === 'message' ? (
                <p>{message.body}</p>
              ) : (
                <p>
                  <i>{message.kind === 'call' ? 'A phone call' : 'A message Handy keeps to itself'}</i>
                </p>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function Repair({ jobId }: { jobId: string }) {
  const read = useRoute('myRepair', { jobId });
  if (read.isPending) return <Loading label="Opening the repair" />;
  if (read.isError) return <Failed what="this repair" onRetry={() => void read.refetch()} />;
  const detail = read.data;
  return (
    <div className="hs-mine-sections">
      <RepairCard repair={detail.repair} whatsapp={detail.whatsapp} />
      <Messages detail={detail} />
      {detail.photos.length > 0 && (
        <section aria-label="Photos" className="hs-stack">
          <h2>Photos</h2>
          <div className="hs-report-photos">
            {detail.photos.map((photo, index) =>
              photo.media === 'video' ? (
                <video key={index} src={photo.url} controls aria-label={`Video ${index + 1} of the repair`} />
              ) : (
                <img key={index} src={photo.url} alt={`Photo ${index + 1} of the repair`} />
              ),
            )}
          </div>
        </section>
      )}
      {detail.invoice && (
        <section aria-label="Invoice" className="hs-stack">
          <h2>Invoice</h2>
          <Card className="hs-stack">
            <p>
              Invoice {detail.invoice.number}, {money(detail.invoice.totalPence)}
            </p>
            {detail.invoice.url && (
              <a
                className="hs-btn hs-btn-line hs-mine-action"
                href={detail.invoice.url}
                target="_blank"
                rel="noreferrer"
              >
                Download the invoice
              </a>
            )}
          </Card>
        </section>
      )}
    </div>
  );
}
