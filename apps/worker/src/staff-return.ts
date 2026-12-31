/**
 * The clock of a chat's return to the AI after staff took it (HAO-952 part 4): the customer's wait
 * counts in the desk's sociable hours, the clock its own follow-ups keep. The rule itself is in
 * @handy-os/desk `staff-return.ts`; the count lives here because @handy-os/scheduling imports the desk.
 */
import { SOCIABLE_HOURS, type StaffReturnDue } from '@handy-os/desk';
import { addWorkingMinutes } from '@handy-os/scheduling';

export const staffReturnDue: StaffReturnDue = (turnAt, minutes) =>
  addWorkingMinutes(turnAt, minutes, SOCIABLE_HOURS);
