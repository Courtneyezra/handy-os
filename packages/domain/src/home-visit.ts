/**
 * The rules of a home visit: what it includes, what its checklist must hold before it can finish,
 * the notice a tenant is owed and when the next one falls due.
 */

/** The time a visit takes in a handyman's half day: the walk round and the hour of small fixes. */
export const HOME_VISIT_MINUTES = 120;
/** The small fixing the landlord's fee includes at each visit. */
export const HOME_VISIT_FIX_MINUTES = 60;
/**
 * What a handyman earns for finishing a visit, its small fixes included, before any deduction. £60
 * is the figure the landlord plan assumed for planning; it can be changed here.
 */
export const HOME_VISIT_PAY_PENCE = 6_000;
/** The time a landlord's wish is allowed in a visit's hour of fixes, so three fit. */
export const HOME_WISH_MINUTES = 20;
/** Whether a visit's hour of fixes can hold this many wishes. */
export const wishesFitHour = (count: number): boolean => count * HOME_WISH_MINUTES <= HOME_VISIT_FIX_MINUTES;
/** How long before the visit a tenant must have had written notice of it. */
export const HOME_VISIT_NOTICE_HOURS = 24;
/** The first day a visit can be given counts from today: sooner leaves no time for the notice. */
export const HOME_VISIT_FIRST_DAYS_AHEAD = 2;
/** How many days from there a day is looked for. */
export const HOME_VISIT_DAYS_OFFERED = 28;
/** How long before it falls due a later visit is given its day. */
export const HOME_VISIT_PLAN_AHEAD_DAYS = 21;
/** Two visits a year. */
const MONTHS_BETWEEN_VISITS = 6;

/** The rooms a home's first checklist starts with. */
export const HOME_VISIT_ROOMS = [
  'Kitchen',
  'Bathroom',
  'Living room',
  'Bedroom',
  'Hall and stairs',
  'Outside',
] as const;

/** The diary time a visit holds for each let room beyond the first; an estimate to check against recorded times. */
export const HOME_VISIT_MINUTES_PER_EXTRA_ROOM = 10;

/** A visit's diary time: longer for a house let room by room (null: let to one household). */
export function homeVisitMinutes(letRooms: number | null): number {
  return HOME_VISIT_MINUTES + HOME_VISIT_MINUTES_PER_EXTRA_ROOM * Math.max(0, (letRooms ?? 1) - 1);
}

/** The name of a let room's checklist line. */
export const letRoomLine = (position: number): string => `Let room ${position}`;
export const isLetRoomLine = (name: string): boolean => /^Let room \d+$/.test(name);

/**
 * A visit's room lines for a home let room by room: the rooms given with the bedroom and any earlier
 * let-room lines replaced by one line for each let room, where the bedroom stood. Let to one
 * household (null), the rooms stand as given.
 */
export function roomsForLetRooms(rooms: readonly string[], letRooms: number | null): readonly string[] {
  if (letRooms === null) return rooms;
  const lines = Array.from({ length: letRooms }, (_, index) => letRoomLine(index + 1));
  const at = rooms.findIndex((room) => room === 'Bedroom' || isLetRoomLine(room));
  const rest = rooms.filter((room) => room !== 'Bedroom' && !isLetRoomLine(room));
  const place = at === -1 ? rest.length : at;
  return [...rest.slice(0, place), ...lines, ...rest.slice(place)];
}

/**
 * The first visit adds one short walk, filmed like a room, that shows and names where the stopcock,
 * meters, fuse box and boiler are, for the home's file. It is a room line that gives no upkeep.
 */
export const HOME_VISIT_WALK = 'Stopcock, meters, fuse box and boiler';

/** The checks every visit makes beside its rooms, in the order they are walked. */
export const HOME_VISIT_SAFETY_CHECKS = [
  { kind: 'smoke_alarm', name: 'Smoke alarms' },
  { kind: 'co_alarm', name: 'Carbon monoxide alarm' },
  { kind: 'damp', name: 'Signs of damp' },
] as const;

export interface VisitChecklistLine {
  kind: 'room' | 'smoke_alarm' | 'co_alarm' | 'damp';
  state: 'good' | 'fixed' | 'needs_work' | 'not_here' | null;
  note: string;
  fixMinutes: number;
  hasPhoto: boolean;
  hasBefore: boolean;
  hasAfter: boolean;
}

export type VisitLineGap = 'answer' | 'note' | 'photo' | 'before_photo' | 'after_photo' | 'fix_minutes';

/** A home may have no such room or carbon monoxide alarm; it always has smoke alarms and walls. */
export function mayBeNotHere(kind: VisitChecklistLine['kind']): boolean {
  return kind === 'room' || kind === 'co_alarm';
}

/**
 * What a line still needs. Every line needs an answer. A room that is there needs a photo, as does
 * anything that needs work. A fix needs a photo before and after it, and the time it took. Fixed and
 * needing work are said in words.
 */
export function visitLineGaps(line: VisitChecklistLine): VisitLineGap[] {
  const { state, kind } = line;
  if (state === null || (state === 'not_here' && !mayBeNotHere(kind))) return ['answer'];
  if (state === 'not_here') return [];
  const gaps: VisitLineGap[] = [];
  if (state !== 'good' && !line.note.trim()) gaps.push('note');
  if (state === 'fixed') {
    if (!line.hasBefore) gaps.push('before_photo');
    if (!line.hasAfter) gaps.push('after_photo');
    if (line.fixMinutes <= 0) gaps.push('fix_minutes');
  } else if (!line.hasPhoto && (kind === 'room' || state === 'needs_work')) gaps.push('photo');
  return gaps;
}

/** The same calendar day six months on, or the last day of that month where it is shorter. */
export function nextHomeVisitDue(visited: string): string {
  const [year, month, day] = visited.split('-').map(Number) as [number, number, number];
  const later = new Date(Date.UTC(year, month - 1 + MONTHS_BETWEEN_VISITS, day));
  if (later.getUTCDate() !== day) later.setUTCDate(0);
  return later.toISOString().slice(0, 10);
}

/** Whether notice sent then is in time for a visit that starts then. */
export function noticeInTime(sentAt: Date, startsAt: Date): boolean {
  return startsAt.getTime() - sentAt.getTime() >= HOME_VISIT_NOTICE_HOURS * 3_600_000;
}

/**
 * The upkeep score a visit suggests: the rounded mean of what each confirmed room's clip showed,
 * from 1 to 5. Null when no room gave one, so the landlord is never shown a score nobody read.
 */
export function suggestedUpkeep(rooms: readonly (number | null)[]): number | null {
  const read = rooms.filter((score): score is number => score !== null);
  if (!read.length) return null;
  const mean = read.reduce((sum, score) => sum + score, 0) / read.length;
  return Math.min(5, Math.max(1, Math.round(mean)));
}
