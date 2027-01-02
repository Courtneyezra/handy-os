/**
 * The operator program's commands: what a person with the server's shell does to a deployed business
 * that no screen does (the go-live checklist's gaps G1 to G4).
 *
 *   staff-add              the first owner and operator: a party, its role, its Clerk login
 *   handyman-add           a handyman as Ben's desk adds one, with his invitation printed as a link
 *   feed-backfill          queue every quoted job that has no post for the handymen's Feed
 *   feed-list              read-only: the Feed's live posts, for writing comments that fit them
 *   review-ask-report      read-only: the review link, the ask's autonomy level and how many asks went lately
 *   feed-seed              comments and reactions on posts, under invented tradesmen's names
 *   feed-tidy              put right the job posts made before today's rules: empty ones down, titles and estimates set
 *   feed-import            past jobs from a prepared list, with their media, into the handymen's Feed
 *   lines-refile           file the old app's moved-over quote lines to a category and sub-categories by their words
 *   visit-move             a paid visit to a chosen day and a named handyman, as already accepted
 *   offline-job            a job taken outside the app, booked for a handyman with no quote
 *   balance-present        present a job's balance on a staff member's word that the work is done
 *   invoice-line-remove    take one line off a job's invoice before its balance is presented
 *   invoice-line-add       add one line of work to a job's invoice before its balance is presented
 *   job-refund             refund money a job received, through the payment provider and the ledger
 *   job-cancel             the desk's cancel: the job off, its day freed, both told, its money refunded
 *   invoice-void           void an unpaid balance carried over from the old app
 *   setting-set            one of the settings in operator-settings.ts, through its owner's setter
 *   vat-registration       the business's VAT number, or that it is not registered
 *   legal-entity           the registered name behind the trading name, for invoices and the privacy notice
 *   sender-retire          retire the business's sender on a channel, so bootstrap can register another
 *   attribution-preflight  the cutover's read-only list of inbound turns with no trustworthy job
 *
 * Every command names the business it means (`--business`), and it must be the one this environment
 * is configured for. A command that writes prints what it would change and changes nothing until it
 * is run again with `--confirm`: the preview runs the same services in a transaction that is rolled
 * back, so what it prints is what the confirmed run does. `lines-refile` is the exception: its preview
 * reads the lines with the quote model, writes no row, and saves its decisions to a new file that the
 * confirmed run applies. Nothing here writes a row itself; each
 * change goes through the service that owns it, with its event.
 *
 * Whoever runs this is not signed in, so every change is recorded as `system:operator-tool`, never as
 * a person. The money commands are the exception: each carries out a named staff member's
 * decision (`--by`), who must be able to make it on the desk (`approvals.decide`), and is recorded
 * under that person, through the same services the desk uses. A refund or cancel also names who ran
 * the program (`--ran-by`), since nobody at the shell is signed in, and `job.money_fix_run` records
 * both before the provider is asked. Those that ask the payment provider or
 * send a message preview by reading, or by a rehearsal that takes the provider's answer as given,
 * since a provider call cannot be rolled back.
 *
 * Proved by operator.test.ts, visit-move and offline-job by job-move.test.ts, and the money commands by
 * operator-money.test.ts.
 */
import { fileLine, type ModelClient } from '@handy-os/agents';
import {
  DIARY_SLOTS,
  FEED_REACTIONS,
  REFUND_REASONS,
  partyActor,
  quotePagePath,
  refundAssignee,
  type RefundReason,
  LINE_KINDS,
  HANDYMAN_SKILLS,
  HandymanDetails,
  SENDER_CHANNELS,
  isUuid,
  isProfileReviewUrl,
  reviewUrlForPlace,
  JOB_CATEGORIES,
  JOB_SUBCATEGORIES,
  joinPath,
  systemActor,
  type DiarySlot,
  type LineCategory,
  type LineKind,
  type ProductionConfig,
  type Role,
  type SenderChannel,
} from '@handy-os/contracts';
import { retireSenderIdentity, senderIdentityFor, type GateDeps } from '@handy-os/comms';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import {
  autonomyLevel,
  completionHolds,
  fullPostcodeIn,
  openException,
  readRefundLimit,
  refundedOnJob,
  unresolvedAttributionPreflight,
} from '@handy-os/desk';
import { parseTypedAddress, type TypedAddress } from '@handy-os/domain';
import {
  assignRole,
  can,
  type Principal,
  createParty,
  linkLogin,
  loadPrincipal,
  parsePhone,
  resolveLogin,
} from '@handy-os/identity';
import {
  LEGAL_ENTITY_MAX_LENGTH,
  MoneyRuleError,
  MoneySettingError,
  WORK_LINE_CATEGORIES,
  addInvoiceLine,
  assertRefundable,
  balanceInvoice,
  balanceToPresent,
  completeJob,
  formatPounds,
  liveInvoiceId,
  loadVatAccounting,
  paidAndNotRefunded,
  removeInvoiceLine,
  sendBalanceNotices,
  setLegalEntity,
  setVatRegistration,
  voidOpeningInvoice,
  type BalanceInvoiceView,
  type InvoicePdfDelivery,
  type PaymentProvider,
  type ProviderStatus,
} from '@handy-os/money';
import { and, eq, gte, inArray, lt, isNull, ne, sql } from 'drizzle-orm';
import type { ObjectStore } from '@handy-os/money';
import {
  FeedError,
  JobCancelRefusedError,
  REVIEW_URL_SETTING,
  readGooglePlaceId,
  OperatorPlacementError,
  addFeedComment,
  cancelJob,
  importPastJob,
  placeVisit,
  quotedLinesOf,
  recordOfflineJob,
  setFeedReaction,
  tidyJobPost,
  type PastJob,
  type PlacementRefusal,
} from '@handy-os/orchestration';
import {
  acceptedPriceOf,
  findQuoteLinkForJob,
  importedLinesToRefile,
  loadQuoteVersion,
  refileImportedLine,
} from '@handy-os/quoting';
import { PlacementRefusedError, isDay, loadJobBooking } from '@handy-os/scheduling';
import { z } from 'zod';
import { DeskActionError, raiseJobRefund, refundThroughProvider } from './actions/exceptions';
import { JobCancelError, cancelDeskJob } from './actions/job-cancel';
import { HandymanRefusedError, addHandymanForOperator } from './handymen';
import { OperatorRefusal } from './operator-refusal';
import { OPERATOR_SETTINGS, settingChange, type SettingChange } from './operator-settings';

export { OperatorRefusal };

export const OPERATOR_ACTOR = systemActor('operator-tool');

/** The roles this program gives: the founder and the desk. A handyman is added on the desk, by Ben. */
export const OPERATOR_ROLES = ['owner', 'operator'] as const satisfies readonly Role[];
type OperatorRole = (typeof OPERATOR_ROLES)[number];

/** The preflight found inbound turns that still need a person: distinct from a failure (1) and a refusal (2). */
export const EXIT_UNRESOLVED = 3;

export const USAGE = `usage: node dist/operator.js <command> --business <HANDY_BUSINESS_ID> [options]

A command that writes prints what it would change and changes nothing until it is given --confirm.

  staff-add --name <name> --role <${OPERATOR_ROLES.join('|')}> --clerk-user <user_...> [--confirm]
      Create a staff party with that role and link the Clerk user to it.
  handyman-add --name <name> --mobile <number> --base <postcode> --skills <a,b> --radius <miles> [--email <address>] [--confirm]
      Add a handyman as the desk does and print his invitation link. Nothing is sent to him, and he
      is offered no work until he sets his working days. The skills: ${HANDYMAN_SKILLS.join(', ')}
      A quote for windows, appliances, paving and decking, or garden buildings is also offered to a
      handyman with the old Other skill until he answers for each of those trades.
  feed-backfill [--confirm]
      Queue every job that has a quote and no post for the handymen's Feed, as a new quote queues
      one. The worker posts them; a job whose customer was erased is left out.
  feed-list
      Read-only. List the Feed's live posts as JSON: id, kind, title, parts and how many comments.
  review-ask-report [--until <YYYY-MM-DD>] [--google-new-reviews <n>] [--google-total <n>]
      Read-only. Print as JSON the saved review link and whether it is recognized as the business's
      Google write-a-review address (once its place id is set), the ask for a review's autonomy level,
      and the check-ins and asks inside one fixed 60-day interval ending at the start of --until (UTC;
      today when omitted), with the interval's dates. --google-new-reviews is the number of reviews the
      profile dated inside that same interval, read by hand; with it the report sets the new reviews
      beside the asks as two counts over the same days, never as attribution. --google-total is the
      profile's lifetime total, printed apart from both. Changes nothing, and never moves the level.
  feed-seed --file <file> [--confirm]
      Add comments and reactions to posts from a JSON file, under the invented tradesmen it names.
      Each is made once, as a person with no role, no login and no time on any post. A comment
      already on its post word for word is not added again.
  feed-tidy [--confirm]
      Put right the Feed's job posts: take down one whose job has no line to time, retitle one whose
      title says nothing, and add Handy's estimate to each part.
  feed-import --manifest <file> [--confirm]
      Bring past jobs into the Feed from a prepared JSON list: for each, its reference, title, parts,
      postcode district, date and media links. Each is imported once by its reference; an item none
      of whose media can be fetched is left out and named.
  lines-refile --decisions <file> [--limit <n>] [--confirm]
      Read each moved-over quote line still filed Other with the quote model and file it to one
      category and every sub-category its words name, across trades. No price, time or material
      changes; each line gets one event, and a line is filed once. Gas work is listed and left as it
      is, and a line the model could not read is left for the next preview (the run then exits 1).
      The preview costs model use, changes nothing, and saves what it decided to the file; the
      confirmed run applies exactly that file and calls no model. --limit reads only the first n.
  setting-set --key <key> --value <value> [--confirm]
      Write one setting through its owner's checked setter. The keys:
${OPERATOR_SETTINGS.map((entry) => `        ${entry.key}  (${entry.kind}) ${entry.about}`).join('\n')}
  vat-registration (--number <VAT number> | --not-registered) [--confirm]
      Record the business's VAT registration, or that it has none.
  legal-entity (--name <registered name> | --clear) [--confirm]
      Record the business's legal entity: the name its invoices, statements and privacy notice give
      behind the trading name. --clear removes it.
  sender-retire --channels <${SENDER_CHANNELS.join(',')}> [--confirm]
      Retire the business's sender on each channel named, so bootstrap registers the configured one.
  attribution-preflight
      Read-only. List inbound turns with no trustworthy job, as JSON. Exits ${EXIT_UNRESOLVED} when there are any.
  visit-move --job <job id> --handyman <party id> --day <YYYY-MM-DD> [--slot <${DIARY_SLOTS.join('|')}>] [--tell-customer] [--confirm]
      Move a paid visit to that day, today and beside a full-day job included, and give it to the
      handyman as already accepted. The diary is not asked whether it fits. The customer is told
      nothing unless --tell-customer is given (a new handyman's name, or the confirmation of a day
      booked here); the usual day-before reminder still goes.
  offline-job --handyman <party id> --customer <name> --address "<street, town, postcode>"
      --work <words> --day <YYYY-MM-DD> --slot <${DIARY_SLOTS.join('|')}> --minutes <n> [--phone <number>] [--confirm]
      Record a job agreed outside the app as booked for the handyman. No quote, price or invoice, and
      nothing is sent to the customer: the phone is kept as an access note only.

The money commands carry out the decision of the staff member named by --by (their party id), who
must be able to make it on the desk; each change is recorded under them. A preview asks the payment
provider nothing and sends nothing. job-refund and job-cancel also name, with --ran-by, the staff
member running this program (or whose sign-in opened the shell); the confirmed run records that the
program made the change, who decided it and who ran it, before the payment provider is asked.

  balance-present --job <job id> --by <party id> [--confirm]
      Present the balance of a job whose handyman and customer never confirmed it finished, on the
      named person's word that the work is done: the job moves to done, the payment provider is asked
      for the balance, and the invoice goes to the customer as a finished job's does.
  invoice-line-remove --job <job id> --line <n> --amount <pounds> --by <party id>
      [--confirm --total-before <pounds>]
      Take line n (as its preview lists them) off the job's invoice before its balance is presented.
      --amount is what that line charges, as a check that it is the line meant. The confirmed run
      names the total the preview printed, so running it again takes nothing else off.
  invoice-line-add --job <job id> --category <category> --kind <labour|materials> --amount <pounds>
      --by <party id> [--confirm --total-before <pounds>]
      Add a line of work the customer agreed to (a second visit, say) to the job's invoice before its
      balance is presented, at the invoice's own VAT rate. Nothing is sent: the customer sees it on
      the balance invoice. The confirmed run names the total the preview printed, so running it again
      adds nothing. The categories: ${WORK_LINE_CATEGORIES.join(', ')}
  job-refund --job <job id> --amount <pounds> --reason <${REFUND_REASONS.join('|')}> --by <party id>
      --ran-by <party id> [--confirm --refunded-before <pounds>]
      Give back money the job received: the payment provider is asked, and only what it confirms is
      posted to the ledger. One it does not confirm stays on Ben's list as a refund card. The confirmed
      run names what the preview printed as refunded before, so running it again refunds nothing twice.
  job-cancel --job <job id> --by <party id> --ran-by <party id> [--confirm]
      Cancel a job before its work starts, as the desk does: its day and handyman are released and
      both told, the customer is told, and what they paid is refunded through the payment provider.
  invoice-void --invoice <invoice id> --by <party id> [--confirm]
      Void an unpaid balance carried over from the old app, with nothing paid against it: its pay
      link, if one was sent, is withdrawn at the payment provider first, then nobody owes it any more
      and its opening entry is reversed.`;

