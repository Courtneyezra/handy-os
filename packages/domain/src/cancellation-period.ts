/**
 * The customer's cancellation period on a service sold at a distance (Consumer Contracts
 * Regulations 2013, reg 30): it ends at the end of the fourteenth day after the day the contract is
 * made. Work may start inside it only at the customer's express request (reg 36), so a booking whose
 * visit can fall inside it asks for that request before taking payment.
 *
 * Pure: days are 'YYYY-MM-DD' calendar days, and `today` is the UK day the caller read.
 */
import { addCalendarDays } from './customer-window';

export const CANCELLATION_PERIOD_DAYS = 14;

/**
 * The last day a visit booked today can start inside the cancellation period, inclusive. The
 * contract is made when the payment lands, which can be the day after Book is pressed (a payment
 * started just before midnight), so the period is counted from tomorrow: one day past fourteen.
 */
export function earlyStartThrough(today: string): string {
  return addCalendarDays(today, CANCELLATION_PERIOD_DAYS + 1);
}
