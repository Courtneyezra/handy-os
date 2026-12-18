/** A handyman's record as Ben reads it: his trades, his base, his sign-in. */
import {
  INSURANCE_WARNING_DAYS,
  type DeskHandyman,
  type HandymanInviteChannel,
  type HandymanProfileGap,
  type HandymanQuoteView,
  type VisitReason,
} from '@handy-os/contracts';

/** The trades Handy matches on (`HANDYMAN_SKILLS`), in Ben's words. */
const TRADE_WORDS: Readonly<Record<string, string>> = {
  general_fixing: 'General fixing',
  flat_pack: 'Flat-pack and kit assembly',
  tv_mounting: 'TV mounting',
  carpentry: 'Carpentry and panelling',
  plumbing: 'Plumbing',
  electrical: 'Electrical',
  painting: 'Painting and decorating',
  tiling: 'Tiling',
  plastering: 'Plastering',
  lock_change: 'Lock changes',
  guttering: 'Guttering',
  pressure_washing: 'Pressure washing',
  fencing: 'Fencing',
  garden_maintenance: 'Garden maintenance',
  bathroom_fitting: 'Bathroom fitting',
  kitchen_fitting: 'Kitchen fitting',
  door_fitting: 'Door fitting',
  flooring: 'Flooring',
  curtain_blinds: 'Curtains and blinds',
  silicone_sealant: 'Silicone and sealant',
  shelving: 'Shelving',
  furniture_repair: 'Furniture repair',
  waste_removal: 'Waste removal',
  windows: 'Windows',
  appliances: 'Appliances, no gas',
  paving_decking: 'Paving and decking',
  garden_buildings: 'Sheds and garden buildings',
  other: 'Unplaced work',
};

/** A trade in words; one the list does not name, from its key. */
export function tradeWords(skill: string): string {
  const named = TRADE_WORDS[skill];
  if (named) return named;
  const plain = skill.replace(/_/g, ' ');
  return plain.charAt(0).toUpperCase() + plain.slice(1);
}

export const tradesWords = (skills: readonly string[]): string => skills.map(tradeWords).join(', ');

/** A day as Ben reads it in the UK: "Wednesday 14 October". */
export const dayWords = (at: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  })
    .format(new Date(at))
    .replace(',', '');

export function loginWords(login: DeskHandyman['login']): string {
  switch (login.state) {
    case 'signed_in':
      return 'Signed in';
    case 'invited':
      return login.expiresAt ? `Invited, until ${dayWords(login.expiresAt)}` : 'Invited';
    case 'expired':
      return 'Invitation expired';
    default:
      return 'Not invited';
  }
}

export function baseWords(person: Pick<DeskHandyman, 'basePostcode' | 'radiusMiles'>): string {
  const radius = person.radiusMiles === null ? '' : `, works up to ${person.radiusMiles} miles from it`;
  return `Base ${person.basePostcode ?? 'not given'}${radius}`;
}

export const CHANNEL_WORDS: Record<HandymanInviteChannel, string> = {
  sms: 'text message',
  whatsapp: 'WhatsApp',
};

/** Why an invitation did not leave, in Ben's words; the gate's own word when it is not one of these. */
const NOT_SENT_WORDS: Readonly<Record<string, string>> = {
  window_shut:
    'WhatsApp only carries an approved message to someone who has not written to the business. Send it by text instead',
  no_app_origin: "the app's web address is not set, so there is no link to send",
  no_address: 'he has no mobile on record',
  no_sender_identity: 'the business has no number to send it from',
  providers_unconfigured: 'messaging is not set up',
  opted_out: 'he has asked not to be messaged',
  not_permitted: 'the message was not allowed on that channel',
  no_party: 'Handy no longer holds him',
  failed: 'the provider did not deliver it',
  unknown: 'the provider has not said whether it went',
};

export const notSentWords = (reason: string | null): string =>
  (reason && NOT_SENT_WORDS[reason]) ?? 'the message could not go';

/** Why a handyman must see a job before he quotes it, as he picks it and as Ben reads it. */
export const VISIT_WHY_WORDS: Readonly<Record<VisitReason, string>> = {
  extent_unknown: "Can't tell how big the job is",
  access_unknown: "Can't tell how to get at it",
  needs_measuring: 'It needs measuring',
  safety_or_structure: 'It could be structural or unsafe',
  other: 'Something else',
};

type CustomerVersion = NonNullable<HandymanQuoteView['customerVersion']>;

