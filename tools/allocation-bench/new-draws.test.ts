/** Intent (approved booking-engine plan): switching a new event on must not change any other customer's or handyman's draw. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { drawMonth, Scenario } from './scenario';

it('keeps illness, moves and found-work answers independent of one another', () => {
  const base = Scenario.parse(
    JSON.parse(readFileSync(new URL('./scenarios/busy-month.json', import.meta.url), 'utf8')),
  );
  const draw = (events: Partial<typeof base.events>) =>
    drawMonth(Scenario.parse({ ...base, events: { ...base.events, ...events } }), 7);
  const on = draw({ foundWorkShare: 1, benMovesShare: 1, sickToday: 1 });
  const noFind = draw({ foundWorkShare: 0, benMovesShare: 1, sickToday: 1 });
  const noMoves = draw({ foundWorkShare: 1, benMovesShare: 0, sickToday: 1 });
  const noSick = draw({ foundWorkShare: 1, benMovesShare: 1, sickToday: 0 });
  const messages = draw({ foundWorkShare: 1, benMovesShare: 1, sickToday: 1, sickRecentMessageShare: 1 });
  const noMessages = draw({ foundWorkShare: 1, benMovesShare: 1, sickToday: 1, sickRecentMessageShare: 0 });
  expect(on.jobs.every((job) => job.foundWork !== null && job.benMoves)).toBe(true);
  expect(noFind.jobs.every((job) => job.foundWork === null)).toBe(true);
  expect(noMoves.jobs.every((job) => !job.benMoves)).toBe(true);
  expect(on.jobs.map((job) => job.foundWork)).toEqual(noMoves.jobs.map((job) => job.foundWork));
  expect(on.jobs.map((job) => job.foundWork)).toEqual(noSick.jobs.map((job) => job.foundWork));
  expect(on.jobs.map((job) => job.benMoves)).toEqual(noFind.jobs.map((job) => job.benMoves));
  expect(messages.jobs.every((job) => job.sickRecentMessage)).toBe(true);
  expect(noMessages.jobs.every((job) => !job.sickRecentMessage)).toBe(true);
  expect(messages.jobs.map((job) => job.foundWork)).toEqual(noMessages.jobs.map((job) => job.foundWork));
  expect(messages.sickToday).toEqual(noMessages.sickToday);
  expect(on.sickToday).toEqual(noFind.sickToday);
  expect(on.sick).toEqual(noSick.sick);
  expect(
    on.jobs.map(({ arrives, lines, overrun, moves, earlyReply }) => ({
      arrives,
      lines,
      overrun,
      moves,
      earlyReply,
    })),
  ).toEqual(
    noSick.jobs.map(({ arrives, lines, overrun, moves, earlyReply }) => ({
      arrives,
      lines,
      overrun,
      moves,
      earlyReply,
    })),
  );
});