export type OperatorRequest = { businessId: string } & (
  | { command: 'staff-add'; name: string; role: OperatorRole; clerkUser: string; confirm: boolean }
  | { command: 'handyman-add'; details: HandymanDetails; confirm: boolean }
  | { command: 'feed-backfill'; confirm: boolean }
  | { command: 'feed-list' }
  | {
      command: 'review-ask-report';
      until: Date | null;
      googleNewReviews: number | null;
      googleTotal: number | null;
    }
  | { command: 'feed-seed'; file: string; confirm: boolean }
  | { command: 'feed-tidy'; confirm: boolean }
  | { command: 'feed-import'; manifest: string; confirm: boolean }
  | { command: 'lines-refile'; decisions: string; limit: number | null; confirm: boolean }
  | { command: 'setting-set'; change: SettingChange; confirm: boolean }
  | { command: 'vat-registration'; vatNumber: string | null; confirm: boolean }
  | { command: 'legal-entity'; legalEntity: string | null; confirm: boolean }
  | { command: 'sender-retire'; channels: SenderChannel[]; confirm: boolean }
  | { command: 'attribution-preflight' }
  | {
      command: 'visit-move';
      jobId: string;
      handyman: string;
      day: string;
      slot: DiarySlot | null;
      tellCustomer: boolean;
      confirm: boolean;
    }
  | {
      command: 'offline-job';
      handyman: string;
      customer: string;
      address: TypedAddress;
      work: string;
      day: string;
      slot: DiarySlot;
      minutes: number;
      phone: string | null;
      confirm: boolean;
    }
  | { command: 'balance-present'; jobId: string; by: string; confirm: boolean }
  | {
      command: 'invoice-line-remove';
      jobId: string;
      /** From 1, as the invoice's lines are listed. */
      line: number;
      amountPence: number;
      /** The invoice's total as the preview showed it: a confirmed run must match it. */
      totalBeforePence: number | null;
      by: string;
      confirm: boolean;
    }
  | {
      command: 'invoice-line-add';
      jobId: string;
      category: LineCategory;
      kind: Exclude<LineKind, 'fee'>;
      amountPence: number;
      /** The invoice's total as the preview showed it: a confirmed run must match it. */
      totalBeforePence: number | null;
      by: string;
      confirm: boolean;
    }
  | {
      command: 'job-refund';
      jobId: string;
      amountPence: number;
      reason: RefundReason;
      /** What the preview showed as refunded on the job already: a confirmed run must match it. */
      refundedBeforePence: number | null;
      by: string;
      /** The staff member running the program, who is not signed in to it. */
      ranBy: string;
      confirm: boolean;
    }
  | { command: 'job-cancel'; jobId: string; by: string; ranBy: string; confirm: boolean }
  | { command: 'invoice-void'; invoiceId: string; by: string; confirm: boolean }
);

/** Each command's options: the ones that take a value, and the ones that are a bare switch. */
const OPTIONS = {
  'staff-add': { values: ['--name', '--role', '--clerk-user'], switches: ['--confirm'] },
  'handyman-add': {
    values: ['--name', '--mobile', '--base', '--skills', '--radius', '--email'],
    switches: ['--confirm'],
  },
  'feed-backfill': { values: [], switches: ['--confirm'] },
  'feed-list': { values: [], switches: [] },
  'review-ask-report': { values: ['--until', '--google-new-reviews', '--google-total'], switches: [] },
  'feed-seed': { values: ['--file'], switches: ['--confirm'] },
  'feed-tidy': { values: [], switches: ['--confirm'] },
  'feed-import': { values: ['--manifest'], switches: ['--confirm'] },
  'lines-refile': { values: ['--decisions', '--limit'], switches: ['--confirm'] },
  'setting-set': { values: ['--key', '--value'], switches: ['--confirm'] },
  'vat-registration': { values: ['--number'], switches: ['--not-registered', '--confirm'] },
  'legal-entity': { values: ['--name'], switches: ['--clear', '--confirm'] },
  'sender-retire': { values: ['--channels'], switches: ['--confirm'] },
  'attribution-preflight': { values: [], switches: [] },
  'visit-move': {
    values: ['--job', '--handyman', '--day', '--slot'],
    switches: ['--tell-customer', '--confirm'],
  },
  'offline-job': {
    values: ['--handyman', '--customer', '--address', '--work', '--day', '--slot', '--minutes', '--phone'],
    switches: ['--confirm'],
  },
  'balance-present': { values: ['--job', '--by'], switches: ['--confirm'] },
  'invoice-line-remove': {
    values: ['--job', '--line', '--amount', '--total-before', '--by'],
    switches: ['--confirm'],
  },
  'invoice-line-add': {
    values: ['--job', '--category', '--kind', '--amount', '--total-before', '--by'],
    switches: ['--confirm'],
  },
  'job-refund': {
    values: ['--job', '--amount', '--reason', '--refunded-before', '--by', '--ran-by'],
    switches: ['--confirm'],
  },
  'job-cancel': { values: ['--job', '--by', '--ran-by'], switches: ['--confirm'] },
  'invoice-void': { values: ['--invoice', '--by'], switches: ['--confirm'] },
} as const satisfies Record<string, { values: readonly string[]; switches: readonly string[] }>;
type Command = keyof typeof OPTIONS;

const CLERK_USER = /^user_[A-Za-z0-9_]{1,64}$/;
/** A UK VAT registration number: nine digits, or twelve for a branch, after an optional GB. */
const VAT_NUMBER = /^(?:GB)?(\d{9}(?:\d{3})?)$/;
/** Pounds as typed: whole, or with exactly two places of pence, and no pound sign. */
const POUNDS = /^(\d{1,7})(?:\.(\d{2}))?$/;

/**
 * Read the arguments into a request, or refuse. Nothing is defaulted: a command with an option
 * missing, repeated or unknown is refused before anything is read or opened.
 */
