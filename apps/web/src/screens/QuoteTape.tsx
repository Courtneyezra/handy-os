/**
 * The tape measure he sets a line's time on: a ruler he drags under a fixed red pointer. Quarter
 * hours up to four hours, then half days up to the longest line the engine prices.
 *
 * Until he lets go the tape shows nothing but the ruler, so the time he sets is his own. Once a line
 * has a time, the usual range shows on the tape as a band, and dragging away from the usual time
 * gets stiffer the further he goes; dragging back towards it is free. Before that there is no
 * resistance, because resistance would give the usual time away.
 */
import { MAX_LINE_MINUTES } from '@handy-os/contracts';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import handyMark from '../assets/handy-mark.png';

const QUARTER = 15;
const HALF_DAY = 240;
/** Pixels between two quarter-hour marks, and between two half-day marks. */
const QUARTER_PX = 16;
const HALF_DAY_PX = 48;
/** A keyboard change stands once he stops pressing for this long, or presses Enter. */
const KEY_SETTLE_MS = 700;
/** How near the needle a mark's label is hidden, and over how many more pixels it fades back in. */
const NEEDLE_CLEAR_PX = 16;
const NEEDLE_FADE_PX = 12;

/** Every time the tape stops on: each quarter hour to four hours, then each half day. */
export const TAPE_STEPS: readonly number[] = [
  ...Array.from({ length: HALF_DAY / QUARTER + 1 }, (_, index) => index * QUARTER),
  ...Array.from(
    { length: (MAX_LINE_MINUTES - HALF_DAY) / HALF_DAY },
    (_, index) => HALF_DAY + (index + 1) * HALF_DAY,
  ),
];

/** A line's time in his words: "45 min", "1h 30m", "Half day", "1 day", "1½ days". */
export function timeWords(minutes: number): string {
  if (minutes < HALF_DAY || minutes % HALF_DAY !== 0) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours === 0) return `${rest} min`;
    return rest ? `${hours}h ${rest}m` : `${hours}h`;
  }
  const days = minutes / (HALF_DAY * 2);
  const whole = Math.floor(days);
  const half = days - whole >= 0.5;
  if (whole === 0) return 'Half day';
  return `${whole}${half ? '½' : ''}${whole === 1 && !half ? ' day' : ' days'}`;
}

/** Where a time sits on the tape, in pixels from zero, at so many pixels a quarter hour. */
export function tapeOffset(minutes: number, quarterPx: number = QUARTER_PX): number {
  const time = Math.min(Math.max(minutes, 0), MAX_LINE_MINUTES);
  if (time <= HALF_DAY) return (time / QUARTER) * quarterPx;
  return (HALF_DAY / QUARTER) * quarterPx + ((time - HALF_DAY) / HALF_DAY) * HALF_DAY_PX;
}

function markLabel(minutes: number): string {
  if (minutes === 0) return '0';
  if (minutes < HALF_DAY) return minutes % 60 === 0 ? `${minutes / 60}h` : '';
  const days = minutes / (HALF_DAY * 2);
  const whole = Math.floor(days);
  return whole === 0 ? '½d' : `${whole}${days > whole ? '½' : ''}d`;
}

/** Something marked on the tape itself, sliding with it: the Feed's real time. */
export interface TapeMark {
  minutes: number;
  /** Its class on the tape: `hq-tape-flag` and this. */
  kind: string;
}

/** One mark on a tape: how tall its line is, and what is printed under it. */
export interface TapeTick {
  weight: 'major' | 'half' | 'minor';
  label: string;
}

/**
 * The tape itself, whatever it measures: a ruler of marks he drags under a fixed red pointer, or
 * steps along with the arrow keys. It stops only on its marks. A line's time is one use of it
 * (`QuoteTape`); a price in whole pounds is another (the Feed's job card).
 */
