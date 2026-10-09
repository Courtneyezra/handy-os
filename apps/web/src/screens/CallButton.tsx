/**
 * Ring the customer through the Handy number. His own number is not on this button.
 */
import { Button, OutlineIcon, RoundButton } from '@handy-os/ui';
import { usePost } from '../api/hooks';

export function CallButton({
  jobId,
  label = 'Call',
  hint = true,
  round = false,
}: {
  jobId: string;
  label?: string;
  /** Say how the call is made. A screen that says it once elsewhere turns this off. */
  hint?: boolean;
  round?: boolean;
}) {
  const call = usePost('placeCall', { jobId }, []);
  return (
    <div className="hs-stack">
      {hint && (
        <p className="hs-tiny hs-mut">
          Call the customer through the Handy number. Your personal number is hidden.
        </p>
      )}
      {round ? (
        <RoundButton aria-label={label} disabled={call.isPending} onClick={() => call.mutate({})}>
          <OutlineIcon>
            <path d="M6 3h3l2 5-2 1.5a11 11 0 0 0 5.5 5.5L16 13l5 2v3a2 2 0 0 1-2 2A16 16 0 0 1 4 5a2 2 0 0 1 2-2z" />
          </OutlineIcon>
        </RoundButton>
      ) : (
        <Button variant="ghost" onClick={() => call.mutate({})} busy={call.isPending}>
          {label}
        </Button>
      )}
      {call.isError && <p role="alert">The call did not go through. Try again. She has not been rung.</p>}
      {call.data && (
        <p role="status">Ringing her through the Handy number. Both sides are recorded on the job.</p>
      )}
    </div>
  );
}
