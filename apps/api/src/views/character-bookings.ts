import { CHARACTER_IDS } from '@handy-os/contracts';
import type { CharacterId } from '@handy-os/domain';
import { bookedShare } from './booked-share';

export const CHARACTER_OPENED_FLOOR = 30;

export type CharacterBooking = {
  character: CharacterId;
  jobId: string;
  title: string;
  booked: boolean;
  bookedPricePence: number | null;
};

export function characterBookings(links: CharacterBooking[]) {
  return CHARACTER_IDS.map((character) => {
    const opened = links.filter((link) => link.character === character);
    const booked = opened.filter((link) => link.booked);
    const share = bookedShare(opened.length, booked.length);
    const prices = booked
      .map((link) => link.bookedPricePence)
      .filter((price): price is number => price !== null)
      .sort((a, b) => a - b);
    const middle = Math.floor(prices.length / 2);
    const visible = opened.length >= CHARACTER_OPENED_FLOOR;
    return {
      character,
      opened: share.opened,
      booked: share.booked,
      rate: visible ? share.rate : null,
      low: visible ? share.low : null,
      high: visible ? share.high : null,
      lowestPence: visible && prices.length ? prices[0]! : null,
      middlePence:
        visible && prices.length
          ? prices.length % 2
            ? prices[middle]!
            : (prices[middle - 1]! + prices[middle]!) / 2
          : null,
      highestPence: visible && prices.length ? prices[prices.length - 1]! : null,
      openedJobs: opened.map(({ jobId, title }) => ({ jobId, title })),
      bookedJobs: booked.map(({ jobId, title }) => ({ jobId, title })),
    };
  });
}
