/**
 * An opened job in the desk's one layout: which of the points Ben reads a job at it stands at, the
 * line saying what is his, up to three facts and the panels holding the thing itself.
 */
import type { ConversationThreadView, JobSheet, ProgressStep } from '@handy-os/contracts';
import type { ReactNode } from 'react';
import { agoLabel, dayTimeLabel, plural, poundsLabel, spanLabel, STAGE_LABELS } from '../lib/format';
import { firstName } from './deskFaces';
import { bookedWords } from './MoveJob';
import { JobQuotes } from './DeskMoney';
import { Latest, latestFromThem, Lines, Panel, Pictures, Said, type Fact } from './deskPanels';

export type JobPoint =
  | 'new'
  | 'chatting'
  | 'pricing'
  | 'quoted'
  | 'paid'
  | 'handyman_turn'
  | 'booked'
  | 'on_the_day'
  | 'finished'
  | 'closed';

export interface JobFace {
  point: JobPoint;
  label: string;
  decision: string;
  facts: Fact[];
  panels?: ReactNode;
}

const STEP_WORDS: Record<ProgressStep, string> = {
  on_my_way: 'on the way',
  arrived: 'there',
  complete: 'finished',
};

export interface Chat {
  conversationId: string;
  control: ConversationThreadView['control'] | undefined;
  messages: ConversationThreadView['messages'];
}

export function jobFaceOf(sheet: JobSheet, chat: Chat, now: Date): JobFace {
  const { job, scope, photos, visit, lead, booking, progress, extraWork, desk } = sheet;
  const first = visit?.customerName ? firstName(visit.customerName) : 'The customer';
  const handyman = lead ? firstName(lead.name) : 'The handyman';
  const quote = desk?.quote ?? null;
  const money = (pence: number | null | undefined) => (pence == null ? '–' : poundsLabel(pence));
  const theirs = latestFromThem(chat.conversationId, chat.messages);
  const latest = chat.messages.at(-1);
  const message = <Latest title={`${first} wrote`} turn={theirs} />;
  const summary = <Said title="The job" words={scope.summary ?? undefined} />;
  const stills = (
    <Pictures
      title="Photos"
      urls={photos.flatMap((photo) => (photo.kind !== 'customer_video' && photo.url ? [photo.url] : []))}
    />
  );
  const quoted = (
    <Lines
      title="Quoted work"
      lines={(quote?.lines ?? []).map((line) => ({
        label: line.description,
        value: poundsLabel(line.pence),
      }))}
    />
  );
  const history = <JobQuotes versions={desk?.versions ?? []} />;
  const holder: Fact = { label: 'Handyman', value: lead?.name ?? 'Nobody yet' };
  const day: Fact = {
    label: 'Day',
    value: booking ? bookedWords(booking) : (job.customerTimeframe?.label ?? 'Not picked'),
  };

  if (job.stage === 'closed' || job.stage === 'cancelled' || job.stage === 'not_serviceable')
    return {
      point: 'closed',
      label: 'Closed',
      decision: 'This job is closed',
      facts: [
        { label: 'Why', value: STAGE_LABELS[job.stage] },
        { label: 'Refunded', value: money(desk?.refundedPence) },
        holder,
      ],
      panels: summary,
    };
  if (job.stage === 'done')
    return {
      point: 'finished',
      label: 'Finished',
      decision: 'The work is finished',
      facts: [
        { label: 'Paid', value: money(desk?.paidPence) },
        { label: 'Left to pay', value: money(desk?.leftPence) },
        holder,
      ],
      panels: (
        <>
          {history}
          {stills}
        </>
      ),
    };
  if (chat.control === 'handyman' && latest && latest.direction === 'inbound')
    return {
      point: 'handyman_turn',
      label: 'Handyman’s turn',
      decision: `${handyman} owes ${first} an answer`,
      facts: [{ label: 'Waiting', value: spanLabel(new Date(latest.at), now) }, holder, day],
      panels: message,
    };
  if (job.stage === 'in_progress' || job.stage === 'verifying')
    return {
      point: 'on_the_day',
      label: 'On the day',
      decision:
        job.stage === 'verifying'
          ? 'The finish is being checked'
          : progress
            ? `${handyman} is ${STEP_WORDS[progress.step]}`
            : `${handyman} is on this job`,
      facts: [holder, day, { label: 'Left to pay', value: money(desk?.leftPence) }],
      panels: (
        <>
          {extraWork && (
            <Said
              title="Extra work"
              words={extraWork.description ?? 'Extra work is waiting for an answer.'}
            />
          )}
          {summary}
          {history}
          {stills}
        </>
      ),
    };
  if (job.stage === 'scheduled')
    return {
      point: 'booked',
      label: 'Booked',
      decision: `Booked with ${lead ? handyman : 'nobody yet'}`,
      facts: [day, holder, { label: 'Paid so far', value: money(desk?.paidPence) }],
      panels: (
        <>
          <Said title="Getting in" words={visit?.accessNotes ?? undefined} />
          {summary}
          {history}
        </>
      ),
    };
  if (job.stage === 'accepted') {
    return {
      point: 'paid',
      label: lead ? 'Paid' : 'Paid, no handyman yet',
      decision: lead ? `${handyman} has this job` : 'No handyman has taken this yet',
      facts: [{ label: 'Paid', value: money(desk?.paidPence) }, day, holder],
      panels: (
        <>
          {summary}
          {history}
        </>
      ),
    };
  }
  if (job.stage === 'quoted')
    return {
      point: 'quoted',
      label: 'With customer',
      decision: `${first} has the quote`,
      facts: [
        { label: 'Quote', value: money(quote?.totalPence) },
        { label: 'Sent', value: quote?.sentAt ? dayTimeLabel(quote.sentAt) : 'Not yet' },
        { label: 'First opened', value: quote?.openedAt ? dayTimeLabel(quote.openedAt) : 'Not yet' },
      ],
      panels: (
        <>
          {quoted}
          <Panel title="Follow-ups">
            <p>{quote?.followUps ? `${plural(quote.followUps, 'follow-up')} sent.` : 'None sent.'}</p>
          </Panel>
          {quote?.fromOldApp && <p className="dk-quiet">From the old app.</p>}
          {history}
        </>
      ),
    };
  if (quote && !quote.sentAt)
    return {
      point: 'pricing',
      label: 'Being priced',
      decision: 'The price is drafted and not sent',
      facts: [
        { label: 'Draft', value: poundsLabel(quote.totalPence) },
        { label: 'Work', value: plural(quote.lines.length, 'line') },
        holder,
      ],
      panels: quoted,
    };
  if (job.stage === 'enquiry')
    return {
      point: 'new',
      label: 'New',
      decision: 'A new enquiry',
      facts: [
        { label: 'Arrived', value: dayTimeLabel(job.createdAt) },
        { label: 'Area', value: job.area ?? 'Not known' },
        holder,
      ],
      panels: (
        <>
          {message}
          {stills}
        </>
      ),
    };
  return {
    point: 'chatting',
    label: 'Chatting',
    decision: 'The desk is finding out what is needed',
    facts: [
      { label: 'Last word', value: latest ? agoLabel(new Date(latest.at), now) : 'None yet' },
      { label: 'Photos', value: job.photoCount },
      holder,
    ],
    panels: (
      <>
        {summary}
        {message}
        {stills}
      </>
    ),
  };
}
