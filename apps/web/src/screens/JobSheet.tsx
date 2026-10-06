/**
 * The job sheet: one job with its scope, its tasks, the materials to bring and its photos, and, for
 * whoever may see them, the customer and the door. The desk also sees who was offered the job and
 * what has happened to it.
 *
 * What is shown is what the API sent for this viewer. The screen hides nothing itself: a handyman
 * who has only been offered the job, whose job is not booked yet, or whose job is finished, is sent
 * no address, so there is none here to show.
 */
import type { JobSheet as Sheet, OfferTrail } from '@handy-os/contracts';
import { ArrowLeft, Image as ImageIcon } from 'lucide-react';
import { Link } from 'wouter';
import { refusalOf, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { minutesLabel, OFFER_RESPONSE_LABELS, STAGE_LABELS, timeLabel, wordsOf } from '../lib/format';
import { Badge } from '../ui/badge';
import { Card, Section } from '../ui/card';
import { Empty, Failed, Loading } from '../ui/states';
import { Muted } from '../ui/text';
import { JobFacts } from './JobFacts';

const PHOTO_LABELS: Partial<Record<Sheet['photos'][number]['kind'], string>> = {
  customer_photo: 'From the customer',
  before: 'Before',
  after: 'After',
};

const ACTOR_LABELS: Record<Sheet['timeline'][number]['actor'], string> = {
  person: 'a person',
  agent: 'the desk',
  system: 'the system',
};

export function OfferChain({ offers, now }: { offers: OfferTrail[]; now: Date }) {
  return (
    <ol className="flex flex-col gap-1.5 text-sm">
      {offers.map((offer) => (
        <li key={offer.offerId} className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-semibold text-slate-200">
            {offer.rank}. {offer.contractorName}
          </span>
          <span className="text-slate-400">
            {offer.response
              ? `${OFFER_RESPONSE_LABELS[offer.response]}, ${timeLabel(offer.respondedAt ?? offer.expiresAt, now)}`
              : `offered ${timeLabel(offer.offeredAt, now)}, not answered yet`}
          </span>
        </li>
      ))}
    </ol>
  );
}

function Address({ visit }: { visit: NonNullable<Sheet['visit']> }) {
  const { line1, line2, town, postcode } = visit.address;
  const lines = [line1, line2, [town, postcode].filter(Boolean).join(' ')].filter(Boolean);
  return (
    <Card className="flex flex-col gap-3">
      <div>
        <p className="font-semibold text-white">{visit.customerName}</p>
        {lines.length ? (
          <address className="text-sm text-slate-300 not-italic">
            {lines.map((line, index) => (
              <span key={index} className="block">
                {line}
              </span>
            ))}
          </address>
        ) : (
          <Muted>No address on record yet.</Muted>
        )}
      </div>
      {visit.accessNotes && (
        <p className="text-sm text-slate-300">
          <span className="font-semibold text-slate-200">Getting in: </span>
          {visit.accessNotes}
        </p>
      )}
      {visit.parkingNotes && (
        <p className="text-sm text-slate-300">
          <span className="font-semibold text-slate-200">Parking: </span>
          {visit.parkingNotes}
        </p>
      )}
    </Card>
  );
}

export function JobSheet({ jobId, backHref }: { jobId: string; backHref: string }) {
  const sheet = useRoute('jobSheet', { jobId });
  const now = useNow();

  const back = (
    <Link
      href={backHref}
      className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-slate-300 hover:text-white"
    >
      <ArrowLeft aria-hidden className="h-4 w-4" />
      Back
    </Link>
  );

  if (sheet.isPending) return <Loading label="Loading the job" />;
  if (sheet.isError)
    return (
      <div className="mx-auto flex max-w-xl flex-col gap-4">
        {back}
        {refusalOf(sheet.error) === 'not_found' ? (
          <Empty title="No such job">It does not exist, or it is not one of yours.</Empty>
        ) : (
          <Failed what="the job" onRetry={() => void sheet.refetch()} />
        )}
      </div>
    );

  const { job, viewer, scope, tasks, materials, photos, visit, lead, offers, timeline } = sheet.data;
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-6">
      {back}
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge>{STAGE_LABELS[job.stage]}</Badge>
          {viewer === 'offered' && <Badge tone="amber">Offered to you</Badge>}
        </div>
        <h1 className="text-2xl leading-tight font-extrabold tracking-[-0.02em] text-white">{job.title}</h1>
        <JobFacts job={job} />
        {viewer === 'offered' && <Muted>You see the customer and the address once the job is yours.</Muted>}
        {viewer === 'assigned' && !visit && (
          <Muted>The customer and the address are not shown once the job is finished.</Muted>
        )}
      </header>

      <Section title="Scope">
        <Card className="flex flex-col gap-4">
          {scope.summary ? <p className="text-slate-200">{scope.summary}</p> : <Muted>No summary yet.</Muted>}
          {tasks.length > 0 && (
            <ul className="flex flex-col divide-y divide-slate-800">
              {tasks.map((task) => (
                <li key={task.taskId} className="flex items-baseline justify-between gap-3 py-2 text-sm">
                  <span className="text-slate-200">{task.title}</span>
                  {task.estimatedMinutes !== null && (
                    <span className="shrink-0 text-slate-400">{minutesLabel(task.estimatedMinutes)}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </Section>

      <Section title="Materials" count={materials.length} about="What to bring or pick up">
        {materials.length ? (
          <Card>
            <ul className="flex flex-col divide-y divide-slate-800">
              {materials.map((material, index) => (
                <li key={index} className="flex items-baseline justify-between gap-3 py-2 text-sm">
                  <span className="text-slate-200">{material.name}</span>
                  {material.quantity !== null && (
                    <span className="shrink-0 font-semibold text-amber-300">
                      {material.quantity}
                      {material.unit ? ` ${material.unit}` : ''}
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
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {photos.map((photo, index) => {
              const label = `Photo ${index + 1}: ${PHOTO_LABELS[photo.kind] ?? wordsOf(photo.kind)}`;
              return (
                <li key={photo.documentId}>
                  {photo.url ? (
                    <img
                      src={photo.url}
                      alt={label}
                      className="aspect-square w-full rounded-2xl object-cover"
                    />
                  ) : (
                    // On record, with no file to show yet: the file store is not wired.
                    <div
                      role="img"
                      aria-label={`${label}, not available to view yet`}
                      className="flex aspect-square flex-col items-center justify-center gap-2 rounded-2xl border border-slate-800 bg-slate-900 p-2 text-center text-xs text-slate-500"
                    >
                      <ImageIcon aria-hidden className="h-6 w-6" />
                      {PHOTO_LABELS[photo.kind] ?? wordsOf(photo.kind)}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <Muted>No photos on this job.</Muted>
        )}
      </Section>

      {visit && (
        <Section title="The visit">
          <Address visit={visit} />
        </Section>
      )}

      {viewer === 'desk' && (
        <>
          <Section title="Who holds it">
            <Card>
              {lead ? (
                <p className="text-sm text-slate-200">
                  <span className="font-semibold text-white">{lead.name}</span>, since{' '}
                  {timeLabel(lead.assignedAt, now)}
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
          <Section title="What has happened" count={timeline.length}>
            <Card>
              <ol className="flex flex-col gap-1.5 text-sm">
                {timeline.map((event, index) => (
                  <li key={index} className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-slate-200">{wordsOf(event.type)}</span>
                    <span className="text-slate-500">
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
