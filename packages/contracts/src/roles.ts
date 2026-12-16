/**
 * Roles and permissions, as data.
 *
 * A role is held per business through a RoleAssignment row; it is never defaulted and never implied.
 * A capability is one thing a role may do. The grants below are the whole permission model: code asks
 * `roleGrants(role, capability)` (through @handy-os/identity's `can`), and nothing anywhere checks a
 * role by name to decide access.
 *
 * Who the roles are:
 *   owner       the founder: everything, including the business itself
 *   admin       office staff with full access to the business's work, but not the business record
 *   operator    the person who runs the desk day to day and holds the approver slot ("Ben")
 *   contractor  a handyman: his own offers and assigned jobs only
 *   customer    a customer: their own jobs and quotes
 *   landlord    a landlord or managing agent: their properties' jobs, and approvals on them
 *   tenant      a tenant: reports an issue and follows it
 *
 * Customers and tenants do not log in: a customer's quote is opened by a link that expires, and so is
 * a landlord's private link, which acts with the landlord role. A landlord may also sign in, by Ben's
 * invitation. A role without a login still says what such a person may do.
 */

export const ROLES = ['owner', 'admin', 'operator', 'contractor', 'customer', 'landlord', 'tenant'] as const;
export type Role = (typeof ROLES)[number];

