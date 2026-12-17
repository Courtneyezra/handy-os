import { z } from 'zod';

/** Rooms let on their own in one home: 2 or more, since null is a home let to one household. */
export const HOME_LET_ROOMS_MIN = 2;
export const HOME_LET_ROOMS_MAX = 30;
export const LetRoomsCount = z.number().int().min(HOME_LET_ROOMS_MIN).max(HOME_LET_ROOMS_MAX).nullable();