export function parseOperatorArgs(args: readonly string[]): OperatorRequest {
  const [command, ...rest] = args;
  if (!command) throw new OperatorRefusal(`no command given\n${USAGE}`);
  if (!Object.hasOwn(OPTIONS, command))
    throw new OperatorRefusal(`${JSON.stringify(command)} is not a command\n${USAGE}`);
  const options = OPTIONS[command as Command];
  const values: readonly string[] = ['--business', ...options.values];
  const switches: readonly string[] = options.switches;
  const given = new Map<string, string>();
  for (let i = 0; i < rest.length; i++) {
    const option = rest[i]!;
    if (given.has(option)) throw new OperatorRefusal(`${option} is given twice`);
    if (switches.includes(option)) given.set(option, 'true');
    else if (values.includes(option)) {
      const value = rest[++i];
      if (value === undefined || value.startsWith('--')) throw new OperatorRefusal(`${option} needs a value`);
      given.set(option, value);
    } else throw new OperatorRefusal(`${JSON.stringify(option)} is not an option of ${command}`);
  }
  const need = (option: string): string => {
    const value = given.get(option);
    if (value === undefined) throw new OperatorRefusal(`${command} needs ${option}`);
    return value;
  };
  const businessId = need('--business');
  if (!isUuid(businessId)) throw new OperatorRefusal('--business must be the business id, a uuid');
  const confirm = given.has('--confirm');
  const id = (option: string): string => {
    const value = need(option);
    if (!isUuid(value)) throw new OperatorRefusal(`${option} must be a uuid`);
    return value;
  };
  const day = (): string => {
    const value = need('--day');
    if (!isDay(value)) throw new OperatorRefusal('--day must be a date, YYYY-MM-DD');
    return value;
  };
  const slot = (value: string): DiarySlot => {
    if (!(DIARY_SLOTS as readonly string[]).includes(value))
      throw new OperatorRefusal(`--slot must be ${DIARY_SLOTS.join(', ')}`);
    return value as DiarySlot;
  };
  const pounds = (option: string, least = 1): number => {
    const typed = POUNDS.exec(need(option));
    const amount = typed ? Number(typed[1]) * 100 + Number(typed[2] ?? 0) : -1;
    if (amount < least)
      throw new OperatorRefusal(
        `${option} must be pounds, such as 93 or 93.50${least ? ', more than nothing' : ''}`,
      );
    return amount;
  };
  const words = (option: string, max: number): string => {
    const value = need(option).replace(/\s+/g, ' ').trim();
    if (!value || value.length > max) throw new OperatorRefusal(`${option} must be 1 to ${max} characters`);
    return value;
  };

  switch (command as Command) {
    case 'staff-add': {
      const name = need('--name').trim();
      if (!name || name.length > 120) throw new OperatorRefusal('--name must be 1 to 120 characters');
      const role = need('--role');
      if (!(OPERATOR_ROLES as readonly string[]).includes(role))
        throw new OperatorRefusal(
          `--role must be ${OPERATOR_ROLES.join(' or ')}; a handyman is added on the desk`,
        );
      const clerkUser = need('--clerk-user');
      if (!CLERK_USER.test(clerkUser))
        throw new OperatorRefusal('--clerk-user must be the Clerk user id, user_...');
      return { command: 'staff-add', businessId, name, role: role as OperatorRole, clerkUser, confirm };
    }
    case 'feed-backfill':
      return { command: 'feed-backfill', businessId, confirm };
    case 'feed-list':
      return { command: 'feed-list', businessId };
    case 'review-ask-report': {
      // Dated review counts only mean something against the interval they were read for.
      if (!given.has('--until') && (given.has('--google-new-reviews') || given.has('--google-total')))
        throw new OperatorRefusal('--google-new-reviews and --google-total need an explicit --until');
      return {
        command: 'review-ask-report',
        businessId,
        until: reportDay(given.get('--until')),
        googleNewReviews: reviewTotal(given.get('--google-new-reviews')),
        googleTotal: reviewTotal(given.get('--google-total')),
      };
    }
    case 'feed-seed':
      return { command: 'feed-seed', businessId, file: need('--file'), confirm };
    case 'feed-tidy':
      return { command: 'feed-tidy', businessId, confirm };
    case 'lines-refile':
      return {
        command: 'lines-refile',
        businessId,
        decisions: need('--decisions'),
        limit: refileLimit(given.get('--limit'), confirm),
        confirm,
      };
    case 'feed-import':
      return { command: 'feed-import', businessId, manifest: need('--manifest'), confirm };
    case 'handyman-add': {
      const details = HandymanDetails.safeParse({
        name: need('--name'),
        mobile: need('--mobile'),
        email: given.get('--email') ?? null,
        skills: need('--skills')
          .split(',')
          .map((skill) => skill.trim())
          .filter(Boolean),
        basePostcode: need('--base'),
        radiusMiles: Number(need('--radius')),
        rates: null,
      });
      if (!details.success)
        throw new OperatorRefusal(
          `handyman-add: ${details.error.issues.map((issue) => `--${String(issue.path[0] ?? '?')}: ${issue.message}`).join('; ')}`,
        );
      return { command: 'handyman-add', businessId, details: details.data, confirm };
    }
    case 'setting-set':
      return {
        command: 'setting-set',
        businessId,
        change: settingChange(need('--key'), need('--value')),
        confirm,
      };
    case 'vat-registration': {
      const number = given.get('--number');
      if ((number === undefined) === !given.has('--not-registered'))
        throw new OperatorRefusal('vat-registration needs exactly one of --number and --not-registered');
      if (number === undefined) return { command: 'vat-registration', businessId, vatNumber: null, confirm };
      const digits = VAT_NUMBER.exec(number.replace(/\s+/g, '').toUpperCase())?.[1];
      if (!digits)
        throw new OperatorRefusal(
          '--number must be a UK VAT number: GB and nine digits (twelve for a branch)',
        );
      return { command: 'vat-registration', businessId, vatNumber: `GB${digits}`, confirm };
    }
    case 'legal-entity': {
      const named = given.get('--name');
      if ((named === undefined) === !given.has('--clear'))
        throw new OperatorRefusal('legal-entity needs exactly one of --name and --clear');
      if (named === undefined) return { command: 'legal-entity', businessId, legalEntity: null, confirm };
      const name = named.replace(/\s+/g, ' ').trim();
      if (!name || name.length > LEGAL_ENTITY_MAX_LENGTH)
        throw new OperatorRefusal(`--name must be 1 to ${LEGAL_ENTITY_MAX_LENGTH} characters`);
      return { command: 'legal-entity', businessId, legalEntity: name, confirm };
    }
    case 'sender-retire': {
      const channels = need('--channels')
        .split(',')
        .map((part) => part.trim());
      const unknown = channels.find((channel) => !(SENDER_CHANNELS as readonly string[]).includes(channel));
      if (unknown !== undefined || new Set(channels).size !== channels.length)
        throw new OperatorRefusal(
          `--channels must be a comma-separated list of ${SENDER_CHANNELS.join(', ')}, each once`,
        );
      return { command: 'sender-retire', businessId, channels: channels as SenderChannel[], confirm };
    }
    case 'attribution-preflight':
      return { command: 'attribution-preflight', businessId };
    case 'visit-move': {
      const part = given.get('--slot');
      return {
        command: 'visit-move',
        businessId,
        jobId: id('--job'),
        handyman: id('--handyman'),
        day: day(),
        slot: part === undefined ? null : slot(part),
        tellCustomer: given.has('--tell-customer'),
        confirm,
      };
    }
    case 'offline-job': {
      const minutes = Number(need('--minutes'));
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 600)
        throw new OperatorRefusal('--minutes must be a whole number from 1 to 600');
      const part = slot(need('--slot'));
      if (part !== 'full_day' && minutes > 240)
        throw new OperatorRefusal('work over 240 minutes takes --slot full_day');
      const address = parseTypedAddress(need('--address'));
      if (!address)
        throw new OperatorRefusal('--address must be "street, town, postcode", with a full postcode');
      const typed = given.get('--phone');
      const phone = typed === undefined ? null : parsePhone(typed);
      if (typed !== undefined && !phone) throw new OperatorRefusal('--phone is not a phone number');
      return {
        command: 'offline-job',
        businessId,
        handyman: id('--handyman'),
        customer: words('--customer', 120),
        address,
        work: words('--work', 500),
        day: day(),
        slot: part,
        minutes,
        phone,
        confirm,
      };
    }
    case 'balance-present':
      return { command: 'balance-present', businessId, jobId: id('--job'), by: id('--by'), confirm };
    case 'invoice-line-remove': {
      // A rerun of a removal that went through could take off the next line of the same amount: the
      // confirmed run names the total the preview showed, which a removal that went through changed.
      if (confirm && !given.has('--total-before'))
        throw new OperatorRefusal(
          'invoice-line-remove --confirm needs --total-before: the invoice total its preview printed',
        );
      const line = Number(need('--line'));
      if (!Number.isInteger(line) || line < 1)
        throw new OperatorRefusal('--line must be a line number, from 1');
      return {
        command: 'invoice-line-remove',
        businessId,
        jobId: id('--job'),
        line,
        amountPence: pounds('--amount'),
        totalBeforePence: given.has('--total-before') ? pounds('--total-before') : null,
        by: id('--by'),
        confirm,
      };
    }
    case 'invoice-line-add': {
      // A rerun of an addition that went through would add the line again: the confirmed run names
      // the total the preview showed, which an addition that went through changed.
      if (confirm && !given.has('--total-before'))
        throw new OperatorRefusal(
          'invoice-line-add --confirm needs --total-before: the invoice total its preview printed',
        );
      const category = need('--category');
      if (!(WORK_LINE_CATEGORIES as readonly string[]).includes(category))
        throw new OperatorRefusal(`--category must be one of ${WORK_LINE_CATEGORIES.join(', ')}`);
      const kind = need('--kind');
      if (kind === 'fee' || !(LINE_KINDS as readonly string[]).includes(kind))
        throw new OperatorRefusal('--kind must be labour or materials');
      return {
        command: 'invoice-line-add',
        businessId,
        jobId: id('--job'),
        category: category as LineCategory,
        kind: kind as Exclude<LineKind, 'fee'>,
        amountPence: pounds('--amount'),
        totalBeforePence: given.has('--total-before') ? pounds('--total-before') : null,
        by: id('--by'),
        confirm,
      };
    }
    case 'job-refund': {
      // A rerun of a refund that went through would refund again: the confirmed run names what the
      // preview showed as refunded already, which a refund that went through has changed.
      if (confirm && !given.has('--refunded-before'))
        throw new OperatorRefusal(
          'job-refund --confirm needs --refunded-before: what its preview printed as refunded before',
        );
      const reason = need('--reason');
      if (!(REFUND_REASONS as readonly string[]).includes(reason))
        throw new OperatorRefusal(`--reason must be one of ${REFUND_REASONS.join(', ')}`);
      return {
        command: 'job-refund',
        businessId,
        jobId: id('--job'),
        amountPence: pounds('--amount'),
        reason: reason as RefundReason,
        refundedBeforePence: given.has('--refunded-before') ? pounds('--refunded-before', 0) : null,
        by: id('--by'),
        ranBy: id('--ran-by'),
        confirm,
      };
    }
    case 'job-cancel':
      return {
        command: 'job-cancel',
        businessId,
        jobId: id('--job'),
        by: id('--by'),
        ranBy: id('--ran-by'),
        confirm,
      };
    case 'invoice-void':
      return { command: 'invoice-void', businessId, invoiceId: id('--invoice'), by: id('--by'), confirm };
  }
}

export type OperatorConfig = Pick<
  ProductionConfig,
  | 'businessId'
  | 'businessTradingName'
  | 'staging'
  | 'stagingAllowlist'
  | 'twilioFromNumber'
  | 'resendFromEmail'
> & {
  /**
   * The operator's own postcode directory (`HANDY_POSTCODE_LOCATIONS`, read by `postcodeLocations`):
   * the point a handyman's base takes where its district has none. Absent, a base needs a district point.
   */
  postcodeLocations?: (postcode: string) => { latitude: number; longitude: number } | null;
};

/** Thrown inside a preview's transaction so that everything it did is rolled back. */
class PreviewOnly extends Error {}

/**
 * Run `work` in one business transaction. It says what it changes and answers whether it changed
 * anything. Without `--confirm` the transaction is rolled back, so nothing it did remains.
 */
async function change(
  db: Database,
  request: { businessId: string; confirm: boolean },
  say: (line: string) => void,
  work: (scope: BusinessScope) => Promise<boolean>,
): Promise<number> {
  let pending = false;
  try {
    await withBusiness(db, request, async (scope) => {
      pending = await work(scope);
      if (pending && !request.confirm) throw new PreviewOnly();
    });
  } catch (error) {
    if (!(error instanceof PreviewOnly)) throw error;
    say('Nothing was changed. Run again with --confirm to make this change.');
    return 0;
  }
  say(pending ? 'Done.' : 'Nothing to change.');
  return 0;
}

const show = (value: unknown): string => (value === undefined ? '(not set)' : JSON.stringify(value));

async function storedSetting(scope: BusinessScope, key: string): Promise<unknown> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, key)));
  return row?.value;
}

/** The VAT settings must still read as a whole: registered on the Flat Rate Scheme needs its percentage. */
async function requireVatReadable(scope: BusinessScope): Promise<void> {
  try {
    await loadVatAccounting(scope);
  } catch (error) {
    if (!(error instanceof MoneySettingError)) throw error;
    throw new OperatorRefusal(`${error.message}. Every price would be refused: set it first.`);
  }
}

