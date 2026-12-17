/**
 * The "Spam to check" card: every sender the desk tagged that Ben has not looked at, and under
 * "All tags" those he has. Activity's Latest opens all of them while no card is up.
 */
import type { Channel, DeskSpamTag } from '@handy-os/contracts';
import { useState } from 'react';
import { usePost } from '../api/hooks';
import { timeLabel } from '../lib/format';
import type { Opens } from './activityRows';
import { SpamTick } from './SpamTick';

const CHANNEL: Record<Channel, string> = {
  whatsapp: 'WhatsApp',
  sms: 'Text',
  email: 'Email',
  form: 'Web form',
  call: 'Call',
};

const metaOf = (tag: DeskSpamTag, now: Date) =>
  [
    CHANNEL[tag.channel],
    timeLabel(tag.taggedAt, now),
    tag.sure === null ? 'tagged by Ben' : `${tag.sure}% sure`,
    tag.call ? 'sent to voicemail' : null,
    tag.again === 0 ? null : `wrote again ${tag.again === 1 ? 'once' : `${tag.again} times`}`,
  ]
    .filter(Boolean)
    .join(' · ');

export function SpamCheck({
  tags,
  now,
  onOpen,
  onBack,
}: {
  tags: readonly DeskSpamTag[];
  now: Date;
  onOpen: (opens: Opens) => void;
  /** Opened from Activity: every tag, with the way back to the cards. */
  onBack?: () => void;
}) {
  const [all, setAll] = useState(!!onBack);
  const confirm = usePost('confirmSpam', {}, ['deskSpamTags', 'deskHome']);
  const waiting = tags.filter((tag) => tag.status === 'tagged');
  return (
    <>
      <header className={onBack ? 'hb-card-head dk-spam-head' : 'hb-card-head'}>
        <span className="hb-card-title">
          <h2>{onBack ? 'All tags' : 'Spam to check'}</h2>
          <span>
            The desk tagged these as spam: no reply, and calls go to voicemail. Untick one and the desk
            answers their latest message.
          </span>
        </span>
      </header>
      <div className="hb-card-body">
        <ul className="dk-spam" aria-label={all ? 'All tags' : 'Spam to check'}>
          {(all ? tags : waiting).map((tag) => (
            <li key={tag.id}>
              <SpamTick partyId={tag.partyId} ticked label={`Spam: ${tag.name}`}>
                <button
                  type="button"
                  className="dk-spam-name"
                  onClick={() => onOpen({ kind: 'customer', partyId: tag.partyId })}
                >
                  {tag.name}
                </button>
                <small>{metaOf(tag, now)}</small>
                {tag.words && <q>{tag.words}</q>}
              </SpamTick>
              {tag.status === 'tagged' ? (
                <button
                  type="button"
                  className="hb-btn"
                  disabled={confirm.isPending}
                  onClick={() => confirm.mutate({ ids: [tag.id] })}
                >
                  Looks right
                </button>
              ) : (
                <small>Checked</small>
              )}
            </li>
          ))}
        </ul>
        {confirm.isError && (
          <p role="alert" className="hs-alert">
            That did not go through. Try again.
          </p>
        )}
      </div>
      <footer className="hb-card-foot">
        {onBack ? (
          <button type="button" className="hb-btn" onClick={onBack}>
            Back to cards
          </button>
        ) : (
          <button type="button" className="hb-btn" onClick={() => setAll(!all)}>
            {all ? `Only the ${waiting.length} to check` : 'All tags'}
          </button>
        )}
        {waiting.length > 0 && (
          <button
            type="button"
            className="hb-btn hq-go"
            disabled={confirm.isPending}
            onClick={() => confirm.mutate({ ids: waiting.map((tag) => tag.id) })}
          >
            All look right
          </button>
        )}
      </footer>
    </>
  );
}