export function Tape({
  name,
  value,
  steps,
  offsetOf,
  tickOf,
  wordsOf,
  band,
  usual,
  disabled,
  onLive,
  onCommit,
  marks,
  locked = false,
}: {
  /** What the tape sets, for a screen reader: "Time for Fit the tap", "Your price". */
  name: string;
  /** The mark it shows. */
  value: number;
  /** Every mark it stops on, rising. */
  steps: readonly number[];
  /** Where a value sits on the tape, in pixels from its first mark. */
  offsetOf: (value: number) => number;
  tickOf: (step: number) => TapeTick;
  /** The mark under the pointer in words, for a screen reader. */
  wordsOf: (step: number) => string;
  /** A range shown on the tape. */
  band: { low: number; high: number } | null;
  /** A value the tape resists moving away from. */
  usual: number | null;
  disabled: boolean;
  /** The mark under the pointer while he drags or presses keys. */
  onLive: (value: number) => void;
  /** He let go on a mark. */
  onCommit: (value: number) => void;
  marks?: readonly TapeMark[] | undefined;
  /** A value that is set for good: the tape stays where it is, at full strength. */
  locked?: boolean;
}) {
  const first = steps[0] ?? 0;
  const last = steps.at(-1) ?? first;
  const maxOffset = offsetOf(last);
  const [offset, setOffset] = useState(() => offsetOf(value));
  const [dragging, setDragging] = useState(false);
  const position = useRef(offset);
  const drag = useRef<{ x: number; pointer: number } | null>(null);
  const settle = useRef<{ timer: ReturnType<typeof setTimeout>; commit: () => void } | null>(null);

  /** The mark nearest a point on the tape. */
  const nearest = (point: number): number => {
    let best = first;
    for (const step of steps)
      if (Math.abs(offsetOf(step) - point) < Math.abs(offsetOf(best) - point)) best = step;
    return best;
  };
  const stepFrom = (from: number, direction: 1 | -1): number =>
    direction === 1
      ? (steps.find((step) => step > from) ?? last)
      : ([...steps].reverse().find((step) => step < from) ?? first);
  /** How much of his drag moves the tape: all of it towards the usual value, less and less away from it. */
  const give = (point: number, delta: number): number => {
    if (usual == null) return 1;
    const pivot = offsetOf(usual);
    if ((point - pivot) * delta <= 0) return 1;
    return 1 / (1 + Math.pow(Math.abs(point - pivot) / 80, 1.6));
  };

  const move = (next: number) => {
    position.current = next;
    setOffset(next);
  };

  // A new tape, or a value set from outside it: the tape goes to it unless he is moving it.
  const at = offsetOf(value);
  useEffect(() => {
    if (drag.current || settle.current) return;
    move(at);
  }, [at, name]);

  // Whatever he pressed stands if he moves on before it settled.
  useEffect(
    () => () => {
      const pending = settle.current;
      if (!pending) return;
      clearTimeout(pending.timer);
      settle.current = null;
      pending.commit();
    },
    [name],
  );

  const flush = () => {
    const pending = settle.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    settle.current = null;
    pending.commit();
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    flush();
    drag.current = { x: event.clientX, pointer: event.pointerId };
    setDragging(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // A synthetic pointer cannot be captured; the drag still works while it stays on the tape.
    }
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    const delta = current.x - event.clientX;
    current.x = event.clientX;
    const next = Math.min(Math.max(position.current + delta * give(position.current, delta), 0), maxOffset);
    move(next);
    onLive(nearest(next));
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
    const landed = nearest(position.current);
    move(offsetOf(landed));
    onCommit(landed);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      flush();
      return;
    }
    const direction =
      event.key === 'ArrowRight' || event.key === 'ArrowUp'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowDown'
          ? -1
          : 0;
    if (direction === 0) return;
    event.preventDefault();
    const landed = stepFrom(nearest(position.current), direction);
    move(offsetOf(landed));
    onLive(landed);
    if (settle.current) clearTimeout(settle.current.timer);
    const commit = () => onCommit(landed);
    settle.current = {
      commit,
      timer: setTimeout(() => {
        settle.current = null;
        commit();
      }, KEY_SETTLE_MS),
    };
  };

  const shown = nearest(offset);
  return (
    <div className="hq-tapewrap">
      <div
        className={`hq-tape${dragging ? ' dragging' : ''}${locked ? ' locked' : ''}`}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={name}
        aria-valuemin={first}
        aria-valuemax={last}
        aria-valuenow={shown}
        aria-valuetext={wordsOf(shown)}
        aria-disabled={disabled || undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
        onBlur={flush}
      >
        <div className="hq-tape-strip" style={{ transform: `translateX(${-offset}px)` }} aria-hidden="true">
          {band && (
            <i
              className="hq-tape-band"
              style={{
                left: offsetOf(band.low),
                width: Math.max(4, offsetOf(band.high) - offsetOf(band.low)),
              }}
            />
          )}
          {/* The Handy mark is printed on the tape just before its first mark, so it slides with the tape. */}
          <img className="hq-tape-mark" src={handyMark} alt="" />
          {steps.map((step) => {
            const tick = tickOf(step);
            // A label fades out as it passes under the needle, so the needle never cuts a figure in two.
            const gap = Math.abs(offsetOf(step) - offset);
            const clear = Math.min(1, Math.max(0, (gap - NEEDLE_CLEAR_PX) / NEEDLE_FADE_PX));
            return (
              <span
                key={step}
                className={`hq-tick${tick.weight === 'minor' ? '' : ` ${tick.weight}`}`}
                style={{ left: offsetOf(step) }}
              >
                <i />
                {tick.label && <b style={clear < 1 ? { opacity: clear } : undefined}>{tick.label}</b>}
              </span>
            );
          })}
          {marks?.map((mark) => (
            <i
              key={`${mark.kind}:${mark.minutes}`}
              className={`hq-tape-flag ${mark.kind}`}
              style={{ left: offsetOf(mark.minutes) }}
            />
          ))}
        </div>
      </div>
      <span className="hq-pointer" aria-hidden="true" />
    </div>
  );
}

