/**
 * The email log on the desk (ruling 290): mail kept from the staff addresses, newest first, as a
 * tab of Activity; a mail opens on the stage. Read only; opening one marks it read.
 */
import type { ApiResponse } from '@handy-os/contracts';
import { useEffect } from 'react';
import { Link } from 'wouter';
import { usePost, useRoute } from '../api/hooks';
import { timeLabel } from '../lib/format';
import { Failed, Loading } from '../ui/states';
import { Dot, type Read } from './DeskRails';

const changes = ['deskEmail'] as const;

/** One mail in full, on the stage. */
export function OpenedEmail({ emailId }: { emailId: string }) {
  const mail = useRoute('deskEmailOne', { emailId });
  const markRead = usePost('deskEmailRead', { emailId }, changes);
  const unread = mail.data?.unread ?? false;
  const { mutate } = markRead;
  useEffect(() => {
    if (unread) mutate({});
  }, [unread, mutate]);
  if (mail.isPending) return <Loading label="Opening the email" />;
  if (mail.isError) return <Failed what="this email" onRetry={() => void mail.refetch()} />;
  const email = mail.data;
  return (
    <article className="de-mail" aria-label="Email">
      <h2>{email.subject ?? '(no subject)'}</h2>
      <dl className="de-who">
        <dt>From</dt>
        <dd>
          {email.fromName ? `${email.fromName} ` : ''}
          {email.from ? `<${email.from}>` : '(removed)'}
        </dd>
        <dt>To</dt>
        <dd>{email.to.join(', ') || '(removed)'}</dd>
        {email.cc.length > 0 && (
          <>
            <dt>Cc</dt>
            <dd>{email.cc.join(', ')}</dd>
          </>
        )}
      </dl>
      {email.unverified && (
        <p className="de-warn">Unverified: it failed both SPF and DKIM, so it may not be from who it says</p>
      )}
      {email.customer && (
        <p>
          From a customer:{' '}
          {email.customer.jobId ? (
            <Link href={`/desk/jobs/${email.customer.jobId}`}>
              {email.customer.name ?? 'their latest job'}
            </Link>
          ) : (
            (email.customer.name ?? 'a customer with no job yet')
          )}
        </p>
      )}
      <pre className="de-words">{email.text ?? '(no words)'}</pre>
      {email.attachments.length > 0 && (
        <ul aria-label="Attachments" className="de-files">
          {email.attachments.map((file, index) => (
            <li key={`${file.filename}-${index}`}>
              {file.url ? (
                <a href={file.url} target="_blank" rel="noreferrer">
                  {file.filename ?? 'Attachment'}
                </a>
              ) : (
                <span>{file.filename ?? 'Attachment'} (not kept)</span>
              )}{' '}
              <span className="hb-row-about">
                {file.contentType}, {Math.max(1, Math.round(file.size / 1024))} KB
              </span>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

/** The log as Activity's Email tab lists it. */
export function EmailRows({
  list,
  open,
  now,
  onOpen,
}: {
  list: Read<ApiResponse<'deskEmail'>>;
  /** The mail on the stage. */
  open: string | null;
  now: Date;
  onOpen: (emailId: string) => void;
}) {
  if (!list.data)
    return list.isError ? (
      <Failed what="email" onRetry={() => void list.refetch()} />
    ) : (
      <Loading label="Loading email" />
    );
  const { emails, unread } = list.data;
  if (!emails.length) return <p className="hb-empty">No email yet.</p>;
  return (
    <>
      <p className="hb-group-head hb-label">{unread} unread</p>
      <ul aria-label="Email" className="hb-list">
        {emails.map((email) => (
          <li key={email.id}>
            <button
              type="button"
              className="hb-row"
              aria-current={open === email.id ? 'true' : undefined}
              onClick={() => onOpen(email.id)}
            >
              <Dot tone={email.unread ? 'warn' : undefined} />
              <span className="hb-row-main">
                <span className="hb-row-title">{email.subject ?? '(no subject)'}</span>
                <span className="hb-row-about">
                  {[
                    email.unread ? 'Unread' : null,
                    email.unverified ? 'Unverified' : null,
                    email.fromName ?? email.from ?? 'Removed',
                    email.attachmentCount > 0 ? `${email.attachmentCount} attached` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              <span className="hb-mono">{timeLabel(email.receivedAt, now)}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
