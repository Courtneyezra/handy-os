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
 *   wallet_unavailable  a wallet payment was asked for and the provider offers none: pay by card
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
  'wallet_unavailable',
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
