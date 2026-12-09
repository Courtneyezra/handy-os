import {
  HOME_VISIT_BOOKED_WORDS,
  HOME_VISIT_REPORT_WORDS,
  LANDLORD_BOOKED_PAID_TEMPLATE,
  LANDLORD_BOOKED_PAID_WORDS,
  LANDLORD_BOOKED_TEMPLATE,
  LANDLORD_BOOKED_WORDS,
  LANDLORD_EMERGENCY_TEMPLATE,
  LANDLORD_EMERGENCY_WORDS,
  LANDLORD_FINISHED_TEMPLATE,
  LANDLORD_FINISHED_WORDS,
  LANDLORD_HOME_CHECK_BOOKED_TEMPLATE,
  LANDLORD_HOME_CHECK_REPORT_TEMPLATE,
  LANDLORD_PLAN_TEMPLATES,
  LANDLORD_PLAN_WORDS,
  LANDLORD_REMINDER_TEMPLATE,
  LANDLORD_REMINDER_WORDS,
  LANDLORD_VISIT_DAY_TEMPLATE,
  LANDLORD_VISIT_WORDS,
  LANDLORD_PLAN_NOTICES,
} from '@handy-os/contracts';
import { SMS_SLOT_MAX } from './sms-policy';

/**
 * The notices a landlord is told of, each with its fixed words and the utility template that carries
 * them to a number proven on WhatsApp once its window has shut. `slots` names, for each of the
 * template's variables, the slot of the words it is filled from; `token` takes the last part of a
 * link, which the template's button puts back.
 */
interface LandlordNotice {
  words: string;
  template: string;
  slots: Readonly<Record<string, string | { from: string; token: true }>>;
}

const planNotice = (notice: (typeof LANDLORD_PLAN_NOTICES)[number]): LandlordNotice => ({
  words: LANDLORD_PLAN_WORDS[notice],
  template: LANDLORD_PLAN_TEMPLATES[notice],
  // The day the new terms start is the third slot of its words; every other notice takes only the name.
  slots: notice === 'terms_change' ? { '1': '1', '2': '3' } : { '1': '1' },
});

export const LANDLORD_NOTICES: readonly LandlordNotice[] = [
  {
    words: LANDLORD_BOOKED_WORDS,
    template: LANDLORD_BOOKED_TEMPLATE,
    slots: { '1': '1', '2': '3', '3': { from: '2', token: true } },
  },
  { words: LANDLORD_BOOKED_PAID_WORDS, template: LANDLORD_BOOKED_PAID_TEMPLATE, slots: {} },
  { words: LANDLORD_VISIT_WORDS, template: LANDLORD_VISIT_DAY_TEMPLATE, slots: { '1': '1', '2': '2' } },
  {
    words: LANDLORD_FINISHED_WORDS,
    template: LANDLORD_FINISHED_TEMPLATE,
    slots: { '1': '1', '2': { from: '2', token: true } },
  },
  {
    words: LANDLORD_REMINDER_WORDS,
    template: LANDLORD_REMINDER_TEMPLATE,
    slots: { '1': '1', '2': { from: '2', token: true } },
  },
  { words: LANDLORD_EMERGENCY_WORDS, template: LANDLORD_EMERGENCY_TEMPLATE, slots: { '1': '1', '2': '2' } },
  {
    words: HOME_VISIT_BOOKED_WORDS,
    template: LANDLORD_HOME_CHECK_BOOKED_TEMPLATE,
    slots: { '1': '1', '2': '2', '3': '3', '4': '4' },
  },
  {
    words: HOME_VISIT_REPORT_WORDS,
    template: LANDLORD_HOME_CHECK_REPORT_TEMPLATE,
    slots: { '1': '1', '2': '2', '3': { from: '3', token: true } },
  },
  ...LANDLORD_PLAN_NOTICES.map(planNotice),
];

const patternOf = (words: string) => {
  const order: string[] = [];
  const source = words
    .split(/(\{\{\d+\}\})/)
    .map((part) => {
      const slot = /^\{\{(\d+)\}\}$/.exec(part);
      if (!slot) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      order.push(slot[1]!);
      return `([^\\n]{1,${SMS_SLOT_MAX}}?)`;
    })
    .join('');
  return { regex: new RegExp(`^${source}$`), order };
};

const PATTERNS = LANDLORD_NOTICES.map((notice) => ({ notice, ...patternOf(notice.words) }));

/** Whether these are a landlord notice's fixed words, filled. */
export const isLandlordNotice = (body: string): boolean => PATTERNS.some((p) => p.regex.test(body));

/** The template that carries a landlord notice's filled words, with its variables, or null. */
export function landlordNoticeTemplate(
  body: string,
): { id: string; variables: Record<string, string> } | null {
  for (const { notice, regex, order } of PATTERNS) {
    const found = regex.exec(body);
    if (!found) continue;
    const said = new Map(order.map((slot, i) => [slot, found[i + 1]!]));
    const variables: Record<string, string> = {};
    for (const [slot, source] of Object.entries(notice.slots)) {
      const value = said.get(typeof source === 'string' ? source : source.from) ?? '';
      variables[slot] = typeof source === 'string' ? value : decodeURIComponent(value.split('/').pop() ?? '');
    }
    return { id: notice.template, variables };
  }
  return null;
}