/** How much the customer's quote says, as he reads it: the version she gets, in plain words. */
export const CUSTOMER_VERSION_WORDS: Readonly<Record<CustomerVersion['detail'], string>> = {
  concise: 'The short version',
  standard: 'The standard version',
  detailed: 'The detailed version',
};

/** What her quote leads with. How it is set out, never why. */
export const CUSTOMER_LEAD_WORDS: Readonly<Record<CustomerVersion['leadWith'], string>> = {
  standard: 'Set out the usual way.',
  scope_certainty: 'Leads with exactly what is covered.',
  timing: 'Leads with when it can be done.',
  inclusions: 'Leads with what is included.',
};

/** What a profile still lacks, in Ben's plain words. */
const GAP_WORDS: Readonly<Record<HandymanProfileGap, string>> = {
  photo: 'photo',
  intro: 'intro',
  working_week: 'confirmed working week',
  sign_in: 'sign-in',
  masked_number: 'masked number',
  tax_profile: 'tax paperwork',
  cis: 'HMRC verification',
  payout_recipient: 'bank payee',
  abilities: 'answers to What I can do',
};

export const gapWords = (gaps: readonly HandymanProfileGap[]): string =>
  gaps.map((gap) => GAP_WORDS[gap]).join(', ');

/** A day with its year, as Ben reads a date that may be far off: "1 November 2027". */
export const dateWords = (day: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(`${day}T00:00:00Z`));

/** The day in the UK, as the API spells one: 2026-10-06. */
export const ukDay = (now: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(now);

/**
 * Where a handyman stands with being shown jobs, by the rule the picks follow: approved by Ben, and
 * insured until a day that has not passed. `daysLeft` counts from today in the UK; 0 is the last day.
 */
export interface JobsStanding {
  approved: boolean;
  insurance: 'none' | 'expired' | 'expiring' | 'current';
  daysLeft: number | null;
  /** He is shown jobs today. */
  shown: boolean;
}

export function jobsStanding(
  person: Pick<DeskHandyman, 'approvedAt' | 'insuredUntil'>,
  now: Date,
): JobsStanding {
  const approved = person.approvedAt !== null && Date.parse(person.approvedAt) <= now.getTime();
  const daysLeft =
    person.insuredUntil === null
      ? null
      : Math.round((Date.parse(person.insuredUntil) - Date.parse(ukDay(now))) / 86_400_000);
  const insurance =
    daysLeft === null
      ? 'none'
      : daysLeft < 0
        ? 'expired'
        : daysLeft <= INSURANCE_WARNING_DAYS
          ? 'expiring'
          : 'current';
  return {
    approved,
    insurance,
    daysLeft,
    shown: approved && (insurance === 'expiring' || insurance === 'current'),
  };
}

const daysLeftWords = (days: number): string =>
  days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`;

/** His standing in a word or two each: what stops him being shown jobs, or that nothing does. */
export function jobsStandingLabels(standing: JobsStanding): string[] {
  const labels: string[] = [];
  if (!standing.approved) labels.push('Not approved');
  if (standing.insurance === 'none') labels.push('No insurance date');
  if (standing.insurance === 'expired') labels.push('Insurance expired');
  if (standing.insurance === 'expiring')
    labels.push(`Insurance runs out ${daysLeftWords(standing.daysLeft ?? 0)}`);
  return labels.length ? labels : ['Can take jobs'];
}

/** What his standing means for him, in a sentence or two: the outcome first. */
export function jobsStandingWords(
  person: Pick<DeskHandyman, 'insuredUntil'>,
  standing: JobsStanding,
): string {
  const until = person.insuredUntil ? dateWords(person.insuredUntil) : '';
  if (!standing.approved)
    return standing.insurance === 'none'
      ? 'He is not shown any jobs until he is approved and has an insurance date.'
      : standing.insurance === 'expired'
        ? `He is not shown any jobs until he is approved and his insurance is renewed. It ran out on ${until}.`
        : 'He is not shown any jobs until he is approved.';
  switch (standing.insurance) {
    case 'none':
      return 'He is approved, but he is not shown any jobs until he has an insurance date.';
    case 'expired':
      return `He is not shown any jobs: his insurance ran out on ${until}. Give the new date once he has renewed it.`;
    case 'expiring':
      return `He is shown jobs for now. His insurance runs out on ${until}, ${daysLeftWords(standing.daysLeft ?? 0)}. After that he is shown none until you give a new date.`;
    default:
      return `He is shown jobs that fit his trades and area. Insured until ${until}.`;
  }
}
