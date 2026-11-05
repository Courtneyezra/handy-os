/**
 * The pace controls: the rabbit takes one step off the line's time, the turtle adds one. The step is
 * the server's for the line (15 minutes on a line under two hours). One step either way is his; he
 * may keep stepping, and the line then goes to Ben, which the screen says beside the time.
 */
import { OutlineIcon, RoundButton } from '@handy-os/ui';
import { minutesLabel, sizeWords } from '../lib/format';

function hours(minutes: number): string {
  if (minutes % 15 !== 0) return minutesLabel(minutes);
  const whole = Math.floor(minutes / 60);
  const fraction = ['', '¼', '½', '¾'][(minutes % 60) / 15];
  return `${whole || ''}${fraction} ${minutes <= 60 ? 'hour' : 'hours'}`;
}

export function QuoteTime({
  title,
  minutes,
  step,
  max,
  locked,
  onChange,
}: {
  title: string;
  minutes: number;
  step: number | null;
  /** The longest a line may be. */
  max: number;
  locked: boolean;
  onChange: (minutes: number) => void;
}) {
  const compact = minutesLabel(minutes).replace(' min', 'm');
  return (
    <div className="hq-time" role="group" aria-label={`${title}: ${compact}`}>
      <RoundButton
        aria-label="Less time"
        title={step == null ? undefined : `${step} minutes less`}
        disabled={locked || step == null || minutes - step < 1}
        onClick={() => step != null && onChange(minutes - step)}
      >
        <OutlineIcon>
          <path d="M5 19c0-4.4 3.1-7.5 7-7.5 2.6 0 4.5 1.6 4.5 3.8 0 2.2-1.5 3.7-3.7 3.7H5z" />
          <circle cx="16.5" cy="9.5" r="2.5" />
          <path d="M15.6 7.2 14.5 2.5M17.6 7.1l1.3-4.4" />
          <circle cx="4" cy="16" r="1" />
        </OutlineIcon>
        {step != null && <small aria-hidden="true">−{step} min</small>}
      </RoundButton>
      <div className="hq-time-value" aria-live="polite">
        <small>{minutes >= 240 ? hours(minutes) : 'About'}</small>
        <b>{minutes >= 240 ? sizeWords(minutes) : hours(minutes)}</b>
      </div>
      <RoundButton
        aria-label="More time"
        title={step == null ? undefined : `${step} minutes more`}
        disabled={locked || step == null || minutes + step > max}
        onClick={() => step != null && onChange(minutes + step)}
      >
        <OutlineIcon>
          <path d="M3 16.5c0-4.2 3.6-7.5 8-7.5s8 3.3 8 7.5zM8 16.5l3-4.5 3 4.5M19 14.5h1.8a1.6 1.6 0 0 1 0 3.2H19M6 16.5v2.5M15 16.5v2.5" />
        </OutlineIcon>
        {step != null && <small aria-hidden="true">+{step} min</small>}
      </RoundButton>
    </div>
  );
}
