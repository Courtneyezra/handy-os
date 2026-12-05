/** Picking the half day of a home visit, as Ben and the landlord both do it. */
import type { VisitDay } from '@handy-os/contracts';
import { Button, type ButtonProps } from '@handy-os/ui';
import { useState } from 'react';
import { whenWords } from './words';

export function DayPicker({
  label,
  action,
  variant,
  options,
  pending,
  onPick,
}: {
  label: string;
  action: string;
  variant: NonNullable<ButtonProps['variant']>;
  options: readonly VisitDay[];
  pending: boolean;
  onPick: (picked: VisitDay) => void;
}) {
  const [value, setValue] = useState('');
  // A day taken meanwhile drops out of the list, and with it the choice.
  const picked = options.find((option) => `${option.day} ${option.slot}` === value);
  if (!options.length) return <p className="hs-tiny hs-mut">No day is free in the next four weeks yet.</p>;
  return (
    <div className="hs-stack">
      <label className="hs-stack">
        {label}
        <select
          className="hs-field"
          value={picked ? value : ''}
          onChange={(event) => setValue(event.target.value)}
        >
          <option value="">Choose a day</option>
          {options.map((option) => (
            <option key={`${option.day} ${option.slot}`} value={`${option.day} ${option.slot}`}>
              {whenWords(option)}
            </option>
          ))}
        </select>
      </label>
      <Button
        variant={variant}
        disabled={!picked}
        busy={pending}
        onClick={() => picked && onPick({ day: picked.day, slot: picked.slot })}
      >
        {action}
      </Button>
    </div>
  );
}
