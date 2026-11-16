/** A handyman's record as Ben reads it: his trades, his base, his sign-in. */
import type {
  DeskHandyman,
  HandymanInviteChannel,
  HandymanProfileGap,
  HandymanQuoteView,
  VisitReason,
} from '@handy-os/contracts';

/** The trades Handy matches on (`HANDYMAN_SKILLS`), in Ben's words. */
const TRADE_WORDS: Readonly<Record<string, string>> = {
  general_fixing: 'General fixing',
  flat_pack: 'Flat-pack assembly',
  tv_mounting: 'TV mounting',
  carpentry: 'Carpentry',
  plumbing: 'Plumbing',
  electrical: 'Electrical',
  painting: 'Painting',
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
  other: 'Other jobs',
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
  working_week: 'working week',
  sign_in: 'sign-in',
  masked_number: 'masked number',
  tax_profile: 'tax paperwork',
  cis: 'HMRC verification',
  payout_recipient: 'bank payee',
};

export const gapWords = (gaps: readonly HandymanProfileGap[]): string =>
  gaps.map((gap) => GAP_WORDS[gap]).join(', ');
