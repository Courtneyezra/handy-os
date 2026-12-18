/**
 * What a sent message is, read off its words: the shapes the bench's checks (tools/conversations) and
 * the nightly count over real chats (`desk-score.ts`) both read, so each fact has one owner.
 */
import { QUOTE_CALL_LINE, QUOTE_DAY_OPEN_WORDS, QUOTE_NO_DAY_NOTICE_WORDS } from '@handy-os/contracts';
import {
  CALL_HOLDING_LINE,
  CALL_UNCONNECTED_LINE,
  EMERGENCY_HOLDING_LINE,
  EMERGENCY_UNBRIDGED_LINE,
} from '@handy-os/desk';
import { quoteFallbackWords } from '@handy-os/quoting';

/** Lower-case words on one line, to compare what was sent with what an approved entry says. */
export const squeezed = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * The fixed quote message the desk falls back to when the writer's own words fail their checks
 * (`quoteFallbackWords`), read by its shape: the name and the link are the customer's own.
 * These stand in for them, chosen not to occur in the fixed wording.
 */
const NAME_MARK = 'QZNAMEQZ';
const LINK_MARK = 'QZLINKQZ';
const FALLBACK_SHAPES: RegExp[] = (() => {
  const escape = (part: string) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const shapes: RegExp[] = [];
  for (const greeted of [true, false])
    for (const spoke of [true, false])
      for (const callLine of [QUOTE_CALL_LINE, null])
        for (const firstName of [NAME_MARK, null]) {
          const words = quoteFallbackWords({ firstName, link: LINK_MARK, callLine, spoke, greeted });
          const source = words
            .split(new RegExp(`(${NAME_MARK}|${LINK_MARK})`))
            .map((part) => (part === NAME_MARK ? '[^\\n]+?' : part === LINK_MARK ? '\\S+' : escape(part)))
            .join('');
          shapes.push(new RegExp(`^${source}$`));
        }
  return shapes;
})();
export const isQuoteFallback = (body: string): boolean => {
  const text = body.trim();
  return FALLBACK_SHAPES.some((shape) => shape.test(text));
};

export const NO_DETAIL = /we don[’']t have that detail to hand/i;
/** The two availability notices a quote's page earns when it has no day (or one opens). */
export const availabilityNotice = (body: string): 'no_day' | 'day_open' | null =>
  body.includes(QUOTE_NO_DAY_NOTICE_WORDS)
    ? 'no_day'
    : body.startsWith(QUOTE_DAY_OPEN_WORDS.replace(/\{\{1\}\}.*$/, ''))
      ? 'day_open'
      : null;

export const HOLDING_LINES = [CALL_HOLDING_LINE, EMERGENCY_HOLDING_LINE];
export const PLAIN_MISSED_LINES = [CALL_UNCONNECTED_LINE, EMERGENCY_UNBRIDGED_LINE];
