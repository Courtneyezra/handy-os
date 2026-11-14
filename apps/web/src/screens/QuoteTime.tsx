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
  editable,
  max,
  locked,
  onChange,
}: {
  title: string;
  minutes: number;
  editable: boolean;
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
        title="15 minutes less"
        disabled={locked || !editable || minutes - 15 < 1}
        onClick={() => editable && onChange(minutes - 15)}
      >
        <OutlineIcon>
          <path d="M5 12h14" />
        </OutlineIcon>
      </RoundButton>
      <div className="hq-time-value" aria-live="polite">
        <small>{minutes >= 240 ? hours(minutes) : 'About'}</small>
        <b>{minutes >= 240 ? sizeWords(minutes) : hours(minutes)}</b>
      </div>
      <RoundButton
        aria-label="More time"
        title="15 minutes more"
        disabled={locked || !editable || minutes + 15 > max}
        onClick={() => editable && onChange(minutes + 15)}
      >
        <OutlineIcon>
          <path d="M5 12h14M12 5v14" />
        </OutlineIcon>
      </RoundButton>
    </div>
  );
}
