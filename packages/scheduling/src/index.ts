/**
 * @handy-os/scheduling
 *
 * Owns THE ONE RESOLVER: a date or a handyman's capacity is read only through `dayCapacity` and
 * `capacityOverDays` here. Beside it: the rules it applies (the standing week and its vouch, which
 * lapses, typed days, bank holidays, the slots of a working day), the writers of what it reads, the
 * weekly WhatsApp question that keeps standing weeks vouched (`week-nudge.ts`), and the
 * working-hours arithmetic every clock in the system counts with.
 *
 * A job's place in the diary is written here too (`holdSlot`, `confirmBooking`): held until a time,
 * then booked, and the resolver takes both off what a day can offer. Extra work the customer accepts
 * never moves the visit under way: `placeExtraWork` keeps it there (`rewalkBooking`, which
 * never changes a day or a start) or gives the extra alone a later visit. A customer date change holds a proposed
 * slot beside the original, then confirms through `confirmDateChange` (rulings 136, 230, 252). The
 * late fee and the queued handyman notice commit with the move. An earlier time offered to a flexible
 * booking's customer is held beside the original too (`holdEarlierTime`) and moved to on their yes,
 * with no fee (`moveToEarlierTime`). A cutover booking
 * (`recordImportedBooking`) is written straight in as confirmed, and a cutover standing day
 * (`importStandingDay`) is stored without a vouch until someone gives one.
 *
 * The customer's dated messages are here too: a booking queues its confirmation as it is made, and
 * the reminder the evening before each booked day runs from the queue. Both go on WhatsApp, or by
 * SMS until their template is configured; other job notices use `sendJobNotice` (SMS).
 *
 * A landlord's home visits are given their days here too (`home-visits.ts`), and the notices of them
 * sent (`home-visit-notices.ts`): a booked visit takes its half day like any other work.
 *
 * Who may take a job is read here too (`eligibleForJob`): the handymen Ben has vetted, narrowed by
 * what the job needs (`jobNeeds`), so customer picks and the price writer judge a job alike.
 */
