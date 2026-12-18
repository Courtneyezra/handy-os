/**
 * Why the quote page's routes refuse a customer. Apart from ./api, so that the page's own record of
 * a refusal (./quote-express) can name them without importing the routes that import it.
 */

/**
 * Why a book-and-pay was refused, as the page words it to the customer:
 *
 *   slot_unavailable  somebody else has that time now: pick another
 *   quote_expired     the price lock lapsed
 *   quote_changed     the quote is not the one on the screen any more: reload
 *   already_accepted  it is already paid for
 *   payment_in_progress  a payment is already under way: no other date or way to pay until it is
 *                     paid, refused, cancelled, or its window (the time the date is held) ends
 *   tier_unavailable  the tier is not on offer, or the days chosen are not its days
 *   lines_fixed       the lines kept are not the ones already answered, or none is kept: the lines
 *                     are settled and cannot be changed here
 *   gift_unavailable  the welcome gift named is not one this customer and these lines can have
 *   early_start_required  Priority was chosen without the express request to start inside the
 *                     cancellation period
 *   option_unavailable  a service option named is not on offer for this quote
 *   window_unavailable  the arrival window was added without two hours inside the part of the day picked
 *                     on Pick a Day (the other ways name no part of a day, so promise no hour)
 *   wallet_unavailable  a wallet payment was asked for and the provider offers none: pay by card
 *   tenant_invalid    the tenant a landlord gave for the day picker has a number that cannot be used
 */
export const QUOTE_CHECKOUT_REFUSALS = [
  'slot_unavailable',
  'quote_expired',
  'quote_changed',
  'already_accepted',
  'payment_in_progress',
  'service_address_required',
  'tier_unavailable',
  'lines_fixed',
  'scope_requote_needed',
  'gift_unavailable',
  'early_start_required',
  'option_unavailable',
  'window_unavailable',
  'wallet_unavailable',
  'tenant_invalid',
] as const;
export type QuoteCheckoutRefusal = (typeof QUOTE_CHECKOUT_REFUSALS)[number];

/**
 * Why the quote page did not record a service address.
 *
 *   invalid           the address is not a line, a town and a full UK postcode
 *   address_outside_quote  the postcode is in a different area from the one the quote was priced for
 *   address_on_record a different full address is already on record: the customer messages us
 *   quote_expired     the price is no longer held: refresh the quote first
 *   quote_changed     there is no quote to book on this link just now
 *   already_accepted  it is paid for and the job has ended
 */
export const QUOTE_SERVICE_ADDRESS_REFUSALS = [
  'invalid',
  'address_outside_quote',
  'address_on_record',
  'quote_expired',
  'quote_changed',
  'already_accepted',
] as const;
export type QuoteServiceAddressRefusal = (typeof QUOTE_SERVICE_ADDRESS_REFUSALS)[number];

/**
 * Why the quote page did not save how to get in.
 *
 *   invalid        not the two fields the route takes
 *   not_available  the page does not ask on this link: the job is not paid or has ended, or the
 *                  home's words are someone else's
 */
export const QUOTE_ACCESS_REFUSALS = ['invalid', 'not_available'] as const;
export type QuoteAccessRefusal = (typeof QUOTE_ACCESS_REFUSALS)[number];

/**
 * Why the quote page did not keep the job in Handy Home.
 *
 *   not_available  not a homeowner's paid job: a landlord's or tenant's, or nothing paid yet
 */
export const QUOTE_PORTAL_REFUSALS = ['not_available'] as const;
export type QuotePortalRefusal = (typeof QUOTE_PORTAL_REFUSALS)[number];

/**
 * Why the quote page did not book the job again.
 *
 *   invalid        not the note the route takes
 *   not_available  not a finished job of an open Your homes account, or no number to carry it on
 */
export const QUOTE_BOOK_AGAIN_REFUSALS = ['invalid', 'not_available'] as const;
export type QuoteBookAgainRefusal = (typeof QUOTE_BOOK_AGAIN_REFUSALS)[number];

/**
 * Why the quote page did not add extras to a booked job.
 *
 *   invalid            not a list of extras the route takes
 *   not_booked         the job is not paid and booked, or the visit has started or is tomorrow or sooner
 *   option_unavailable one of them is not on offer: not offered, or already part of the job
 *   no_room            the visit cannot take the time they add; the customer messages us
 */
export const QUOTE_EXTRAS_REFUSALS = ['invalid', 'not_booked', 'option_unavailable', 'no_room'] as const;
export type QuoteExtrasRefusal = (typeof QUOTE_EXTRAS_REFUSALS)[number];

/**
 * Why the quote page's address search did not answer. The page shows the typed form for every one.
 *
 *   invalid             not a search or a pick the route takes
 *   search_unavailable  no search is configured, the address provider failed, or what it holds for the
 *                       pick is not an address
 *   search_limit        this link has searched as often as one address could need for now
 *   not_needed          the job is not asking for an address: one is on record, or it can take none now
 */
export const QUOTE_ADDRESS_SEARCH_REFUSALS = [
  'invalid',
  'search_unavailable',
  'search_limit',
  'not_needed',
] as const;
export type QuoteAddressSearchRefusal = (typeof QUOTE_ADDRESS_SEARCH_REFUSALS)[number];