async function staffAdd(
  scope: BusinessScope,
  request: Extract<OperatorRequest, { command: 'staff-add' }>,
  say: (line: string) => void,
): Promise<boolean> {
  const { parties, roleAssignments } = schema;
  const login = { provider: 'clerk', subject: request.clerkUser } as const;
  const held = await resolveLogin(scope, login);
  let partyId: string;
  if (held) {
    const principal = await loadPrincipal(scope, held);
    const [party] = await scope.tx
      .select({ displayName: parties.displayName })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, held)));
    if (!principal || !party)
      throw new OperatorRefusal('that Clerk user is linked to a party that can no longer sign in');
    partyId = held;
    say(
      `  Clerk user ${request.clerkUser} is already party ${held}, ${JSON.stringify(party.displayName)}, holding: ${principal.roles.join(', ') || 'no role'}`,
    );
    if (party.displayName !== request.name) say('  its name is left as it is');
  } else {
    partyId = await createParty(scope, {
      displayName: request.name,
      createdFrom: 'staff',
      by: OPERATOR_ACTOR,
    });
    say(`  creates the party ${JSON.stringify(request.name)}`);
  }
  const others = await scope.tx
    .select({ partyId: roleAssignments.partyId })
    .from(roleAssignments)
    .where(
      and(
        eq(roleAssignments.businessId, scope.businessId),
        eq(roleAssignments.role, request.role),
        isNull(roleAssignments.revokedAt),
        ne(roleAssignments.partyId, partyId),
      ),
    );
  const { assigned } = await assignRole(scope, { partyId, role: request.role, by: OPERATOR_ACTOR });
  say(assigned ? `  gives it the ${request.role} role` : `  it already holds the ${request.role} role`);
  if (assigned && others.length)
    say(`  ${others.length} other ${others.length === 1 ? 'party holds' : 'parties hold'} that role already`);
  if (!held) {
    await linkLogin(scope, { partyId, ...login, by: OPERATOR_ACTOR });
    say(`  links Clerk user ${request.clerkUser} to it`);
  }
  const changed = !held || assigned;
  if (changed && request.confirm) say(`  party ${partyId}`);
  return changed;
}

async function handymanAdd(
  scope: BusinessScope,
  request: Extract<OperatorRequest, { command: 'handyman-add' }>,
  config: OperatorConfig,
  say: (line: string) => void,
): Promise<boolean> {
  const postcode = fullPostcodeIn(request.details.basePostcode);
  const listed = postcode && config.postcodeLocations ? config.postcodeLocations(postcode) : null;
  const details = listed ? { ...request.details, basePoint: listed } : request.details;
  let made;
  try {
    made = await addHandymanForOperator(scope, details, OPERATOR_ACTOR, {
      ...(config.stagingAllowlist ? { stagingAllowlist: config.stagingAllowlist } : {}),
    });
  } catch (error) {
    if (error instanceof HandymanRefusedError)
      throw new OperatorRefusal(`the handyman was refused: ${error.refusal}`);
    throw error;
  }
  say(`  creates the handyman ${JSON.stringify(request.details.name)} with the contractor role`);
  say(
    `  trades: ${request.details.skills.join(', ')}; base ${request.details.basePostcode}, ${request.details.radiusMiles} miles`,
  );
  say('  makes his invitation and sends him nothing; he is offered no work until he sets his working days');
  if (request.confirm) {
    const origin = await storedSetting(scope, 'app.public_origin');
    say(`  party ${made.partyId}`);
    say(
      `  his invitation link, good until ${made.expiresAt.toISOString()}: ${typeof origin === 'string' ? origin.replace(/\/+$/, '') : 'https://<app-address>'}${joinPath(made.token)}`,
    );
  }
  return true;
}

/**
 * Queue the Feed's posting for every quoted job that has no post: the same queue job, under the same
 * key, that a job's first quote queues, so a job is never queued twice. The worker does the posting.
 */
async function feedBackfill(scope: BusinessScope, say: (line: string) => void): Promise<boolean> {
  const { jobs, quotes, feedPosts, parties } = schema;
  const waiting = await scope.tx
    .selectDistinct({ jobId: jobs.id })
    .from(jobs)
    .innerJoin(quotes, and(eq(quotes.businessId, jobs.businessId), eq(quotes.jobId, jobs.id)))
    .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobs.customerPartyId)))
    .leftJoin(feedPosts, and(eq(feedPosts.businessId, jobs.businessId), eq(feedPosts.jobId, jobs.id)))
    .where(and(eq(jobs.businessId, scope.businessId), isNull(feedPosts.id), isNull(parties.erasedAt)));
  say(`  ${waiting.length} quoted ${waiting.length === 1 ? 'job has' : 'jobs have'} no post in the Feed`);
  for (const { jobId } of waiting)
    await enqueueJob(scope, {
      type: 'feed.post_job',
      payload: { jobId },
      dedupeKey: `feed.post_job:backfill:${jobId}`,
    });
  if (waiting.length) say('  queues each for the worker to post');
  return waiting.length > 0;
}

/** What `feed-seed` reads: the invented tradesmen, and what each says and how each reacts, post by post. */
const FeedSeedFile = z.strictObject({
  people: z.array(z.string().trim().min(2).max(60)).min(1).max(30),
  posts: z
    .array(
      z.strictObject({
        post: z.uuid(),
        comments: z
          .array(z.strictObject({ by: z.string().trim().min(1), body: z.string().trim().min(1).max(500) }))
          .max(10)
          .default([]),
        reactions: z
          .array(z.strictObject({ by: z.string().trim().min(1), kind: z.enum(FEED_REACTIONS) }))
          .max(30)
          .default([]),
      }),
    )
    .max(500),
});

/**
 * Seed the Feed with talk: comments and reactions under invented tradesmen's names. Each is a person
 * of the business with no role, no login and no address, so he can be offered nothing and sign in
 * nowhere; he sets no time on any post, so the estimates the Feed gathers are the real handymen's.
 * A comment's time is spread back over the last three days so the posts do not all speak at once.
 */
async function feedSeed(
  scope: BusinessScope,
  request: Extract<OperatorRequest, { command: 'feed-seed' }>,
  deps: OperatorDeps,
  say: (line: string) => void,
): Promise<boolean> {
  if (!deps.readFile) throw new OperatorRefusal('feed-seed cannot read a file here');
  let parsed;
  try {
    parsed = FeedSeedFile.safeParse(JSON.parse(await deps.readFile(request.file)));
  } catch {
    throw new OperatorRefusal('--file could not be read as JSON');
  }
  if (!parsed.success)
    throw new OperatorRefusal(
      `--file is not a seed file: ${parsed.error.issues
        .slice(0, 5)
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('; ')}`,
    );
  const seed = parsed.data;
  const named = new Set(seed.people);
  for (const post of seed.posts)
    for (const entry of [...post.comments, ...post.reactions])
      if (!named.has(entry.by))
        throw new OperatorRefusal(`${JSON.stringify(entry.by)} is not one of the people named`);

  // An invented tradesman is found again by his name among the parties this program made with no role.
  const { parties, roleAssignments, feedComments } = schema;
  const people = new Map<string, string>();
  let made = 0;
  for (const name of seed.people) {
    const [held] = await scope.tx
      .select({ id: parties.id })
      .from(parties)
      .leftJoin(
        roleAssignments,
        and(eq(roleAssignments.businessId, parties.businessId), eq(roleAssignments.partyId, parties.id)),
      )
      .where(
        and(
          eq(parties.businessId, scope.businessId),
          eq(parties.displayName, name),
          eq(parties.createdFrom, 'staff'),
          isNull(roleAssignments.id),
          isNull(parties.erasedAt),
        ),
      );
    if (held) people.set(name, held.id);
    else {
      people.set(
        name,
        await createParty(scope, { displayName: name, createdFrom: 'staff', by: OPERATOR_ACTOR }),
      );
      made++;
    }
  }
  const now = Date.now();
  let comments = 0;
  let reactions = 0;
  let step = 0;
  for (const post of seed.posts) {
    const held = new Set(
      (
        await scope.tx
          .select({ body: feedComments.body })
          .from(feedComments)
          .where(and(eq(feedComments.businessId, scope.businessId), eq(feedComments.postId, post.post)))
      ).map((row) => row.body),
    );
    for (const comment of post.comments) {
      if (held.has(comment.body)) continue;
      // Spread back over three days, in the order the file gives them.
      const at = new Date(now - 3 * 86_400_000 + ((step++ * 37) % 4000) * 60_000);
      try {
        await addFeedComment(scope, {
          postId: post.post,
          reader: { partyId: people.get(comment.by)!, plays: false },
          body: comment.body,
          now: at,
        });
      } catch (error) {
        if (error instanceof FeedError) throw new OperatorRefusal(`post ${post.post}: ${error.refusal}`);
        throw error;
      }
      comments++;
    }
    for (const reaction of post.reactions) {
      try {
        await setFeedReaction(scope, {
          postId: post.post,
          reader: { partyId: people.get(reaction.by)!, plays: false },
          kind: reaction.kind,
          now: new Date(now - 86_400_000 + step++ * 1000),
        });
      } catch (error) {
        if (error instanceof FeedError) throw new OperatorRefusal(`post ${post.post}: ${error.refusal}`);
        throw error;
      }
      reactions++;
    }
  }
  say(`  ${made} invented tradesmen made, ${seed.people.length - made} already there`);
  say(`  ${comments} comments and ${reactions} reactions on ${seed.posts.length} posts`);
  return made + comments + reactions > 0;
}

/** Put right each live job post, as `tidyJobPost` rules. */
async function feedTidy(scope: BusinessScope, say: (line: string) => void): Promise<boolean> {
  const posts = await scope.tx
    .select({ id: schema.feedPosts.id })
    .from(schema.feedPosts)
    .where(
      and(
        eq(schema.feedPosts.businessId, scope.businessId),
        eq(schema.feedPosts.kind, 'job'),
        eq(schema.feedPosts.status, 'live'),
      ),
    );
  const tally = { taken_down: 0, revised: 0, unchanged: 0 };
  const now = new Date();
  for (const post of posts) tally[await tidyJobPost(scope, { postId: post.id, by: OPERATOR_ACTOR, now })]++;
  say(
    `  ${posts.length} job posts: ${tally.taken_down} taken down for having nothing to time, ${tally.revised} retitled or given estimates, ${tally.unchanged} left as they are`,
  );
  return tally.taken_down + tally.revised > 0;
}

function reportDay(value: string | undefined): Date | null {
  if (value === undefined) return null;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  if (!day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value)
    throw new OperatorRefusal('--until is a day, YYYY-MM-DD');
  return day;
}

function reviewTotal(value: string | undefined): number | null {
  if (value === undefined) return null;
  if (!/^\d{1,6}$/.test(value)) throw new OperatorRefusal('a Google review total is a whole number');
  return Number(value);
}

/** `--limit` is a count of lines for the preview to read; the confirmed run applies its whole file. */
function refileLimit(value: string | undefined, confirm: boolean): number | null {
  if (value === undefined) return null;
  if (confirm)
    throw new OperatorRefusal('--limit applies to the preview; the confirmed run applies the whole file');
  if (!/^[1-9]\d{0,5}$/.test(value))
    throw new OperatorRefusal('--limit must be a whole number of lines, 1 or more');
  return Number(value);
}

/** What the preview decided for each moved-over line: the confirmed run applies exactly this. */
const RefileDecisions = z.strictObject({
  lines: z.array(
    z.strictObject({
      lineId: z.uuid(),
      gas: z.boolean(),
      category: z.enum(JOB_CATEGORIES),
      subcategories: z.array(z.enum(JOB_SUBCATEGORIES)),
      failure: z.string().nullable(),
    }),
  ),
});

/**
 * File the moved-over lines by their words, in two runs. The preview reads each line with the model
 * (before any transaction opens, so no database connection waits on it), writes nothing to the
 * database and saves what it decided to `--decisions`. The confirmed run reads that file and applies
 * exactly those decisions, with no model call, so what was reviewed is what is written. A line the
 * model could not read is left for the next preview, and the run says so with a failing status.
 */