export {
  blockDate,
  clearTypedDay,
  importStandingDay,
  setStandingDay,
  setTypedDay,
  setTypedEvening,
  unblockDate,
  type StandingDay,
  type TypedDayInput,
} from './availability';
export {
  BookingNotConfirmedError,
  BookingNotFoundError,
  bookingFits,
  closeBookingMove,
  confirmBooking,
  placeBooking,
  PlacementRefusedError,
  type ExtraTask,
  diaryOverlap,
  holdSlot,
  daysFor,
  release as releaseBooking,
  JobAlreadyBookedError,
  loadJobBooking,
  lockedBooking,
  openMoveOf,
  recordImportedBooking,
  releaseHold,
  requestBookingMove,
  rewalkBooking,
  stretchedSlot,
  SLOT_HOLD_MINUTES,
  SlotUnavailableError,
  transferBooking,
  workOnClosingDays,
  type BookingMove,
  type BookingRow,
  type ConfirmedBooking,
  type HeldSlot,
  type HoldRequest,
  type ImportedBooking,
  type ImportedBookingResult,
  type RewalkResult,
  type WorkOnClosingDay,
} from './bookings';
export {
  appendBookingEvent,
  BOOKING_EVENTS_THAT_MOVE_A_DAY,
  type BookingDayEventType,
} from './booking-events';
export {
  extraVisitsOfJob,
  growVisit,
  placeExtraWork,
  type ExtraVisit,
  type ExtraWorkPlace,
} from './extra-visits';
export {
  clearOnCallNight,
  isOutOfHours,
  nightOf,
  onCallAt,
  onCallCoverAt,
  onCallForNight,
  onCallNightsOf,
  onCallRotaInUse,
  ON_CALL_FROM_HOUR,
  ON_CALL_UNTIL_HOUR,
  setOnCallNight,
  type OnCallHandyman,
} from './on-call';
export { easterSunday, englandBankHolidays, isEnglandBankHoliday } from './bank-holidays';
export {
  dayFits,
  daysNeeded,
  MULTI_DAY_SLACK_DAYS,
  openDays,
  resolveDay,
  SAME_DAY_AM_CUTOFF_HOUR,
  SAME_DAY_PM_CUTOFF_HOUR,
  sameDayHalves,
  startDays,
  workingDaysFrom,
  type CapacityBasis,
  type DayCapacity,
  type DayFacts,
  type OpenDay,
} from './capacity';
export {
  sendHomeVisitCalledOff,
  sendHomeWishNotice,
  sendHomeVisitLate,
  sendHomeVisitNotices,
  sendHomeVisitReport,
  visitHours,
} from './home-visit-notices';
export {
  issueVisitReportLink,
  revokeVisitReportLink,
  visitOfReportLink,
  VISIT_REPORT_LINK_DAYS,
} from './home-visit-report-link';
export {
  bookDueHomeVisits,
  bookHomeVisit,
  cannotMakeHomeVisit,
  homeVisitById,
  homeVisitDays,
  HomeVisitNotFoundError,
  homeVisitPaidFor,
  HomeVisitRefused,
  homeVisitsOnClosingDays,
  lockHomeVisit,
  planHomeVisit,
  planHomeVisits,
  unbookHomeVisit,
  clearVisitUpkeep,
  type HomeVisitDay,
  type HomeVisitRow,
} from './home-visits';
export {
  capacityOverDays,
  heldExtraVisits,
  heldTeamParts,
  heldHomeVisits,
  diaryHomeVisits,
  dayCapacity,
  isEngaged,
  MAX_CAPACITY_DAYS,
  standingWeek,
  vouchedWeek,
  type CapacityQuery,
} from './resolver';
export {
  dayHalves,
  HALF_DAYS,
  halfCapacity,
  SLOT_CAPACITY_MIN,
  SLOT_TIMES,
  timeRangeCoversSlot,
  type DayPeriod,
  type DayWindow,
  type HalfDay,
  type SlotType,
} from './slot-times';
export {
  offerForDay,
  readStandingWeek,
  DEFAULT_VOUCH_DAYS,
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
  type VouchClock,
} from './standing-availability';
export {
  AVAILABILITY_SETTING_KEYS,
  AvailabilitySettingError,
  availabilityVouchDays,
  betweenJobsMinutes,
  collectionTripMinutes,
  diaryMinutes,
  withCollectionTrip,
  DEFAULT_BETWEEN_JOBS_MINUTES,
  DEFAULT_COLLECTION_MINUTES,
  DEFAULT_NUDGE_UK_TIME,
  DEFAULT_NUDGE_WEEKDAY,
  nudgeClock,
  setAvailabilitySetting,
  VOUCH_DAYS_RANGE,
  type AvailabilitySettingKey,
} from './availability-settings';
export {
  confirmWeekFromReply,
  runWeekNudges,
  scheduleWeekNudges,
  sendWeekConfirmed,
  sendWeekNudge,
  WEEK_NUDGE_PAGE,
  WEEK_NUDGE_SLOTS,
  WEEK_REPLY_DAYS,
  type WeekNudgeOutcome,
  type WeekNudgeRunOutcome,
} from './week-nudge';
export {
  arrivalWords,
  visitArrivalWords,
  arrivalWindowWords,
  BOOKING_CONFIRMATION_RETRY_DELAY_MS,
  bookedVisit,
  JOB_NOTICE_CHANNEL,
  lateMoveWords,
  lateNoDayWords,
  lateWords,
  retryBookingConfirmation,
  sendBookingConfirmation,
  sendJobAsk,
  sendJobNotice,
  sendRunningLateNotice,
  sendVisitWords,
  sendEarlyStartDoorAsk,
  type JobNotice,
  type Visit,
} from './notices';
export { lastLateReport, lateDay, type LateFrom, type LateReport, type LateVisit } from './running-late';
export {
  BOOKING_REMINDER_UK_TIME,
  runBookingReminders,
  scheduleBookingReminders,
  sendBookingReminder,
  type ReminderRunOutcome,
} from './reminders';
export {
  addDays,
  isDay,
  UK_TIMEZONE,
  ukDateWords,
  ukDay,
  ukInstant,
  ukParts,
  weekdayOf,
  type UkParts,
} from './uk-time';
export { distanceMiles, type LatLng } from './distance';
export {
  abilitiesOf,
  answerAbility,
  answeredAll,
  coversNeeds,
  loadAbilities,
  type AbilityAnswer,
  type AbilityAnswers,
} from './abilities';
export {
  JobNotFoundError,
  holdsNeededSkill,
  jobNeeds,
  normaliseSkill,
  soldLines,
  type JobNeeds,
  type NeededLine,
  type SoldWork,
} from './job-needs';
export {
  leadDayEmpty,
  partFits,
  partnerSlot,
  placeTeamPart,
  TEAM_PART_MINUTES_MAX,
  teamPartOf,
  type TeamPart,
} from './team-parts';
export { priorityWithheldOn } from './priority';
export {
  eligibleForJob,
  teamCandidates,
  type TeamCandidate,
  possibleHandymen,
  vettedHandymen,
  type EligibleHandyman,
  type VettedHandyman,
} from './vetting';
export {
  addWorkingMinutes,
  callCalendar,
  CONTACT_HOURS,
  isWithinClock,
  nextWorkingSlot,
  OFFICE_HOURS,
  workingMillisBetween,
  type WorkingClock,
} from './working-hours';

export {
  nextCallbackSlots,
  bookCallback,
  dueCallback,
  dueCallbackFollowUp,
  remindCallback,
  scheduleCallbackFollowUp,
  type CallbackSlot,
} from './callbacks';
export { CALL_TASK_URGENCY, callHoursReopen, callTaskDue, outOfCallHours, raiseCallTask } from './call-task';
export {
  bookedStart,
  bookingStart,
  backfillBookingStarts,
  lateDateChangeFee,
  dateChangePicker,
  holdDateChange,
  confirmDateChange,
  applyEveningMove,
  eveningDifference,
  windowSettlement,
  offerableWithWindow,
  DateChangeFeeChangedError,
  holdEarlierTime,
  moveToEarlierTime,
} from './date-change';

export { keptToTenantDays, quoteDiary, QUOTE_DATES_AHEAD } from './quote-diary';
export { accreditationsOf, currentGasCards, gasWorkOn, type CheckedGasCard } from './gas-card';

export { lockCapacity } from './capacity-lock';
export { lockBusinessDays, lockDiary } from './diary-lock';
