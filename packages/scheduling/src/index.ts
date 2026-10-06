/**
 * @handy-os/scheduling
 *
 * Owns THE ONE RESOLVER: a date or a handyman's capacity is read only through `dayCapacity` and
 * `capacityOverDays` here. Beside it: the rules it applies (the standing week and its vouch, typed
 * days, bank holidays, the slots of a working day), the writers of what it reads, and the
 * working-hours arithmetic every clock in the system counts with.
 *
 * Holds, bookings and reschedules are a later change; the resolver subtracts them when they exist.
 */
export {
  blockDate,
  setStandingDay,
  setTypedDay,
  unblockDate,
  type StandingDay,
  type TypedDayInput,
} from './availability';
export { easterSunday, englandBankHolidays, isEnglandBankHoliday } from './bank-holidays';
export {
  dayFits,
  daysNeeded,
  MULTI_DAY_SLACK_DAYS,
  resolveDay,
  SAME_DAY_AM_CUTOFF_HOUR,
  SAME_DAY_PM_CUTOFF_HOUR,
  startDays,
  type CapacityBasis,
  type DayCapacity,
  type DayFacts,
} from './capacity';
export {
  capacityOverDays,
  dayCapacity,
  isEngaged,
  MAX_CAPACITY_DAYS,
  standingWeek,
  type CapacityQuery,
} from './resolver';
export {
  HALF_DAYS,
  SLOT_CAPACITY_MIN,
  SLOT_TIMES,
  timeRangeCoversSlot,
  type DayWindow,
  type HalfDay,
  type SlotType,
} from './slot-times';
export {
  offerForDay,
  readStandingWeek,
  STANDING_REVIEW_DAYS,
  standingDayPublishable,
  type DayBasis,
  type DayOffer,
  type StandingDayRow,
  type StandingDayVerdict,
  type StandingHolder,
  type StandingRefusal,
  type StandingWeek,
  type StandingWeekState,
  type TypedDay,
} from './standing-availability';
export { addDays, isDay, UK_TIMEZONE, ukDay, ukParts, weekdayOf, type UkParts } from './uk-time';
export {
  addWorkingMinutes,
  CONTACT_HOURS,
  isWithinClock,
  nextWorkingSlot,
  OFFICE_HOURS,
  type WorkingClock,
} from './working-hours';