async function linesRefile(
  db: Database,
  request: Extract<OperatorRequest, { command: 'lines-refile' }>,
  deps: OperatorDeps,
  say: (line: string) => void,
): Promise<number> {
  let decided: z.infer<typeof RefileDecisions>['lines'];
  // Lines the preview's --limit left unread, and so not in the file it saved.
  let unread = 0;
  if (request.confirm) {
    if (!deps.readFile) throw new OperatorRefusal('lines-refile cannot read the decisions file here');
    let parsed;
    try {
      parsed = RefileDecisions.safeParse(JSON.parse(await deps.readFile(request.decisions)));
    } catch {
      throw new OperatorRefusal('--decisions could not be read as JSON; run the preview first');
    }
    if (!parsed.success) throw new OperatorRefusal('--decisions is not a lines-refile preview file');
    decided = parsed.data.lines;
    if (new Set(decided.map((line) => line.lineId)).size !== decided.length)
      throw new OperatorRefusal('--decisions names a line twice; run the preview again');
  } else {
    if (!deps.client)
      throw new OperatorRefusal('lines-refile needs the quote model, which is not configured here');
    if (!deps.writeFile) throw new OperatorRefusal('lines-refile cannot write the decisions file here');
    // The file holds one reviewed run: never write over one, and find that out before the model is paid.
    if (
      await deps.readFile?.(request.decisions).then(
        () => true,
        () => false,
      )
    )
      throw new OperatorRefusal(`${request.decisions} already exists; name a new file for the preview`);
    const client = deps.client;
    const lines = await withBusiness(db, request, async (scope) => {
      await scope.tx.execute(sql`set transaction read only`);
      return importedLinesToRefile(scope);
    });
    const read = request.limit === null ? lines : lines.slice(0, request.limit);
    unread = lines.length - read.length;
    decided = [];
    for (const line of read) {
      const filed = await fileLine(client, line.description);
      decided.push({
        lineId: line.lineId,
        gas: filed.gas,
        category: filed.category,
        subcategories: filed.subcategories,
        failure: filed.failure,
      });
    }
    await deps.writeFile(request.decisions, JSON.stringify({ lines: decided }, null, 2));
  }
  const failed = decided.filter((line) => line.failure);
  const gas = decided.filter((line) => line.gas && !line.failure);
  const toFile = decided.filter((line) => !line.gas && !line.failure);
  say(`  ${decided.length} moved-over lines ${request.confirm ? 'were' : 'are'} read from the old app`);
  const tally = { refiled: 0, unchanged: 0, skipped: 0, gas: 0, one: 0, several: 0, none: 0 };
  // Gas lines are named by id alone: the words are the customer's and stay in the database.
  const gasIds = gas.map((line) => line.lineId);
  const byCategory = new Map<string, number>();
  if (request.confirm)
    await withBusiness(db, request, async (scope) => {
      for (const line of toFile) {
        const outcome = await refileImportedLine(scope, {
          lineId: line.lineId,
          category: line.category,
          subcategories: line.subcategories,
          by: OPERATOR_ACTOR,
        });
        tally[outcome]++;
        if (outcome === 'gas') gasIds.push(line.lineId);
        if (outcome === 'refiled') {
          byCategory.set(line.category, (byCategory.get(line.category) ?? 0) + 1);
          tally[line.subcategories.length > 1 ? 'several' : line.subcategories.length ? 'one' : 'none']++;
        }
      }
    });
  else
    for (const line of toFile) {
      if (line.category === 'other' && line.subcategories.length === 0) tally.unchanged++;
      else {
        tally.refiled++;
        byCategory.set(line.category, (byCategory.get(line.category) ?? 0) + 1);
        tally[line.subcategories.length > 1 ? 'several' : line.subcategories.length ? 'one' : 'none']++;
      }
    }
  say(
    `  ${request.confirm ? 're-filed' : 're-files'} ${tally.refiled} lines (${tally.unchanged} stay Other, ${tally.skipped} already done)`,
  );
  say(`  ${tally.one} get one sub-category, ${tally.several} get several, ${tally.none} only a category`);
  for (const [category, n] of [...byCategory].sort((a, b) => b[1] - a[1])) say(`    ${category}: ${n}`);
  say(`  leaves ${gasIds.length} gas lines as they are:`);
  for (const id of gasIds) say(`    ${id}`);
  if (failed.length) {
    say(
      `  could not read ${failed.length} lines (the model did not answer); they stay as they are: run the preview again for them`,
    );
    return 1;
  }
  if (unread > 0)
    say(`  ${unread} more lines were not read because of --limit: run the preview again for them`);
  const nothing = unread > 0 ? 'Nothing to change in the lines read.' : 'Nothing to change.';
  say(
    request.confirm
      ? tally.refiled + tally.unchanged > 0
        ? 'Done.'
        : nothing
      : tally.refiled + tally.unchanged > 0
        ? `Nothing was changed. Run again with --confirm --decisions ${request.decisions} to make this change.`
        : nothing,
  );
  return 0;
}

/** One past job in the manifest `feed-import` reads. */
const PastJobEntry = z.strictObject({
  ref: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(120),
  /** Each part: its title alone, or its title with the minutes the old records estimated for it. */
  parts: z
    .array(
      z.union([
        z.string().trim().min(1).max(200),
        z.strictObject({
          title: z.string().trim().min(1).max(200),
          minutes: z.number().int().positive().max(6000).nullable(),
        }),
      ]),
    )
    .min(1)
    .max(20),
  district: z
    .string()
    .trim()
    .regex(/^[A-Z]{1,2}[0-9][0-9A-Z]?$/)
    .nullable(),
  postedAt: z.iso.datetime(),
  media: z.array(z.strictObject({ url: z.url(), kind: z.enum(['photo', 'video']) })).max(6),
});
const PAST_MEDIA_TYPES: Record<string, 'photo' | 'video'> = {
  'image/jpeg': 'photo',
  'image/png': 'photo',
  'image/webp': 'photo',
  'video/mp4': 'video',
  'video/quicktime': 'video',
};
const PAST_MEDIA_MAX_BYTES = { photo: 15_000_000, video: 80_000_000 } as const;

/**
 * Bring past jobs into the Feed. Each item is its own transaction, so one that fails leaves the
 * others in. Without `--confirm` nothing is fetched or written: it says what is new.
 */
async function feedImport(
  db: Database,
  request: Extract<OperatorRequest, { command: 'feed-import' }>,
  deps: OperatorDeps,
  say: (line: string) => void,
): Promise<number> {
  if (!deps.store || !deps.readFile) throw new OperatorRefusal('feed-import needs the file store configured');
  let parsed;
  try {
    parsed = z
      .array(PastJobEntry)
      .max(500)
      .safeParse(JSON.parse(await deps.readFile(request.manifest)));
  } catch {
    throw new OperatorRefusal('--manifest could not be read as JSON');
  }
  if (!parsed.success)
    throw new OperatorRefusal(
      `--manifest is not a list of past jobs: ${parsed.error.issues
        .slice(0, 5)
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('; ')}`,
    );
  const entries = parsed.data;
  const held = new Set(
    (
      await withBusiness(db, request, (scope) =>
        scope.tx
          .select({ ref: schema.feedPosts.sourceRef })
          .from(schema.feedPosts)
          .where(eq(schema.feedPosts.businessId, scope.businessId)),
      )
    ).map((row) => row.ref),
  );
  const fresh = entries.filter((entry) => !held.has(entry.ref));
  const partsOf = (entry: (typeof entries)[number]): PastJob['parts'] =>
    entry.parts.map((part) =>
      typeof part === 'string'
        ? { title: part }
        : { title: part.title, ...(part.minutes ? { estimateMinutes: part.minutes } : {}) },
    );
  // One already in keeps its parts, and gains an estimate where the manifest now has one.
  const known = entries.filter(
    (entry) => held.has(entry.ref) && partsOf(entry).some((p) => p.estimateMinutes),
  );
  say(
    `  ${entries.length} past jobs in the manifest; ${entries.length - fresh.length} already in the Feed; ${fresh.length} to bring in`,
  );
  if (!fresh.length && !known.length) {
    say('Nothing to change.');
    return 0;
  }
  if (!request.confirm) {
    if (known.length) say(`  ${known.length} already in the Feed would be checked for estimates to add`);
    say('Nothing was changed. Run again with --confirm to make this change.');
    return 0;
  }
  let revised = 0;
  for (const entry of known) {
    const outcome = await withBusiness(db, request, (scope) =>
      importPastJob(
        scope,
        {
          sourceRef: entry.ref,
          title: entry.title,
          parts: partsOf(entry),
          district: entry.district,
          postedAt: new Date(entry.postedAt),
          files: [],
        },
        OPERATOR_ACTOR,
        deps.store!,
      ),
    );
    if (outcome === 'revised') revised++;
  }
  if (known.length) say(`  ${revised} already in the Feed given their estimates`);
  const fetchImpl = deps.fetch ?? fetch;
  let posted = 0;
  for (const entry of fresh) {
    const files: PastJob['files'] = [];
    for (const item of entry.media) {
      try {
        const response = await fetchImpl(item.url);
        const contentType = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
        const media = PAST_MEDIA_TYPES[contentType];
        if (!response.ok || !media || media !== item.kind) continue;
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (!bytes.byteLength || bytes.byteLength > PAST_MEDIA_MAX_BYTES[media]) continue;
        files.push({ bytes, contentType, media });
      } catch {
        // A link that does not answer is a file the old records no longer hold: left out.
      }
    }
    if (!files.length) {
      say(`  ${entry.ref}: none of its media could be fetched; left out`);
      continue;
    }
    await withBusiness(db, request, (scope) =>
      importPastJob(
        scope,
        {
          sourceRef: entry.ref,
          title: entry.title,
          parts: partsOf(entry),
          district: entry.district,
          postedAt: new Date(entry.postedAt),
          files,
        },
        OPERATOR_ACTOR,
        deps.store!,
      ),
    );
    posted++;
    if (files.length < entry.media.length)
      say(`  ${entry.ref}: ${files.length} of its ${entry.media.length} media brought in`);
  }
  say(`  ${posted} brought in; ${fresh.length - posted} left out`);
  say('Done.');
  return 0;
}

async function settingSet(
  scope: BusinessScope,
  { change: setting }: Extract<OperatorRequest, { command: 'setting-set' }>,
  say: (line: string) => void,
): Promise<boolean> {
  const before = await storedSetting(scope, setting.key);
  const { changed } = await setting.write(scope, OPERATOR_ACTOR);
  if (setting.key.startsWith('vat.')) await requireVatReadable(scope);
  say(`  ${setting.key}`);
  say(`    now:  ${show(before)}`);
  say(`    then: ${show(await storedSetting(scope, setting.key))}`);
  if (changed && setting.warning) say(`  ${setting.warning}`);
  return changed;
}

async function vatRegistration(
  scope: BusinessScope,
  { vatNumber }: Extract<OperatorRequest, { command: 'vat-registration' }>,
  say: (line: string) => void,
): Promise<boolean> {
  const { businesses } = schema;
  const [business] = await scope.tx
    .select({ vatNumber: businesses.vatNumber })
    .from(businesses)
    .where(eq(businesses.id, scope.businessId));
  const { changed } = await setVatRegistration(scope, { vatNumber, by: OPERATOR_ACTOR });
  await requireVatReadable(scope);
  const words = (number: string | null | undefined) => (number ? `registered, ${number}` : 'not registered');
  say('  VAT registration');
  say(`    now:  ${words(business?.vatNumber)}`);
  say(`    then: ${words(vatNumber)}`);
  if (changed)
    say(
      vatNumber
        ? '  From this change, new invoices charge VAT. Quotes already issued are not repriced.'
        : '  From this change, new invoices charge no VAT.',
    );
  return changed;
}

