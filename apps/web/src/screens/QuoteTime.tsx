/** The reference's pace controls, constrained to the server's allowed time steps. */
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
  low,
  high,
  locked,
  onChange,
}: {
  title: string;
  minutes: number;
  step: number | null;
  low: number | null;
  high: number | null;
  locked: boolean;
  onChange: (minutes: number) => void;
}) {
  const compact = minutesLabel(minutes).replace(' min', 'm');
  return (
    <div className="hq-time" role="group" aria-label={`${title}: ${compact}`}>
      <RoundButton
        aria-label="Less time"
        disabled={locked || step == null || low == null || minutes - step < low}
        onClick={() => step != null && onChange(minutes - step)}
      >
        <OutlineIcon>
          <path d="M5 19c0-4.4 3.1-7.5 7-7.5 2.6 0 4.5 1.6 4.5 3.8 0 2.2-1.5 3.7-3.7 3.7H5z" />
          <circle cx="16.5" cy="9.5" r="2.5" />
          <path d="M15.6 7.2 14.5 2.5M17.6 7.1l1.3-4.4" />
          <circle cx="4" cy="16" r="1" />
        </OutlineIcon>
      </RoundButton>
      <div className="hq-time-value" aria-live="polite">
        <small>{minutes >= 240 ? hours(minutes) : 'About'}</small>
        <b>{minutes >= 240 ? sizeWords(minutes) : hours(minutes)}</b>
      </div>
      <RoundButton
        aria-label="More time"
        disabled={locked || step == null || high == null || minutes + step > high}
        onClick={() => step != null && onChange(minutes + step)}
      >
        <OutlineIcon>
          <path d="M3 16.5c0-4.2 3.6-7.5 8-7.5s8 3.3 8 7.5zM8 16.5l3-4.5 3 4.5M19 14.5h1.8a1.6 1.6 0 0 1 0 3.2H19M6 16.5v2.5M15 16.5v2.5" />
        </OutlineIcon>
      </RoundButton>
    </div>
  );
}
