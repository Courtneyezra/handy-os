/**
 * The link every customer page carries to the privacy notice. It opens beside the page, so a quote
 * half chosen or a form half filled in is still there when the customer comes back.
 */
import { PRIVACY_NOTICE_PATH } from '@handy-os/contracts';
import { NoticeLink } from '@handy-os/ui';

export function PrivacyLink({
  tone,
  children = 'Privacy notice',
}: {
  tone?: 'light' | 'dark';
  children?: string;
}) {
  return (
    <NoticeLink href={PRIVACY_NOTICE_PATH} target="_blank" rel="noopener" {...(tone ? { tone } : {})}>
      {children}
    </NoticeLink>
  );
}
