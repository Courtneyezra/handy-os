import { PRIVACY_NOTICE_PATH } from '@handy-os/contracts';

/** Whether an address is the privacy notice's. */
export function isPrivacyPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, '') === PRIVACY_NOTICE_PATH;
}
