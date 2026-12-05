/** The Landlords pages' words for when to ring and when Ben last did. */
import type { LandlordRing } from '@handy-os/contracts';
import { dateWords, ukDay } from './handymanWords';

export const dayOf = (iso: string): string => dateWords(ukDay(new Date(iso)));

const WHY_WORDS: Readonly<Record<LandlordRing['why'], string>> = {
  unanswered_price: 'repair price not answered',
  joined: 'just joined',
  first_repair: 'first repair finished',
  quarterly: 'three months on',
};

export const ringWords = (ring: LandlordRing): string =>
  ring.due ? `Ring now: ${WHY_WORDS[ring.why]}` : `Ring on ${dayOf(ring.dueAt)}`;

export const lastSpokeWords = (at: string | null): string =>
  at ? `last spoke ${dayOf(at)}` : 'not spoken to yet';