const timeTick = (step: number): TapeTick => ({
  weight: step >= HALF_DAY || step % 60 === 0 ? 'major' : step % 30 === 0 ? 'half' : 'minor',
  label: markLabel(step),
});
const timeTapeWords = (step: number): string => (step === 0 ? 'Not set' : timeWords(step));

export function QuoteTape({
  label,
  minutes,
  band,
  usual,
  disabled,
  onLive,
  onCommit,
  max = MAX_LINE_MINUTES,
  marks,
  locked = false,
  quarterPx = QUARTER_PX,
}: {
  /** The line's name: the tape is "Time for" it. */
  label: string;
  /** The time it shows; 0 for a line he has not set. */
  minutes: number;
  /** The usual range, once it may be shown. */
  band: { low: number; high: number } | null;
  /** The usual time, once it may be shown: the tape resists moving away from it. */
  usual: number | null;
  disabled: boolean;
  /** The time under the pointer while he drags or presses keys. */
  onLive: (minutes: number) => void;
  /** He let go on a mark. */
  onCommit: (minutes: number) => void;
  /** The longest time the tape runs to: the longest line the engine prices unless the Feed says less. */
  max?: number;
  /** Marks printed on the tape at their times. */
  marks?: readonly TapeMark[];
  /** A time that is set for good: the tape stays where it is, at full strength. */
  locked?: boolean;
  /**
   * Pixels between two quarter-hour marks. The Feed's job card packs them closer, so a full day is
   * one drag of the thumb from nothing; the quarter-hour steps and the day marks are the same.
   */
  quarterPx?: number;
}) {
  const steps = useMemo(() => TAPE_STEPS.filter((step) => step <= max), [max]);
  return (
    <Tape
      name={`Time for ${label}`}
      value={minutes}
      steps={steps}
      offsetOf={(time) => tapeOffset(time, quarterPx)}
      tickOf={timeTick}
      wordsOf={timeTapeWords}
      band={band}
      usual={usual}
      disabled={disabled}
      onLive={onLive}
      onCommit={onCommit}
      marks={marks}
      locked={locked}
    />
  );
}

/** The small rail on a line's row: the usual range, pale, and his time as an amber dot. */
export function TimeRail({ minutes, low, high }: { minutes: number; low: number; high: number }) {
  const max = Math.max(high * 1.6, minutes * 1.15, 1);
  const at = (value: number) => Math.round((Math.min(value, max) / max) * 100);
  return (
    <span className="hq-rail" aria-hidden="true">
      <i style={{ left: `${at(low)}%`, width: `${Math.max(8, at(high) - at(low))}%` }} />
      <em style={{ left: `calc(${at(minutes)}% - 5px)` }} />
    </span>
  );
}
