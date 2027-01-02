/**
 * The offer of a refusal of quote reminders, as the gate puts it on the desk's reply (HAO-1956,
 * HAO-2015). A quote reminder is marketing sent under PECR reg 22's soft opt-in, which needs a simple
 * way to refuse offered when the contact details were taken, so the desk's first reply to each
 * address carries one fixed line, and a reminder goes only to an address it reached.
 *
 * The gate decides it, because only the gate knows the channel and the address the reply goes to. It
 * reads where the offer stands at that address under the contact's lock, and claims the offer's
 * once-only key on the event record before the turn is written, so two replies to one address never
 * both carry it, whichever of them (a reply, a media receipt) comes first.
 */
import {
  REMINDER_OPT_OUT_LINE,
  REMINDER_OPT_OUT_LINE_KIND,
  type Actor,
  type MessageChannel,
  type SendLine,
} from '@handy-os/contracts';
import { appendEvent, DuplicateEventError, type BusinessScope } from '@handy-os/db';
import { EMAIL_SIGN_OFF, SMS_MAX_SEGMENTS, smsSegmentCount } from '@handy-os/desk';
import { reminderOfferStanding } from '@handy-os/identity';

export const REMINDER_OFFER_LINE: SendLine = {
  kind: REMINDER_OPT_OUT_LINE_KIND,
  text: REMINDER_OPT_OUT_LINE,
  kbId: null,
};

export interface PlacedOffer {
  body: string;
  bursts?: string[];
  /** The words as they were before the offer went on them: what a fallback to another address carries. */
  without: string;
  key: string;
  attempt: number;
  /** The address record's revision the offer was claimed at (`addressRevision`). */
  revision: number;
}

/**
 * The words with the offer on them, in each channel's place for it: WhatsApp's last bubble, the last
 * line of the one text, an email's last paragraph before its sign-off. Null on a text the line would
 * take past the two segments one text message may use (`smsSegmentCount`, the measure the desk's own
 * render refuses by), so a reply is never sent longer for it; a later reply that fits carries it.
 * `smsText` is what the SMS provider is handed for a body, so the measure is of what goes.
 */
export function withReminderOffer(
  channel: MessageChannel,
  words: { body: string; bursts?: string[] },
  smsText: (body: string) => string,
): { body: string; bursts?: string[] } | null {
  const line = REMINDER_OPT_OUT_LINE;
  if (channel === 'whatsapp')
    return { body: `${words.body}\n\n${line}`, bursts: [...(words.bursts ?? [words.body]), line] };
  if (channel === 'sms') {
    const body = `${words.body}\n${line}`;
    return smsSegmentCount(smsText(body)) > SMS_MAX_SEGMENTS ? null : { body };
  }
  if (!words.body.endsWith(EMAIL_SIGN_OFF)) return { body: `${words.body}\n\n${line}` };
  const letter = words.body.slice(0, -EMAIL_SIGN_OFF.length).trimEnd();
  return { body: `${letter}\n\n${line}\n\n${EMAIL_SIGN_OFF}` };
}

/**
 * The offer put on a reply to this address, claimed under its once-only key, or null where it does not
 * go: an offer already stands there, or the line does not fit. Called under the contact's lock, with
 * the id the turn will be written under and the gate's clock, which times the claim's hold. A claim
 * the event record refuses (a key another send has taken) puts no offer on the words.
 */
export async function placeReminderOffer(
  scope: BusinessScope,
  to: { partyId: string; channel: MessageChannel; identifierId: string; turnId: string; by: Actor },
  words: { body: string; bursts?: string[] },
  smsText: (body: string) => string,
  now: Date,
): Promise<PlacedOffer | null> {
  const placed = withReminderOffer(to.channel, words, smsText);
  if (!placed) return null;
  const at = await reminderOfferStanding(scope, { channel: to.channel, identifierId: to.identifierId }, now);
  if (at.standing) return null;
  try {
    await appendEvent(scope, {
      type: 'reminder.offered',
      actor: to.by,
      subjectId: to.turnId,
      payload: {
        identifierId: to.identifierId,
        channel: to.channel,
        revision: at.revision,
        attempt: at.attempt,
      },
      idempotencyKey: at.key,
      partyId: to.partyId,
      channel: to.channel,
      occurredAt: now,
    });
  } catch (error) {
    if (error instanceof DuplicateEventError) return null;
    throw error;
  }
  return { ...placed, without: words.body, key: at.key, attempt: at.attempt, revision: at.revision };
}

/**
 * A turn's words and lines without the offer, or null when it carries none: what goes when the words
 * leave for another channel or address than the one the offer was claimed for, which it does not
 * reach, so the record says no offer went there and a later reply to that address makes it.
 */
export function withoutReminderOffer(turn: {
  body: string;
  lines: readonly SendLine[];
}): { body: string; lines: SendLine[] } | null {
  if (!turn.lines.some((line) => line.kind === REMINDER_OPT_OUT_LINE_KIND)) return null;
  const lines = turn.lines.filter((line) => line.kind !== REMINDER_OPT_OUT_LINE_KIND);
  for (const joint of ['\n\n', '\n', '']) {
    const at = turn.body.lastIndexOf(`${joint}${REMINDER_OPT_OUT_LINE}`);
    if (at >= 0)
      return {
        body: turn.body.slice(0, at) + turn.body.slice(at + joint.length + REMINDER_OPT_OUT_LINE.length),
        lines,
      };
  }
  return { body: turn.body, lines };
}
