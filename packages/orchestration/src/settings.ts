/**
 * The offer clock: how long a handyman has to answer an offer, and the hours that clock runs in.
 */
import { CONTACT_HOURS, type WorkingClock } from '@handy-os/scheduling';

/** Thirty minutes to answer an offer: the captain's decision Q1 of 5 Oct 2026. */
export const DEFAULT_OFFER_TIMEOUT_MINUTES = 30;
/**
 * The hours the thirty minutes are counted in. The decision fixes the opening ("out of hours the
 * clock waits until 8am") and not the close or the days, so the default is the business's contact
 * hours: every day, 08:00 to 20:00.
 */
export const DEFAULT_OFFER_CLOCK: WorkingClock = CONTACT_HOURS;
