import { describe, expect, it } from 'vitest';
import type { CaseFile, Turn } from '@handy-os/desk';
import { RUNAWAY_REPEATS, RUNAWAY_REPLIES_IN_WINDOW, RUNAWAY_WINDOW_MS, runawayIn } from './runaway';

const CUSTOMER = 'party:00000000-0000-4000-8000-000000000166';
const START = Date.parse('2026-10-26T09:00:00Z');

/** A conversation of turns, `gapMs` apart, alternating the customer's words and ours: the guard reads only the turns. */
function conversation(
  exchanges: [string, string][],
  gapMs: number,
): { file: CaseFile; last: Turn; at: Date } {
  const turns: Turn[] = [];
  let at = START;
  const turn = (id: string, direction: 'inbound' | 'outbound', body: string) =>
    ({
      id,
      at: new Date((at += gapMs)).toISOString(),
      channel: 'whatsapp',
      direction,
      partyId: CUSTOMER,
      kind: 'text',
      body,
      media: [],
      runId: null,
    }) as unknown as Turn;
  for (const [i, [theirs, ours]] of exchanges.entries()) {
    turns.push(turn(`in-${i}`, 'inbound', theirs));
    if (i < exchanges.length - 1) turns.push(turn(`out-${i}`, 'outbound', ours));
  }
  return { file: { turns } as unknown as CaseFile, last: turns.at(-1)!, at: new Date(at) };
}

describe('the runaway guard (no daily cap: the captain, 26 Oct 2026)', () => {
  it('never trips on a long genuine conversation, however many replies it takes', () => {
    const exchanges = Array.from({ length: 45 }, (_, i): [string, string] => [
      `Question ${i} about the shelves, the wall and the brackets`,
      `Answer ${i} for you`,
    ]);
    // Brisk and long: a minute between messages, 45 exchanges.
    const { file, last, at } = conversation(exchanges, 60_000);
    for (let n = 1; n <= exchanges.length; n++) {
      const turn = file.turns.find((t) => t.id === `in-${n - 1}`)!;
      expect(runawayIn(file, turn, new Date(Date.parse(turn.at)))).toBeNull();
    }
    expect(runawayIn(file, last, at)).toBeNull();
  });

  it.each(['Here you go', ''])(
    'treats different photos and videos as new evidence with caption %s',
    (caption) => {
      const { file, last, at } = conversation(
        Array.from({ length: 8 }, (_, i): [string, string] => [caption, `Please send view ${i}`]),
        1000,
      );
      for (const turn of file.turns.filter((turn) => turn.direction === 'inbound'))
        turn.media = [
          { id: `media-${turn.id}`, kind: turn.id.endsWith('0') ? 'video' : 'image' },
        ] as Turn['media'];
      expect(runawayIn(file, last, at)).toBeNull();
    },
  );

  it('trips on a bot echoing our words back', () => {
    const ours = 'Thanks, what is the wall made of: plasterboard, brick or block?';
    const { file, last, at } = conversation(
      [
        ['Can you put a shelf up?', ours],
        [ours, ''],
      ],
      30_000,
    );
    expect(runawayIn(file, last, at)).toBe('our own words echoed back');
  });

  it('does not trip when a customer pastes back a message we sent days ago (HAO-681 fault 3)', () => {
    const ours = 'Take your time, your price is held for you while you have a think.';
    const { file, last, at } = conversation(
      [
        ['Can you quote a shelf?', ours],
        [ours, ''],
      ],
      3 * 24 * 60 * 60_000,
    );
    expect(runawayIn(file, last, at)).toBeNull();
  });

  it(`trips on the same message ${RUNAWAY_REPEATS} times in the window`, () => {
    const { file, last, at } = conversation(
      Array.from({ length: RUNAWAY_REPEATS }, (): [string, string] => ['Hello?', 'Hi, how can we help?']),
      20_000,
    );
    expect(runawayIn(file, last, at)).toMatch(/the same message/);
  });

  it('trips on a burst of our replies to messages that bring nothing new', () => {
    const { file, last, at } = conversation(
      Array.from({ length: RUNAWAY_REPLIES_IN_WINDOW + 1 }, (_, i): [string, string] => [
        // Nothing a person reads as a question: a thumbs up, or a bare full stop.
        i % 2 ? '👍' : '.',
        `Reply ${i}`,
      ]),
      Math.floor(RUNAWAY_WINDOW_MS / (2 * (RUNAWAY_REPLIES_IN_WINDOW + 2))),
    );
    expect(runawayIn(file, last, at)).toMatch(/replies in/);
  });

  it('does not mistake availability and a callback request for an automatic reply', () => {
    const { file, last, at } = conversation(
      [["I'm out of the office until three; can you ring me after that?", '']],
      1000,
    );
    expect(runawayIn(file, last, at)).toBeNull();
  });

  it('trips on an out-of-office auto-responder at once', () => {
    const { file, last, at } = conversation(
      [['Automatic reply: I am out of the office until Monday.', '']],
      1000,
    );
    expect(runawayIn(file, last, at)).toBe('an automatic reply');
  });
});