export const CAPABILITIES = [
  /** Change the business record itself: legal entity, VAT status, sender identities. */
  'business.manage',
  /** Assign and revoke roles. */
  'roles.manage',
  /** Change settings and feature switches. */
  'settings.manage',
  /** See every job, conversation and exception in the business. */
  'desk.view_all',
  /** Read the email log: mail received at a staff address such as maintenance@. */
  'email.read',
  /** Reply to a customer by hand from the desk. */
  'desk.reply',
  /** Decide what is held for a person: a price outside guardrails, a complaint, a refund. */
  'approvals.decide',
  /** Take a customer's thread from the lead agent, muting it, and release it again (PRD.md requirement 11). */
  'threads.hold',
  /** Carry out a verified request to erase a person's personal data. Cannot be undone. */
  'data.erase',
  /** Lift a person's all-contact stop, once every address it is on is named (ruling 131). */
  'contacts.lift_stop',
  /** Write and retire knowledge-base entries: drafts, which never reach an agent until approved. */
  'knowledge.edit',
  /** Approve an entry on an ordinary topic, which any admin signs (rulings 140, 226). */
  'knowledge.approve',
  /** Approve an entry on a reserved topic, money, a guarantee, insurance or safety, or one the table does not name: Ben's (rulings 140, 249). */
  'knowledge.approve_reserved',
  /** Keep any handyman's standing week and days off, vouching for them: what the diary offers customers. */
  'diaries.manage',
  /** Keep one's own standing week and days off, vouching for them. */
  'diary.manage_own',
  /**
   * Add a handyman, change his details, send his sign-in invitation, and stop or restart his work.
   * It gives and takes the handyman's role only, never any other.
   */
  'handymen.manage',
  /**
   * Add a landlord or property manager, their homes and tenants, move a tenant out, keep notes on
   * them and send their link. It gives and takes the landlord and tenant roles only.
   */
  'landlords.manage',
  /**
   * Curate what the customer's quote page shows of the business: its Google rating and reviews as
   * copied from Google, its gallery of example work, its team on the price card and its videos.
   * Never a price.
   */
  'showcase.manage',
  /** Accept or decline an offer of a job. */
  'offers.respond',
  /** See the jobs one is assigned to, with their thread and call log. */
  'jobs.view_assigned',
  /** Approve or edit a draft quote inside the guardrails. */
  'quotes.approve_within_guardrails',
  /**
   * See a customer's own phone number on the desk, to ring them back from any phone when the
   * business number's call fails. Staff only: a handyman always reaches a customer through the
   * business number and never sees theirs.
   */
  'customers.see_contact',
  /** Message or call the customer of an assigned job, through the business number. */
  'customers.contact_assigned',
  /** Report progress on an assigned job: on my way, arrived, scope change, complete, photos. */
  'jobs.report_progress',
  /** See one's own jobs, quotes and bookings. */
  'jobs.view_own',
  /** Accept a quote and book a date. */
  'quotes.accept',
  /** Report an issue at a property. */
  'issues.report',
  /** Approve or decline work at one's own properties. */
  'approvals.decide_own_properties',
  /** Read the handyman Feed, guess a past job's time, react and comment: Handy's own handymen. */
  'feed.take_part',
  /** Post Handy's own tips and staged jobs to the Feed, and take any post down. */
  'feed.manage',
  /** Add, change and end the seasonal offers the website, the quote and the desk run on: the founder's and Ben's alone. */
  'offers.manage',
  /** Approve a repair's price and booking, at a home the person owns or manages (checked live against the home). */
  'repairs.approve',
  /** Change a repair's scope or day. */
  'repairs.change',
  /** Cancel a repair before its work starts. */
  'repairs.cancel',
  /** See a repair's photos and proof of work. A landlord's holds only at a home they own or manage now. */
  'repairs.see_evidence',
  /** Confirm finished work, which releases the balance. */
  'repairs.sign_off',
  /** See last week's main numbers on the desk, against the week before: the founder's and Ben's alone. */
  'vitals.view',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

const STAFF: readonly Capability[] = [
  'email.read',
  'roles.manage',
  'settings.manage',
  'desk.view_all',
  'desk.reply',
  'approvals.decide',
  'threads.hold',
  'data.erase',
  'contacts.lift_stop',
  'customers.see_contact',
  'knowledge.edit',
  'knowledge.approve',
  'diaries.manage',
  'handymen.manage',
  'landlords.manage',
  'showcase.manage',
  'feed.manage',
  'repairs.approve',
  'repairs.change',
  'repairs.cancel',
  'repairs.see_evidence',
  'repairs.sign_off',
];

export const ROLE_CAPABILITIES: Readonly<Record<Role, readonly Capability[]>> = {
  owner: ['business.manage', 'knowledge.approve_reserved', 'offers.manage', 'vitals.view', ...STAFF],
  admin: STAFF,
  operator: [
    'email.read',
    'desk.view_all',
    'desk.reply',
    'approvals.decide',
    'threads.hold',
    'data.erase',
    'contacts.lift_stop',
    'customers.see_contact',
    'knowledge.edit',
    'knowledge.approve',
    'knowledge.approve_reserved',
    'diaries.manage',
    'handymen.manage',
    'landlords.manage',
    'showcase.manage',
    'feed.manage',
    'offers.manage',
    'vitals.view',
    'repairs.approve',
    'repairs.change',
    'repairs.cancel',
    'repairs.see_evidence',
    'repairs.sign_off',
  ],
  contractor: [
    'diary.manage_own',
    'offers.respond',
    'jobs.view_assigned',
    'quotes.approve_within_guardrails',
    'customers.contact_assigned',
    'threads.hold',
    'jobs.report_progress',
    'feed.take_part',
  ],
  customer: ['jobs.view_own', 'quotes.accept', 'issues.report'],
  landlord: [
    'jobs.view_own',
    'quotes.accept',
    'issues.report',
    'approvals.decide_own_properties',
    'repairs.approve',
    'repairs.change',
    'repairs.cancel',
    'repairs.see_evidence',
    'repairs.sign_off',
  ],
  tenant: ['jobs.view_own', 'issues.report'],
};

export const isRole = (value: unknown): value is Role => (ROLES as readonly unknown[]).includes(value);

/** Whether a role carries a capability. An unknown role carries nothing. */
export function roleGrants(role: Role, capability: Capability): boolean {
  return ROLE_CAPABILITIES[role]?.includes(capability) ?? false;
}
