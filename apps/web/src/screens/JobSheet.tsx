/**
 * The job sheet: one job with its scope, its tasks, the materials to bring and its photos, and, for
 * whoever may see them, the customer and the door. The desk also sees who was offered the job and
 * what has happened to it, and Ben takes the customer's thread or marks the case scoped from here.
 *
 * What is shown is what the API sent for this viewer. The screen hides nothing itself: a handyman
 * who has only been offered the job, whose job is not booked yet, or whose job is finished, is sent
 * no address, so there is none here to show.
 */
import { type JobSheet as Sheet, type OfferTrail, type RefundReason } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button, Card, Chip, Photos } from '@handy-os/ui';
import { useState } from 'react';
import { Link } from 'wouter';
import { refusalOf, usePost, useRoute } from '../api/hooks';
import { HomeFileRead, homeFileEmpty } from '../landlord/HomeFileRead';
import { useNow } from '../lib/clock';
import {
  minutesLabel,
  OFFER_RESPONSE_LABELS,
  poundsToPence,
  STAGE_LABELS,
  timeLabel,
  wordsOf,
} from '../lib/format';
import { MediaStrip } from '../ui/MediaStrip';
import { AgreedWork } from './AgreedWork';
import { SupplierCosting, SupplierParts } from './SupplierParts';
import { Muted, Section } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { CustomerPhone } from './CustomerPhone';
import { CallButton } from './CallButton';
import { JobDay } from './JobDay';
import { JobEventTimeline } from './JobEventTimeline';
import { JobFacts } from './JobFacts';
import { RefundReasonPicker } from './PayoutReversal';
import { DeskJobMoney, JobPay } from './JobMoney';
import { MarkScoped } from './MarkScoped';
import { MoveJob } from './MoveJob';
import { QuoteName } from './QuoteName';
import { CancelJob } from './CancelJob';
import { CustomerContextBadge } from './CustomerContextBadge';
import { ScopeChecks } from './ScopeChecks';
import { ThreadControl } from './ThreadControl';

const ON_THE_DAY = new Set(['scheduled', 'in_progress', 'verifying']);

const PHOTO_LABELS: Partial<Record<Sheet['photos'][number]['kind'], string>> = {
  customer_photo: 'From the customer',
  before: 'Before',
  after: 'After',
  receipt: 'Receipt',
  extra_work_photo: 'Extra work',
  signature: 'Signature',
};

const ACTOR_LABELS: Record<Sheet['timeline'][number]['actor'], string> = {
  person: 'a person',
  agent: 'the desk',
  system: 'the system',
};