async function legalEntity(
  scope: BusinessScope,
  request: Extract<OperatorRequest, { command: 'legal-entity' }>,
  say: (line: string) => void,
): Promise<boolean> {
  const { businesses } = schema;
  const [business] = await scope.tx
    .select({ legalEntity: businesses.legalEntity, tradingName: businesses.tradingName })
    .from(businesses)
    .where(eq(businesses.id, scope.businessId));
  const { changed } = await setLegalEntity(scope, { legalEntity: request.legalEntity, by: OPERATOR_ACTOR });
  const words = (name: string | null | undefined) => (name ? JSON.stringify(name) : '(not set)');
  say('  Legal entity');
  say(`    now:  ${words(business?.legalEntity)}`);
  say(`    then: ${words(request.legalEntity)}`);
  if (changed)
    say(
      request.legalEntity && request.legalEntity !== business?.tradingName
        ? `  From this change, invoices, statements and the privacy notice name ${request.legalEntity} behind ${business?.tradingName}. Documents already issued are not reissued.`
        : '  From this change, invoices, statements and the privacy notice give the trading name alone.',
    );
  return changed;
}

async function senderRetire(
  scope: BusinessScope,
  { channels }: Extract<OperatorRequest, { command: 'sender-retire' }>,
  config: OperatorConfig,
  say: (line: string) => void,
): Promise<boolean> {
  let retired = false;
  for (const channel of channels) {
    const live = await senderIdentityFor(scope, channel);
    if (!live) {
      say(`  ${channel}: no live sender, nothing to retire`);
      continue;
    }
    await retireSenderIdentity(scope, { channel, by: OPERATOR_ACTOR });
    retired = true;
    const configured = channel === 'email' ? config.resendFromEmail : config.twilioFromNumber;
    say(
      live.address === configured
        ? `  ${channel}: retires ${live.address}, which this environment is still configured with; bootstrap would register it again`
        : `  ${channel}: retires ${live.address}; bootstrap will register ${configured}`,
    );
  }
  if (retired)
    say(
      '  Until bootstrap next runs, nothing is sent on a retired channel and what arrives for it is refused.',
    );
  return retired;
}

/** What only some commands need, made by the entry point when one of them is asked for. */
export interface OperatorDeps {
  /** Where `feed-import` puts the media it brings in. */
  store?: ObjectStore;
  /** Reads the manifest file. */
  readFile?: (path: string) => Promise<string>;
  fetch?: typeof fetch;
  /** The quote model `lines-refile` reads the moved-over lines with. */
  client?: ModelClient;
  /** Saves the preview's decisions. */
  writeFile?: (path: string, text: string) => Promise<void>;
  now?: Date;
  /** The money commands': the payment provider, the outbound gate and where invoice PDFs are kept. */
  payments?: PaymentProvider;
  notices?: GateDeps;
  invoicePdf?: InvoicePdfDelivery;
  /** The web app's origin, which a paid balance returns the customer to (their quote page). */
  webBaseUrl?: string;
}

const PLACEMENT_WORDS: Record<PlacementRefusal, string> = {
  past_day: '--day has passed',
  job_over: 'this job is not booked or waiting to be: it is finished, cancelled or not yet paid for',
  not_booked: 'this job has no paid visit to move',
  started: 'its handyman has already set off or started',
  night_visit: 'an emergency night visit is taken by the handyman accepting it',
  already_recorded: 'this customer already has this work booked at this address on that day',
  not_tree_team: 'tree work is placed only with a vetted handyman holding the tree surgery accreditation',
  tenant_window:
    'the landlord left the day to their tenant, who keeps three weekdays to pick before the visit: name a later day',
};

/** The handyman's name, or a refusal when the party is not a handyman of this business. */
async function handymanName(scope: BusinessScope, partyId: string): Promise<string> {
  const principal = await loadPrincipal(scope, partyId);
  if (!principal || !can(principal, 'jobs.view_assigned'))
    throw new OperatorRefusal('--handyman is not a handyman of this business');
  return partyName(scope, partyId);
}

async function partyName(scope: BusinessScope, partyId: string): Promise<string> {
  const [party] = await scope.tx
    .select({ name: schema.parties.displayName })
    .from(schema.parties)
    .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, partyId)));
  return party?.name ?? 'unknown';
}

function refused(error: unknown): never {
  if (error instanceof OperatorPlacementError) throw new OperatorRefusal(PLACEMENT_WORDS[error.reason]);
  if (error instanceof PlacementRefusedError)
    throw new OperatorRefusal(
      error.reason === 'several_days'
        ? 'a visit of several days can change handyman, on its first day, but not move'
        : 'a visit of this length takes --slot full_day',
    );
  throw error;
}

async function visitMove(
  scope: BusinessScope,
  request: Extract<OperatorRequest, { command: 'visit-move' }>,
  say: (line: string) => void,
  now: Date,
): Promise<boolean> {
  const name = await handymanName(scope, request.handyman);
  const [job] = await scope.tx
    .select({ customerPartyId: schema.jobs.customerPartyId })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, request.jobId)));
  if (!job) throw new OperatorRefusal('--job is not a job of this business');
  const standing = await loadJobBooking(scope, request.jobId);
  const placed = await placeVisit(
    scope,
    {
      jobId: request.jobId,
      contractorPartyId: request.handyman,
      day: request.day,
      ...(request.slot ? { slot: request.slot } : {}),
      by: OPERATOR_ACTOR,
      tellCustomer: request.tellCustomer,
    },
    now,
  ).catch(refused);
  say(`  ${await partyName(scope, job.customerPartyId)}, job ${request.jobId}`);
  const before = placed.before!;
  const holder = before.contractorPartyId
    ? await partyName(scope, before.contractorPartyId)
    : 'nobody confirmed';
  say(
    `    now:  ${before.day} ${before.slot}, ${standing?.moveKind === 'handyman' ? 'waiting for a handyman' : holder}`,
  );
  say(`    then: ${request.day} ${placed.slot}, ${name}, accepted`);
  if (!placed.changed) return false;
  say(
    placed.told
      ? '  the customer is sent the usual message about it'
      : request.tellCustomer
        ? '  there is no message for a new day with the same handyman: tell the customer yourself'
        : '  the customer is sent nothing now; the usual day-before reminder still goes for a later day',
  );
  return true;
}

async function offlineJob(
  scope: BusinessScope,
  request: Extract<OperatorRequest, { command: 'offline-job' }>,
  say: (line: string) => void,
  now: Date,
): Promise<boolean> {
  const name = await handymanName(scope, request.handyman);
  const made = await recordOfflineJob(
    scope,
    {
      customerName: request.customer,
      phone: request.phone,
      address: request.address,
      work: request.work,
      day: request.day,
      slot: request.slot,
      minutes: request.minutes,
      contractorPartyId: request.handyman,
      by: OPERATOR_ACTOR,
    },
    now,
  ).catch(refused);
  const { line1, line2, town, postcode } = request.address;
  say(`  ${request.customer}, ${[line1, line2, town, postcode].filter(Boolean).join(', ')}`);
  say(`  ${JSON.stringify(request.work)}`);
  say(`  booked ${request.day} ${request.slot}, ${request.minutes} minutes, for ${name}, accepted`);
  say('  no quote, price or invoice, and nothing is sent to the customer');
  if (request.confirm) say(`  job ${made.jobId}`);
  return true;
}

/**
 * The staff member whose decision a money command carries out: a person of this business who can
 * decide refunds, prices and held work on the desk. Their principal is what the desk's own actions take.
 */
async function deciding(
  scope: BusinessScope,
  partyId: string,
): Promise<{ principal: Principal; name: string }> {
  const principal = await loadPrincipal(scope, partyId);
  if (!principal || !can(principal, 'approvals.decide'))
    throw new OperatorRefusal('--by is not a staff member of this business who can decide this on the desk');
  return { principal, name: await partyName(scope, partyId) };
}

/** The staff member running the program for a refund or cancel: a person of this business with a desk seat. */
async function running(scope: BusinessScope, partyId: string): Promise<{ partyId: string; name: string }> {
  const principal = await loadPrincipal(scope, partyId);
  if (!principal || !can(principal, 'desk.view_all'))
    throw new OperatorRefusal('--ran-by is not a staff member of this business');
  return { partyId, name: await partyName(scope, partyId) };
}

/**
 * Record that the program is making this refund or cancel, who decided it and who ran it, before the
 * provider is asked: a refund in its own transaction, so a refund the provider refuses is on record as
 * asked for, and a cancel in the cancel's, so a cancel the desk refuses leaves no record. A run that
 * stopped after recording and is run again with the same figures, by the same people, records nothing
 * more.
 */
async function recordMoneyFixRun(
  scope: BusinessScope,
  request: { jobId: string; command: 'job-refund' | 'job-cancel'; change: string },
  run: { decidedBy: string; ranBy: string; amountPence: number; at: Date },
): Promise<void> {
  const key = `job.money_fix_run:${request.command}:${request.jobId}:${request.change}:${run.decidedBy}:${run.ranBy}`;
  const [recorded] = await scope.tx
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(and(eq(schema.events.businessId, scope.businessId), eq(schema.events.idempotencyKey, key)));
  if (recorded) return;
  await appendEvent(scope, {
    type: 'job.money_fix_run',
    actor: OPERATOR_ACTOR,
    subjectId: request.jobId,
    payload: {
      command: request.command,
      decidedBy: run.decidedBy,
      ranBy: run.ranBy,
      amountPence: run.amountPence,
    },
    idempotencyKey: key,
    occurredAt: run.at,
    jobId: request.jobId,
  });
}

/** A money rule the service refused by, said as a refusal: nothing was changed. */
function moneyRefused(error: unknown): never {
  if (error instanceof MoneyRuleError) throw new OperatorRefusal(error.message);
  throw error;
}

/** Run `work` in a business transaction that is always rolled back, and answer what it returned. */
async function rehearse<T>(
  db: Database,
  context: { businessId: string },
  work: (scope: BusinessScope) => Promise<T>,
): Promise<T> {
  class Rehearsed extends Error {
    constructor(readonly value: T) {
      super('rehearsed');
    }
  }
  try {
    await withBusiness(db, context, async (scope) => {
      throw new Rehearsed(await work(scope));
    });
  } catch (error) {
    if (error instanceof Rehearsed) return error.value;
    throw error;
  }
  throw new Error('unreachable: a rehearsal always rolls back');
}

const previewed = (say: (line: string) => void): number => {
  say('Nothing was changed. Run again with --confirm to make this change.');
  return 0;
};

/** What the live commands need and this environment may not have. */
function live<K extends 'payments' | 'notices' | 'invoicePdf'>(
  deps: OperatorDeps,
  need: readonly K[],
): Required<Pick<OperatorDeps, K>> {
  const missing = need.filter((key) => !deps[key]);
  if (missing.length) throw new OperatorRefusal(`not configured here: ${missing.join(', ')}`);
  return deps as Required<Pick<OperatorDeps, K>>;
}

