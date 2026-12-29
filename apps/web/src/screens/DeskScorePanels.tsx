/**
 * Two sections of the scoreboard that read real chats, not scripted ones (HAO-952 part 2): the nightly
 * counts of the bench's checks over the last 14 days, and Ben's monthly marks on 30 chats, which check
 * the model judge. The counts hold numbers only; a mark is a verdict on a chat, never its words.
 */
import {
  DESK_SCORE_MEASURES,
  type ChatMarkRow,
  type ChatMarkVerdict,
  type DeskScoreDay,
} from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { Link } from 'wouter';
import { usePost, useRoute } from '../api/hooks';
import { percentLabel } from '../lib/format';
import { Muted } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';
import { jobHref } from './HandymanWork';

const dayLabel = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });

/** A count of a day, over what it is a share of: "2 of 14", or "0" where nothing applied. */
function cell(day: DeskScoreDay, count: string, of: string | null): string {
  const n = day.counts[count as keyof typeof day.counts] ?? 0;
  if (!of) return String(n);
  const total = day.counts[of as keyof typeof day.counts] ?? 0;
  return total ? `${n} of ${total}` : '—';
}

export function DeskScoreSection() {
  const view = useRoute('deskScore');
  if (view.isPending) return <Loading label="Loading the real-chat counts" />;
  if (view.isError) return <Failed what="the real-chat counts" onRetry={() => void view.refetch()} />;
  const { days } = view.data;
  const total = (count: string, of: string | null) => {
    const n = days.reduce((sum, d) => sum + (d.counts[count as keyof typeof d.counts] ?? 0), 0);
    const denominator = of
      ? days.reduce((sum, d) => sum + (d.counts[of as keyof typeof d.counts] ?? 0), 0)
      : 0;
    return of ? (denominator ? `${n} of ${denominator} (${percentLabel(n / denominator)})` : '—') : String(n);
  };
  return (
    <section aria-label="Real chats, counted each night" className="fp-group">
      <div className="fp-group-head">
        <h2>Real chats, counted each night</h2>
      </div>
      <div className="fp-group-body">
        <Muted>
          The same checks as the bench, counted over what the desk really did on each UTC day, with no model.
          Only counts are kept, never a customer's words. Each is a fault, so lower is better.
        </Muted>
        {days.length ? (
          <div style={{ overflowX: 'auto' }}>
            <table aria-label="Real chats, last days">
              <thead>
                <tr>
                  <th scope="col">Measure</th>
                  <th scope="col" className="fp-num">
                    Total
                  </th>
                  {days.map((d) => (
                    <th key={d.day} scope="col" className="fp-num">
                      {dayLabel(d.day)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Chats with a message</th>
                  <td className="fp-num">{total('chats', null)}</td>
                  {days.map((d) => (
                    <td key={d.day} className="fp-num">
                      {cell(d, 'chats', null)}
                    </td>
                  ))}
                </tr>
                {DESK_SCORE_MEASURES.map((m) => (
                  <tr key={m.id}>
                    <th scope="row">{m.label}</th>
                    <td className="fp-num">{total(m.count, m.of)}</td>
                    {days.map((d) => (
                      <td key={d.day} className="fp-num">
                        {cell(d, m.count, m.of)}
                      </td>
                    ))}
                  </tr>
                ))}
                <tr>
                  <th scope="row">Median time to a reply (seconds)</th>
                  <td className="fp-num">—</td>
                  {days.map((d) => (
                    <td key={d.day} className="fp-num">
                      {cell(d, 'median_reply_seconds', null)}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        ) : (
          <Muted>No night has been counted yet. The first count is made at 2 in the morning UTC.</Muted>
        )}
      </div>
    </section>
  );
}

const VERDICT_LABEL: Record<ChatMarkVerdict, string> = { good: 'Good', not_good: 'Not good' };

function MarkRow({
  row,
  onMark,
  busy,
  canMark,
}: {
  row: ChatMarkRow;
  onMark: (mark: ChatMarkVerdict) => void;
  busy: boolean;
  canMark: boolean;
}) {
  return (
    <tr>
      <th scope="row">
        {row.jobId ? <Link href={jobHref(row.jobId)}>{row.jobTitle ?? 'Open the job'}</Link> : 'No job yet'}
        <div className="hs-mut">Last message {dayLabel(row.day)}</div>
      </th>
      <td>{row.mark ? VERDICT_LABEL[row.mark] : 'Not marked'}</td>
      <td>{row.judge ? VERDICT_LABEL[row.judge] : 'Not read'}</td>
      <td>
        {canMark ? (
          <>
            <Button variant="slate" size="sm" block={false} disabled={busy} onClick={() => onMark('good')}>
              Good
            </Button>{' '}
            <Button
              variant="slate"
              size="sm"
              block={false}
              disabled={busy}
              onClick={() => onMark('not_good')}
            >
              Not good
            </Button>
          </>
        ) : null}
      </td>
    </tr>
  );
}

export function ChatMarksSection({ canMark }: { canMark: boolean }) {
  const view = useRoute('deskChatMarks');
  const mark = usePost('deskChatMarkEdit', {}, ['deskChatMarks']);
  if (view.isPending) return <Loading label="Loading the monthly marks" />;
  if (view.isError) return <Failed what="the monthly marks" onRetry={() => void view.refetch()} />;
  const { month, rows, marked, compared, agreed } = view.data;
  return (
    <section aria-label="Ben's monthly marks" className="fp-group">
      <div className="fp-group-head">
        <h2>Ben's monthly marks</h2>
      </div>
      <div className="fp-group-body">
        <Muted>
          Thirty real chats are drawn once a month. Ben opens each and marks it good or not good by eye. His
          marks are held against the model judge's: where they differ, the judge or a scenario changes.
        </Muted>
        {month ? (
          <>
            <p role="status">
              Chats drawn for {month}: {marked} of {rows.length} marked.{' '}
              {compared
                ? `Ben and the judge agree on ${agreed} of the ${compared} both have marked (${percentLabel(agreed / compared)}).`
                : 'The judge has not read any of them yet, so there is nothing to compare.'}
            </p>
            <div style={{ overflowX: 'auto' }}>
              <table aria-label="Chats to mark">
                <thead>
                  <tr>
                    <th scope="col">Chat</th>
                    <th scope="col">Ben</th>
                    <th scope="col">Judge</th>
                    <th scope="col">
                      <span className="hs-mut">Mark</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <MarkRow
                      key={row.id}
                      row={row}
                      canMark={canMark}
                      busy={mark.isPending}
                      onMark={(verdict) => mark.mutate({ id: row.id, mark: verdict })}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <Muted>No month has been drawn yet. The first draw is made on the night after a month ends.</Muted>
        )}
      </div>
    </section>
  );
}