export function OfferChain({ offers, now }: { offers: OfferTrail[]; now: Date }) {
  return (
    <ol className="hs-stack">
      {offers.map((offer) => (
        <li key={offer.offerId} className="hs-row hs-sp">
          <span>
            {offer.rank}. {offer.contractorName}
          </span>
          <span className="hs-tiny hs-mut">
            {offer.response
              ? `${OFFER_RESPONSE_LABELS[offer.response]}, ${timeLabel(offer.respondedAt ?? offer.expiresAt, now)}`
              : offer.awaitingDays
                ? `held ${timeLabel(offer.offeredAt, now)}, not sent: waiting for his working days`
                : `offered ${timeLabel(offer.offeredAt, now)}, not answered yet`}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Ben opens a complaint or asks for a refund. The handyman does not see this. */
export function ForBen({
  jobId,
  refunds = true,
}: {
  jobId: string;
  /** Left out where the card beside it already gives the refund. */
  refunds?: boolean;
}) {
  const complaint = usePost('raiseJobComplaint', { jobId }, ['deskExceptions']);
  const refund = usePost('raiseJobRefund', { jobId }, ['deskExceptions']);
  const [pounds, setPounds] = useState('');
  const [reason, setReason] = useState<RefundReason | ''>('');
  const [said, setSaid] = useState<string | null>(null);
  const amount = poundsToPence(pounds);
  const busy = complaint.isPending || refund.isPending;
  return (
    <Card className="hs-stack">
      <div>
        <Button
          variant="ghost"
          block={false}
          disabled={busy}
          onClick={() => {
            setSaid(null);
            void complaint
              .mutateAsync({})
              .then(() => setSaid('The complaint is on your queue.'))
              .catch(() => setSaid('That did not go through. Try again.'));
          }}
        >
          Open a complaint
        </Button>
      </div>
      {refunds && (
        <>
          <label className="hs-stack">
            Refund, in pounds
            <input
              value={pounds}
              inputMode="decimal"
              onChange={(event) => setPounds(event.target.value)}
              className="hs-field"
            />
          </label>
          <RefundReasonPicker value={reason} onChange={setReason} />
          <div>
            <Button
              variant="dark"
              block={false}
              disabled={busy || amount === null || !reason}
              onClick={() => {
                if (amount === null || !reason) return;
                setSaid(null);
                void refund
                  .mutateAsync({ amountPence: amount, reason })
                  .then((answer) =>
                    setSaid(
                      answer.assignee === 'founder'
                        ? 'Above £250, so it is with the founder.'
                        : 'The refund is on your queue.',
                    ),
                  )
                  .catch(() => setSaid('That did not go through. Try again.'));
              }}
            >
              Ask for a refund
            </Button>
          </div>
        </>
      )}
      {said && <Muted>{said}</Muted>}
    </Card>
  );
}

function directionsHref(visit: NonNullable<Sheet['visit']>): string | null {
  const { line1, line2, town, postcode } = visit.address;
  const query = [line1, line2, town, postcode].filter(Boolean).join(', ');
  return query ? `https://maps.google.com/maps?q=${encodeURIComponent(query)}` : null;
}

function Address({ visit }: { visit: NonNullable<Sheet['visit']> }) {
  const { line1, line2, town, postcode } = visit.address;
  const lines = [line1, line2, [town, postcode].filter(Boolean).join(' ')].filter(Boolean);
  return (
    <Card>
      <div className="hs-stack">
        <p>
          <b>{visit.customerName}</b>
        </p>
        {visit.customerPhone && (
          // The name's paragraph margin spaces the number from above only.
          <div style={{ paddingBlockEnd: 'var(--space-gap)' }}>
            <CustomerPhone phone={visit.customerPhone} />
          </div>
        )}
        {lines.length ? (
          <address style={{ fontStyle: 'normal' }}>
            {lines.map((line, index) => (
              <span key={index} style={{ display: 'block' }}>
                {line}
              </span>
            ))}
          </address>
        ) : (
          <Muted>No address on record yet.</Muted>
        )}
        {visit.accessNotes && (
          <p>
            <b>Getting in: </b>
            {visit.accessNotes}
          </p>
        )}
        {visit.parkingNotes && (
          <p>
            <b>Parking: </b>
            {visit.parkingNotes}
          </p>
        )}
        {visit.notes?.map((note, index) => (
          <p key={index}>
            <b>{note.about === 'home' ? 'About the home: ' : 'About the customer: '}</b>
            {note.text}
          </p>
        ))}
      </div>
    </Card>
  );
}

/** Where things are in the home and what is in it, for whoever is standing in it. The Address card already says how to get in. */
function HomeFile({ file }: { file: NonNullable<Sheet['homeFile']> }) {
  if (homeFileEmpty(file, false)) return null;
  return (
    <Card>
      <HomeFileRead file={file} withAccess={false} />
    </Card>
  );
}

export function JobSheet({
  jobId,
  backHref,
  canDecide = false,
}: {
  jobId: string;
  backHref: string;
  /** Ben: he may take the customer's thread (PRD 11) and mark the case scoped (PRD 12). */
  canDecide?: boolean;
}) {
  const sheet = useRoute('jobSheet', { jobId });
  const now = useNow();
  const [packed, setPacked] = useState<Record<number, boolean>>({});

  const back = (
    <Link href={backHref} className="hs-tiny">
      Back
    </Link>
  );

  if (sheet.isPending) return <Loading label="Loading the job" />;
  if (sheet.isError)
    return (
      <div className="hs-stack">
        {back}
        {refusalOf(sheet.error) === 'not_found' ? (
          <Empty title="No such job">It does not exist, or it is not one of yours.</Empty>
        ) : (
          <Failed what="the job" onRetry={() => void sheet.refetch()} />
        )}
      </div>
    );

  const {
    job,
    viewer,
    scope,
    tasks,
    materials,
    photos,
    visit,
    lead,
    putRight,
    checkFirst,
    booking,
    cancel,
    offers,
    timeline,
  } = sheet.data;
  // A receipt or the handyman's own picture is no help in checking what was sold.
  const customerMedia = photos.some(
    (photo) => photo.kind === 'customer_photo' || photo.kind === 'customer_video',
  );
  return (
    <div className="hs-stack">
      {back}
      <header className="hs-stack">
        <div className="hs-row">
          <Chip>{STAGE_LABELS[job.stage]}</Chip>
          {viewer === 'offered' && <Chip tone="a">Offered to you</Chip>}
        </div>
        <h1 className="hs-big">{job.title}</h1>
        <JobFacts job={job} />
        {viewer === 'offered' && <Muted>You see the customer and the address once the job is yours.</Muted>}
        {viewer === 'assigned' && !visit && (
          <Muted>The customer and the address are not shown once the job is finished.</Muted>
        )}
        {viewer === 'assigned' && <JobPay jobId={jobId} />}
      </header>

      {putRight && (
        <Section title="To put right">
          <Card className="hs-stack">
            <p>The customer is not happy with the work. Putting it right is free to them.</p>
            <blockquote>{putRight.words}</blockquote>
            {viewer === 'assigned' && (
              <Link href={`/jobs/${jobId}/messages`} className="hs-btn hs-btn-ghost">
                Message the customer
              </Link>
            )}
          </Card>
        </Section>
      )}

      {checkFirst && (
        <Section title={customerMedia ? 'Check the photos first' : 'Check the work first'}>
          <Card>
            <p>
              This job was sold before the work was certain.{' '}
              {customerMedia
                ? 'Look at the photos before you go.'
                : 'There are no photos, so check the work before you start.'}{' '}
              If the job is bigger, record the extra work on video.
            </p>
          </Card>
        </Section>
      )}

      <Section title="Scope">
        <Card>
          <div className="hs-stack">
            {scope.summary ? <p>{scope.summary}</p> : <Muted>No summary yet.</Muted>}
            {tasks.length > 0 && (
              <ul>
                {tasks.map((task) => (
                  <li key={task.taskId} className="hs-row hs-sp">
                    <span>{task.title}</span>
                    {task.estimatedMinutes !== null && <span>{minutesLabel(task.estimatedMinutes)}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      </Section>
      {sheet.data.agreed ? <AgreedWork work={sheet.data.agreed} /> : <ScopeChecks lines={scope.lines} />}

      {sheet.data.parts && <SupplierParts parts={sheet.data.parts} />}
      {viewer === 'desk' && sheet.data.desk?.supplierOrders && (
        <SupplierCosting orders={sheet.data.desk.supplierOrders} />
      )}

      <Section title="Materials" count={materials.length} about="What to bring or pick up">
        {materials.length ? (
          <Card>
            <ul>
              {materials.map((material, index) => (
                <li key={index} className="hs-row hs-sp">
                  {viewer === 'assigned' && visit ? (
                    <input
                      type="checkbox"
                      aria-label={`Packed ${material.name}`}
                      checked={packed[index] ?? false}
                      onChange={(event) =>
                        setPacked((current) => ({ ...current, [index]: event.target.checked }))
                      }
                    />
                  ) : null}
                  <span>{material.name}</span>
                  {material.quantity !== null && (
                    <span>{`${material.quantity}${material.unit ? ` ${material.unit}` : ''}`}</span>
                  )}
                  {viewer === 'assigned' &&
                    material.unitCostPence !== undefined &&
                    material.quantity !== null && (
                      <span>
                        {formatPence(material.unitCostPence)} each ·{' '}
                        {formatPence(material.unitCostPence * material.quantity)}
                      </span>
                    )}
                </li>
              ))}
            </ul>
          </Card>
        ) : (
          <Muted>No materials listed.</Muted>
        )}
      </Section>

      <Section title="Photos" count={photos.length}>
        {photos.length ? (
          <>
            <Photos
              items={photos
                .filter((photo) => photo.kind !== 'customer_video')
                .map((photo, index) => {
                  const label = `Photo ${index + 1}: ${PHOTO_LABELS[photo.kind] ?? wordsOf(photo.kind)}`;
                  return photo.url
                    ? { src: photo.url, alt: label }
                    : { label: `${label}, not available to view yet` };
                })}
            />
            <MediaStrip
              items={photos
                .filter((photo) => photo.kind === 'customer_video' && photo.url)
                .map((photo, index) => ({
                  url: photo.url!,
                  kind: 'video',
                  label: `Video ${index + 1} from the customer`,
                }))}
            />
            {photos
              .filter((photo) => photo.kind === 'customer_video' && !photo.url)
              .map((photo) => (
                <Muted key={photo.documentId}>Customer video, not available to view yet</Muted>
              ))}
          </>
        ) : (
          <Muted>No photos on this job.</Muted>
        )}
      </Section>

      {/* The desk reads the conversation straight after the job and its photos. */}
      {viewer === 'desk' && canDecide && (
        <Section title="The customer">
          <Card className="hs-stack">
            <ThreadControl jobId={job.jobId} />
            <MarkScoped key={job.jobId} jobId={job.jobId} stage={job.stage} />
            <CustomerContextBadge key={`context-${job.jobId}`} jobId={job.jobId} />
            {sheet.data.quoteName && (
              <QuoteName key={`name-${job.jobId}`} jobId={job.jobId} quoteName={sheet.data.quoteName} />
            )}
          </Card>
        </Section>
      )}

      {visit && (
        <Section title="The visit">
          <Address visit={visit} />
          {sheet.data.homeFile && <HomeFile file={sheet.data.homeFile} />}
          {viewer === 'assigned' && (
            <div className="hs-row hs-visit-actions">
              {directionsHref(visit) && (
                <a href={directionsHref(visit)!} target="_blank" rel="noopener">
                  Directions
                </a>
              )}
              <CallButton jobId={jobId} />
              <Link href={`/jobs/${jobId}/messages`}>Message</Link>
            </div>
          )}
        </Section>
      )}

      {viewer === 'assigned' && ON_THE_DAY.has(job.stage) && <JobDay jobId={jobId} sheet={sheet.data} />}

      {viewer === 'desk' && (
        <>
          {canDecide && booking && (
            <MoveJob
              key={`move-${job.jobId}`}
              jobId={job.jobId}
              booking={booking}
              handymanName={lead?.name ?? null}
              now={now}
            />
          )}
          {canDecide && (
            <CancelJob
              key={`cancel-${job.jobId}`}
              jobId={job.jobId}
              cancel={cancel ?? null}
              handymanName={lead?.name ?? null}
            />
          )}
          <Section title="For Ben">
            <ForBen jobId={job.jobId} />
          </Section>
          {['done', 'closed'].includes(job.stage) && <DeskJobMoney jobId={jobId} />}
          <Section title="Who holds it">
            <Card>
              {lead ? (
                <p>
                  <b>{lead.name}</b>, since {timeLabel(lead.assignedAt, now)}
                </p>
              ) : (
                <Muted>Nobody yet.</Muted>
              )}
            </Card>
          </Section>
          <Section title="Offers" count={offers.length}>
            {offers.length ? (
              <Card>
                <OfferChain offers={offers} now={now} />
              </Card>
            ) : (
              <Muted>Nobody has been offered it.</Muted>
            )}
          </Section>
          <JobEventTimeline jobId={jobId} />
          <Section title="What has happened" count={timeline.length}>
            <Card>
              <ol className="hs-stack">
                {timeline.map((event, index) => (
                  <li key={index} className="hs-row hs-sp">
                    <span>{wordsOf(event.type)}</span>
                    <span className="hs-tiny hs-mut">
                      {timeLabel(event.at, now)}, by {ACTOR_LABELS[event.actor]}
                    </span>
                  </li>
                ))}
              </ol>
            </Card>
          </Section>
        </>
      )}
    </div>
  );
}