/** The invoice's lines, with the one `marked` signed: `-` as it comes off, `+` as it goes on. */
function sayInvoice(
  view: BalanceInvoiceView,
  say: (line: string) => void,
  marked?: { index: number; sign: '-' | '+' },
): void {
  say(`  invoice ${view.number}, ${view.status}:`);
  view.lines.forEach((line, i) =>
    say(
      `   ${i === marked?.index ? marked.sign : ' '}${i + 1}. ${line.category}, ${line.kind}: ${formatPounds(line.grossPence)}`,
    ),
  );
  say(
    `    total ${formatPounds(view.totalGrossPence)}, paid ${formatPounds(view.paidPence)}, balance ${formatPounds(view.balancePence)}`,
  );
}

async function jobHeading(scope: BusinessScope, jobId: string): Promise<string> {
  const [job] = await scope.tx
    .select({ customerPartyId: schema.jobs.customerPartyId, stage: schema.jobs.stage })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  if (!job) throw new OperatorRefusal('--job is not a job of this business');
  return `  ${await partyName(scope, job.customerPartyId)}, job ${jobId}, ${job.stage}`;
}

async function balancePresent(
  db: Database,
  request: Extract<OperatorRequest, { command: 'balance-present' }>,
  deps: OperatorDeps,
  say: (line: string) => void,
): Promise<number> {
  const now = deps.now ?? new Date();
  const read = await withBusiness(db, request, async (scope) => {
    const by = await deciding(scope, request.by);
    const heading = await jobHeading(scope, request.jobId);
    const view = await balanceToPresent(scope, { jobId: request.jobId, vouched: true }).catch(moneyRefused);
    const holds = await completionHolds(scope, [request.jobId]);
    return { by, heading, view, holds: holds.map((card) => card.kind) };
  });
  say(read.heading);
  sayInvoice(read.view, say);
  const again = read.view.presentedAt !== null;
  if (again) {
    // A run that stopped after presenting may not have sent the invoice: the gate sends each notice
    // once, so handing them to it again sends only what never went.
    say(`  its balance was presented on ${read.view.presentedAt!.toISOString().slice(0, 10)}`);
    say('  its invoice is handed to the outbound gate again, which sends nothing it has sent before');
  }
  if (!again) {
    say(
      `  ${read.by.name} vouches that the work is done, in place of the handyman's and the customer's sign-offs`,
    );
    if (read.holds.length)
      say(`  presented past the cards open on Ben's list that hold it: ${read.holds.join(', ')}`);
    say(
      read.view.balancePence > 0
        ? `  the job moves to done, the payment provider is asked for ${formatPounds(read.view.balancePence)} and the invoice goes to the customer`
        : '  the job moves to done and the invoice goes to the customer, with nothing left to pay',
    );
  }
  if (!request.confirm) return previewed(say);
  const { payments, notices, invoicePdf } = live(deps, ['payments', 'notices', 'invoicePdf']);
  const link = deps.webBaseUrl
    ? await withBusiness(db, request, (scope) => findQuoteLinkForJob(scope, request.jobId))
    : null;
  const presented = await completeJob(
    db,
    request,
    { jobId: request.jobId, by: partyActor(read.by.principal.partyId), vouched: true },
    {
      provider: payments,
      pdf: invoicePdf,
      at: now,
      deliver: (outbound) => sendBalanceNotices(db, request, outbound, { ...notices, now: () => now }),
      ...(link && deps.webBaseUrl
        ? { returnUrl: `${deps.webBaseUrl.replace(/\/+$/, '')}${quotePagePath(link.token)}?paid=1` }
        : {}),
    },
  ).catch(moneyRefused);
  say(`  presented: ${formatPounds(presented.balancePence)} due on ${presented.dueOn}`);
  say(presented.payUrl ? '  its pay link is out' : '  no pay link: nothing is owed');
  say('Done.');
  return 0;
}

async function invoiceLineRemove(
  scope: BusinessScope,
  request: Extract<OperatorRequest, { command: 'invoice-line-remove' }>,
  say: (line: string) => void,
  now: Date,
): Promise<boolean> {
  const by = await deciding(scope, request.by);
  say(await jobHeading(scope, request.jobId));
  const invoiceId = await liveInvoiceId(scope, request.jobId);
  if (!invoiceId) throw new OperatorRefusal('this job has no invoice');
  const before = await balanceInvoice(scope, invoiceId);
  sayInvoice(before, say, { index: request.line - 1, sign: '-' });
  if (request.totalBeforePence !== null && request.totalBeforePence !== before.totalGrossPence)
    throw new OperatorRefusal(
      `the invoice totals ${formatPounds(before.totalGrossPence)}, not ${formatPounds(request.totalBeforePence)}: run the preview again`,
    );
  if (!request.confirm)
    say(`  to make it, add --confirm --total-before ${(before.totalGrossPence / 100).toFixed(2)}`);
  const accepted = await acceptedPriceOf(scope, request.jobId);
  const version = accepted ? await loadQuoteVersion(scope, accepted.versionId) : null;
  const { quoteLine } = await removeInvoiceLine(scope, {
    jobId: request.jobId,
    index: request.line - 1,
    grossPence: request.amountPence,
    quote: version ? quotedLinesOf(version) : [],
    by: partyActor(by.principal.partyId),
    at: now,
  }).catch(moneyRefused);
  say(`  line ${request.line} comes off, by ${by.name}'s decision`);
  say(
    quoteLine
      ? `  it is the accepted quote's ${quoteLine.line.category}, ${quoteLine.line.kind} line at ${formatPounds(quoteLine.line.grossPence)}: extra work accepted later leaves it off`
      : '  no line of the accepted quote charges for it',
  );
  say('  then:');
  sayInvoice(await balanceInvoice(scope, invoiceId), say);
  return true;
}

async function invoiceLineAdd(
  scope: BusinessScope,
  request: Extract<OperatorRequest, { command: 'invoice-line-add' }>,
  say: (line: string) => void,
  now: Date,
): Promise<boolean> {
  const by = await deciding(scope, request.by);
  say(await jobHeading(scope, request.jobId));
  const invoiceId = await liveInvoiceId(scope, request.jobId);
  if (!invoiceId) throw new OperatorRefusal('this job has no invoice');
  const before = await balanceInvoice(scope, invoiceId);
  sayInvoice(before, say);
  if (request.totalBeforePence !== null && request.totalBeforePence !== before.totalGrossPence)
    throw new OperatorRefusal(
      `the invoice totals ${formatPounds(before.totalGrossPence)}, not ${formatPounds(request.totalBeforePence)}: run the preview again`,
    );
  if (!request.confirm)
    say(`  to make it, add --confirm --total-before ${(before.totalGrossPence / 100).toFixed(2)}`);
  await addInvoiceLine(scope, {
    jobId: request.jobId,
    category: request.category,
    kind: request.kind,
    grossPence: request.amountPence,
    by: partyActor(by.principal.partyId),
    at: now,
  }).catch(moneyRefused);
  say(`  a line of ${formatPounds(request.amountPence)} goes on, by ${by.name}'s decision; then:`);
  const after = await balanceInvoice(scope, invoiceId);
  sayInvoice(after, say, { index: after.lines.length - 1, sign: '+' });
  say('  nothing is sent: the customer sees it on the balance invoice');
  return true;
}

async function jobRefund(
  db: Database,
  request: Extract<OperatorRequest, { command: 'job-refund' }>,
  deps: OperatorDeps,
  say: (line: string) => void,
): Promise<number> {
  const now = deps.now ?? new Date();
  const read = await withBusiness(db, request, async (scope) => {
    const by = await deciding(scope, request.by);
    const ranBy = await running(scope, request.ranBy);
    const heading = await jobHeading(scope, request.jobId);
    await assertRefundable(scope, request.jobId, request.amountPence).catch(moneyRefused);
    return {
      by,
      ranBy,
      heading,
      paid: await paidAndNotRefunded(scope, request.jobId),
      refunded: await refundedOnJob(scope, request.jobId),
      limit: await readRefundLimit(scope),
    };
  });
  say(read.heading);
  say(`  paid and not refunded: ${formatPounds(read.paid)}; refunded before: ${formatPounds(read.refunded)}`);
  if (request.refundedBeforePence !== null && request.refundedBeforePence !== read.refunded)
    throw new OperatorRefusal(
      `${formatPounds(read.refunded)} has been refunded on this job, not ${formatPounds(request.refundedBeforePence)}: run the preview again`,
    );
  if (request.amountPence > read.paid)
    throw new OperatorRefusal(
      `the payment provider holds ${formatPounds(read.paid)} of this job's money, less than ${formatPounds(request.amountPence)}`,
    );
  const overLimit =
    refundAssignee(request.amountPence, read.refunded, read.limit) === 'founder' &&
    !can(read.by.principal, 'business.manage');
  say(
    overLimit
      ? `  ${formatPounds(request.amountPence)} would take this job past the ${formatPounds(read.limit)} a refund needs no founder for: it goes on the founder's list, not to the provider`
      : `  ${formatPounds(request.amountPence)} goes back (${request.reason}) by ${read.by.name}'s decision: the payment provider is asked, and only what it confirms is posted`,
  );
  say(`  recorded as made by this program, run by ${read.ranBy.name}`);
  if (!request.confirm) {
    say(`  to make it, add --confirm --refunded-before ${(read.refunded / 100).toFixed(2)}`);
    return previewed(say);
  }
  const { payments } = live(deps, ['payments']);
  const { principal } = read.by;
  await withBusiness(db, request, (scope) =>
    recordMoneyFixRun(
      scope,
      { ...request, change: `${read.refunded}:${request.amountPence}` },
      { decidedBy: principal.partyId, ranBy: read.ranBy.partyId, amountPence: request.amountPence, at: now },
    ),
  );
  try {
    const raised = await raiseRefundCard(db, principal, request, now);
    const done = await refundThroughProvider(db, principal, raised, request.jobId, request.amountPence, {
      now,
      payments,
      reason: request.reason,
    });
    if (done.outcome === 'reassigned') {
      say("  it is on the founder's list");
      say('Done.');
      return 0;
    }
    say(`  refunded ${formatPounds(done.refundedPence)}, posted to the ledger`);
    say('Done.');
    return 0;
  } catch (error) {
    if (!(error instanceof DeskActionError)) throw error;
    if (error.code === 'refund_failed') {
      say("  the payment provider did not confirm it: the refund card stays on Ben's list with its reason");
      return 1;
    }
    throw new OperatorRefusal(`the desk refused it: ${error.code}`);
  }
}

/** The refund card a desk refund is closed through: raised as the desk raises one, or the open one. */
async function raiseRefundCard(
  db: Database,
  principal: Principal,
  request: Extract<OperatorRequest, { command: 'job-refund' }>,
  now: Date,
) {
  const raised = await raiseJobRefund(db, principal, request.jobId, request.amountPence, now, request.reason);
  const card = await withBusiness(db, principal, (scope) => openException(scope, raised.id));
  if (card?.kind !== 'refund') throw new OperatorRefusal('the refund card could not be read back');
  return card;
}

