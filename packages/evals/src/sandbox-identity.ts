/**
 * The drama customer: the one person every journey is played as, and the ONE place their addresses
 * are written down.
 *
 * Why these values:
 *   +447700900942  the Ofcom drama range (no subscriber exists, ever)
 *   +441632960942  Ofcom's 01632 960xxx drama range for landlines
 *   .invalid       the reserved top-level domain (RFC 2606). No mailbox can ever have it.
 *
 * journey-schema.test.ts fails a journey file that carries any other number or address.
 */

/** The sandbox thread's number in E.164. */
export const SANDBOX_PHONE_E164 = '+447700900942';
/** A second number for the same drama customer, for a journey where the same person writes from another phone. */
export const SANDBOX_SECOND_PHONE_E164 = '+447700900943';
/** The drama customer's landline, so a missed call from a landline can be played. */
export const SANDBOX_LANDLINE_E164 = '+441632960942';
/** The drama customer's email address, which the form and email doors write from. */
export const SANDBOX_EMAIL = 'sandbox-customer@example.invalid';
