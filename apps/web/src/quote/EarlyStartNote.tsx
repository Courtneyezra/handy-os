import { EARLY_START_REQUEST } from '@handy-os/contracts';

export function EarlyStartNote({ earlier = false }: { earlier?: boolean }) {
  const { wording } = EARLY_START_REQUEST;
  const end = wording.indexOf('.') + 1;
  return (
    <p className={earlier ? 'text-xs text-left leading-snug text-slate-300 mb-3' : 'ex-early-start'}>
      <strong className={earlier ? 'font-semibold text-white' : undefined}>{wording.slice(0, end)}</strong>
      {wording.slice(end)}
    </p>
  );
}