async function jobCancel(
  db: Database,
  request: Extract<OperatorRequest, { command: 'job-cancel' }>,
  deps: OperatorDeps,
  say: (line: string) => void,
): Promise<number> {
  const now = deps.now ?? new Date();
  // The cancel itself, rolled back: what it releases and gives back is what the confirmed run does.
  const read = await rehearse(db, request, async (scope) => {
    const by = await deciding(scope, request.by);
    const ranBy = await running(scope, request.ranBy);
    const heading = await jobHeading(scope, request.jobId);
    const cancelled = await cancelJob(scope, { jobId: request.jobId, by: by.principal }, now).catch(
      (error: unknown) => {
        if (error instanceof JobCancelRefusedError)
          throw new OperatorRefusal('its work has started, or it is over or cancelled already');
        throw error;
      },
    );
    return { by, ranBy, heading, notice: cancelled.notice };
  });
  say(read.heading);
  const { booked, refundPence } = read.notice;
  say(booked ? `  booked ${booked.days.join(', ')} ${booked.slot}: released` : '  no day booked');
  say('  the handyman holding it, if any, is let go and told; the customer is told');
  say(
    refundPence
      ? `  ${formatPounds(refundPence)} paid and not refunded goes back through the payment provider`
      : '  nothing was paid that has not been refunded',
  );
  say(`  recorded as made by this program, run by ${read.ranBy.name}`);
  if (!request.confirm) return previewed(say);
  const { payments, notices } = live(deps, ['payments', 'notices']);
  const alsoRecord = (scope: BusinessScope) =>
    recordMoneyFixRun(
      scope,
      { ...request, change: 'cancel' },
      {
        decidedBy: read.by.principal.partyId,
        ranBy: read.ranBy.partyId,
        amountPence: refundPence,
        at: now,
      },
    );
  const answer = await cancelDeskJob(db, read.by.principal, request.jobId, now, {
    notices,
    payments,
    alsoRecord,
  }).catch((error: unknown) => {
    if (error instanceof JobCancelError) throw new OperatorRefusal(`the desk refused it: ${error.code}`);
    throw error;
  });
  say(`  cancelled by ${read.by.name}`);
  if (answer.refund === 'on_your_list') {
    say("  the payment provider did not confirm the refund: its card stays on Ben's list with the reason");
    return 1;
  }
  say(
    answer.refundPence
      ? `  refunded ${formatPounds(answer.refundPence)}, posted to the ledger`
      : '  nothing refunded',
  );
  say('Done.');
  return 0;
}

async function invoiceVoid(
  db: Database,
  request: Extract<OperatorRequest, { command: 'invoice-void' }>,
  deps: OperatorDeps,
  say: (line: string) => void,
): Promise<number> {
  const now = deps.now ?? new Date();
  const seen = await withBusiness(db, request, async (scope) => {
    const by = await deciding(scope, request.by);
    const [invoice] = await scope.tx
      .select()
      .from(schema.invoices)
      .where(
        and(eq(schema.invoices.businessId, scope.businessId), eq(schema.invoices.id, request.invoiceId)),
      );
    if (!invoice) throw new OperatorRefusal('--invoice is not an invoice of this business');
    say(await jobHeading(scope, invoice.jobId));
    sayInvoice(await balanceInvoice(scope, invoice.id), say);
    return { by, link: invoice.status === 'open' ? invoice.balanceProviderReference : null };
  });
  const voidIt = (withdrawn?: { reference: string; status: ProviderStatus }) => (scope: BusinessScope) =>
    voidOpeningInvoice(scope, {
      invoiceId: request.invoiceId,
      by: partyActor(seen.by.principal.partyId),
      at: now,
      ...(withdrawn ? { withdrawn } : {}),
    }).catch(moneyRefused);
  const voided = (balancePence: number) =>
    say(
      `  void by ${seen.by.name}'s decision: ${formatPounds(balancePence)} is no longer owed, and its opening entry is reversed`,
    );

  // Rehearsed first on every run, taking the provider's withdrawal as given, so a void its rules
  // refuse is refused before the link is withdrawn: a withdrawn link on an invoice left open could
  // never be paid, and nothing would make another.
  const rehearsed = await rehearse(
    db,
    request,
    voidIt(seen.link ? { reference: seen.link, status: 'cancelled' } : undefined),
  );
  if (!rehearsed.voided) {
    say('  it is void already');
    say('Nothing to change.');
    return 0;
  }
  if (!request.confirm) {
    if (seen.link)
      say(
        '  its pay link is withdrawn at the card provider first; if the customer has paid it, nothing is voided',
      );
    voided(rehearsed.balancePence);
    return previewed(say);
  }

  let withdrawn: { reference: string; status: ProviderStatus } | undefined;
  if (seen.link) {
    const { payments } = live(deps, ['payments']);
    const answer = await payments.cancelPayment(seen.link);
    if (answer?.status === 'succeeded')
      throw new OperatorRefusal(
        'the customer has paid its pay link: nothing was voided; the payment is recorded when the provider reports it',
      );
    if (answer?.status !== 'cancelled' && answer?.status !== 'failed')
      throw new OperatorRefusal(
        `the card provider did not withdraw its pay link (${answer?.status ?? 'not found'}): nothing was voided`,
      );
    withdrawn = { reference: seen.link, status: answer.status };
    say('  its pay link is withdrawn');
  }
  const done = await withBusiness(db, request, voidIt(withdrawn));
  if (!done.voided) {
    say('  it is void already');
    say('Nothing to change.');
    return 0;
  }
  voided(done.balancePence);
  say('Done.');
  return 0;
}

/** Run one request against the business this environment is configured for. Answers the exit code. */
export async function runOperator(
  db: Database,
  config: OperatorConfig,
  request: OperatorRequest,
  say: (line: string) => void,
  deps: OperatorDeps = {},
): Promise<number> {
  if (request.businessId !== config.businessId)
    throw new OperatorRefusal(
      '--business is not the business this environment is configured for (HANDY_BUSINESS_ID)',
    );
  const present = await withBusiness(db, request, (scope) =>
    scope.tx
      .select({ id: schema.businesses.id })
      .from(schema.businesses)
      .where(eq(schema.businesses.id, scope.businessId)),
  );
  if (!present.length)
    throw new OperatorRefusal('the business is not in this database yet: run bootstrap first');

  if (request.command === 'attribution-preflight') {
    const entries = await withBusiness(db, request, async (scope) => {
      // The database itself refuses a write for the rest of this transaction.
      await scope.tx.execute(sql`set transaction read only`);
      return unresolvedAttributionPreflight(scope);
    });
    say(JSON.stringify({ businessId: request.businessId, unresolved: entries.length, entries }, null, 2));
    return entries.length ? EXIT_UNRESOLVED : 0;
  }

  if (request.command === 'feed-list') {
    const posts = await withBusiness(db, request, async (scope) => {
      await scope.tx.execute(sql`set transaction read only`);
      const rows = await scope.tx
        .select({
          id: schema.feedPosts.id,
          kind: schema.feedPosts.kind,
          title: schema.feedPosts.title,
          parts: schema.feedPosts.parts,
          sourceRef: schema.feedPosts.sourceRef,
        })
        .from(schema.feedPosts)
        .where(and(eq(schema.feedPosts.businessId, scope.businessId), eq(schema.feedPosts.status, 'live')))
        .orderBy(schema.feedPosts.postedAt);
      const counted = await scope.tx
        .select({ postId: schema.feedComments.postId, n: sql<number>`count(*)::int` })
        .from(schema.feedComments)
        .where(eq(schema.feedComments.businessId, scope.businessId))
        .groupBy(schema.feedComments.postId);
      const comments = new Map(counted.map((row) => [row.postId, row.n]));
      return rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        title: row.title,
        sourceRef: row.sourceRef,
        parts: row.parts.map((part) => part.title),
        comments: comments.get(row.id) ?? 0,
      }));
    });
    say(JSON.stringify(posts));
    return 0;
  }

  if (request.command === 'review-ask-report') {
    const windowEnd = request.until ?? new Date();
    const windowStart = new Date(windowEnd.getTime() - 60 * 24 * 3_600_000);
    const report = await withBusiness(db, request, async (scope) => {
      await scope.tx.execute(sql`set transaction read only`);
      const [saved] = await scope.tx
        .select({ value: schema.settings.value })
        .from(schema.settings)
        .where(
          and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, REVIEW_URL_SETTING)),
        );
      const link = typeof saved?.value === 'string' ? saved.value : '';
      const tool = sql<string>`${schema.events.payload}->>'tool'`;
      const sent = await scope.tx
        .select({ tool, n: sql<number>`count(*)::int` })
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.type, 'agent.decided'),
            inArray(tool, ['check_in_after_job', 'ask_for_review']),
            gte(schema.events.occurredAt, windowStart),
            lt(schema.events.occurredAt, windowEnd),
          ),
        )
        .groupBy(tool);
      const count = (name: string) => sent.find((row) => row.tool === name)?.n ?? 0;
      const placeId = await readGooglePlaceId(scope);
      const asks = count('ask_for_review');
      return {
        reviewLink: link || null,
        ...(placeId
          ? {
              recognizedAsProfileWriteReviewAddress: isProfileReviewUrl(link, placeId),
              profileWriteReviewAddress: reviewUrlForPlace(placeId),
            }
          : {}),
        askForReviewLevel: await autonomyLevel(scope, 'ask_for_review', null),
        interval: { from: windowStart.toISOString(), to: windowEnd.toISOString() },
        inInterval: {
          checkIns: count('check_in_after_job'),
          reviewAsks: asks,
          googleNewReviews: request.googleNewReviews,
          newReviewsPerAsk:
            request.googleNewReviews !== null && asks ? request.googleNewReviews / asks : null,
        },
        googleLifetimeTotal: request.googleTotal,
      };
    });
    say(JSON.stringify(report));
    return 0;
  }

  say(
    `${config.businessTradingName} (business ${config.businessId}), ${config.staging ? 'staging' : 'production'}`,
  );
  say(`${request.command}${request.confirm ? '' : ' (preview)'}`);
  switch (request.command) {
    case 'staff-add':
      return change(db, request, say, (scope) => staffAdd(scope, request, say));
    case 'handyman-add':
      return change(db, request, say, (scope) => handymanAdd(scope, request, config, say));
    case 'feed-backfill':
      return change(db, request, say, (scope) => feedBackfill(scope, say));
    case 'feed-seed':
      return change(db, request, say, (scope) => feedSeed(scope, request, deps, say));
    case 'feed-tidy':
      return change(db, request, say, (scope) => feedTidy(scope, say));
    case 'feed-import':
      return feedImport(db, request, deps, say);
    case 'lines-refile':
      return linesRefile(db, request, deps, say);
    case 'setting-set':
      return change(db, request, say, (scope) => settingSet(scope, request, say));
    case 'vat-registration':
      return change(db, request, say, (scope) => vatRegistration(scope, request, say));
    case 'legal-entity':
      return change(db, request, say, (scope) => legalEntity(scope, request, say));
    case 'sender-retire':
      return change(db, request, say, (scope) => senderRetire(scope, request, config, say));
    case 'visit-move':
      return change(db, request, say, (scope) => visitMove(scope, request, say, deps.now ?? new Date()));
    case 'offline-job':
      return change(db, request, say, (scope) => offlineJob(scope, request, say, deps.now ?? new Date()));
    case 'balance-present':
      return balancePresent(db, request, deps, say);
    case 'invoice-line-remove':
      return change(db, request, say, (scope) =>
        invoiceLineRemove(scope, request, say, deps.now ?? new Date()),
      );
    case 'invoice-line-add':
      return change(db, request, say, (scope) => invoiceLineAdd(scope, request, say, deps.now ?? new Date()));
    case 'job-refund':
      return jobRefund(db, request, deps, say);
    case 'job-cancel':
      return jobCancel(db, request, deps, say);
    case 'invoice-void':
      return invoiceVoid(db, request, deps, say);
  }
}
