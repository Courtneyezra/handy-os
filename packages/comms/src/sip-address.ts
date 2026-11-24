/**
 * The SIP addresses of a call the office softphone dials itself. Twilio posts the softphone's own
 * address as `From` and the number it dialled as the user of `To`
 * (`sip:<dialled>@<domain>.sip.twilio.com`), either of which may carry a port, parameters or an edge
 * label in the host. Both are read here and nowhere else; the number goes on to the one phone parser.
 */
import { parsePhone } from '@handy-os/identity';

const SIP_URI = /sips?:([^@;?<>\s]+)@([a-z0-9.-]+)/i;
/** A Twilio SIP domain's host, with or without an edge label (`<domain>.sip.dublin.twilio.com`). */
const TWILIO_SIP_HOST = /^([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)\.sip\.(?:[a-z0-9-]+\.)?twilio\.com$/;

function parseSip(raw: string): { user: string; domain: string } | null {
  const match = SIP_URI.exec(raw.trim());
  if (!match) return null;
  const domain = TWILIO_SIP_HOST.exec(match[2]!.toLowerCase())?.[1];
  if (!domain) return null;
  let user: string;
  try {
    user = decodeURIComponent(match[1]!);
  } catch {
    return null;
  }
  return { user, domain };
}

/** Whether `from` is the office's own softphone: the same user on the same Twilio SIP domain as `call.office_sip`. */
export function isOfficeSip(officeSip: string | null, from: string): boolean {
  if (!officeSip) return false;
  const office = parseSip(officeSip);
  const caller = parseSip(from);
  return !!office && !!caller && office.domain === caller.domain && office.user === caller.user.toLowerCase();
}

/** The number a softphone dialled, in E.164, from the `To` of its call. Null when it is not a number we can ring. */
export function sipDialledNumber(to: string): string | null {
  const dialled = parseSip(to);
  return dialled ? parsePhone(dialled.user) : null;
}
