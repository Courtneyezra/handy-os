/** The email log: mail kept from the staff addresses, newest first. Read only; opening one marks it read. */
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { Chip } from '@handy-os/ui';
import { LIVE_REFRESH_MS, usePost, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { timeLabel } from '../lib/format';
import { Muted, PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';

const changes = ['deskEmail'] as const;

function Opened({ emailId, onClose }: { emailId: string; onClose: () => void }) {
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
    <article className="hs-card hs-stack" aria-label="Email">
      <button type="button" className="hs-btn" onClick={onClose}>
        Back to the list
      </button>
      <h2 className="hs-big">{email.subject ?? '(no subject)'}</h2>
      <p>
        From {email.fromName ? `${email.fromName} ` : ''}
        {email.from ? `<${email.from}>` : '(removed)'}
      </p>
      <Muted>To {email.to.join(', ') || '(removed)'}</Muted>
      {email.cc.length > 0 && <Muted>Cc {email.cc.join(', ')}</Muted>}
      {email.unverified && (
        <Chip tone="a">Unverified: it failed both SPF and DKIM, so it may not be from who it says</Chip>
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
      <pre className="hs-pre" style={{ whiteSpace: 'pre-wrap' }}>
        {email.text ?? '(no words)'}
      </pre>
      {email.attachments.length > 0 && (
        <ul aria-label="Attachments">
          {email.attachments.map((file, index) => (
            <li key={`${file.filename}-${index}`}>
              {file.url ? (
                <a href={file.url} target="_blank" rel="noreferrer">
                  {file.filename ?? 'Attachment'}
                </a>
              ) : (
                <span>{file.filename ?? 'Attachment'} (not kept)</span>
              )}{' '}
              <Muted>
                {file.contentType}, {Math.max(1, Math.round(file.size / 1024))} KB
              </Muted>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

export function DeskEmail() {
  const list = useRoute('deskEmail', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const now = useNow();
  const [open, setOpen] = useState<string | null>(null);
  if (list.isPending) return <Loading label="Loading email" />;
  if (list.isError) return <Failed what="email" onRetry={() => void list.refetch()} />;
  const { emails, unread } = list.data;
  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle
        title="Email"
        about="Mail sent to the staff addresses, newest first. Nothing is forwarded or answered from here."
      />
      {open ? (
        <Opened emailId={open} onClose={() => setOpen(null)} />
      ) : emails.length ? (
        <>
          <Muted>{unread} unread</Muted>
          <ul aria-label="Email" className="hs-stack">
            {emails.map((email) => (
              <li key={email.id} className="hs-card">
                <button type="button" className="hs-btn" onClick={() => setOpen(email.id)}>
                  {email.subject ?? '(no subject)'}
                </button>
                {email.unread && <Chip tone="a">Unread</Chip>}
                {email.unverified && <Chip tone="a">Unverified</Chip>}
                <Muted>
                  {email.fromName ?? email.from ?? 'Removed'} · {timeLabel(email.receivedAt, now)}
                  {email.attachmentCount > 0 ? ` · ${email.attachmentCount} attached` : ''}
                </Muted>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <Empty title="No email yet" />
      )}
    </div>
  );
}
