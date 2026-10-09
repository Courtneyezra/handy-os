/**
 * Ring the customer through the Handy number. His own number is not on this button.
 */
import { Button } from '@handy-os/ui';
import { usePost } from '../api/hooks';

export function CallButton({
  jobId,
  label = 'Call',
  hint = true,
}: {
  jobId: string;
  label?: string;
  /** Say how the call is made. A screen that says it once elsewhere turns this off. */
  hint?: boolean;
}) {
  const call = usePost('placeCall', { jobId }, []);
  return (
    <div className="hs-stack">
      {hint && (
        <p className="hs-tiny hs-mut">
          Call the customer through the Handy number. Your personal number is hidden.
        </p>
      )}
      <Button variant="ghost" onClick={() => call.mutate({})} busy={call.isPending}>
        {label}
      </Button>
      {call.isError && <p role="alert">The call did not go through. Try again. She has not been rung.</p>}
      {call.data && (
        <p role="status">Ringing her through the Handy number. Both sides are recorded on the job.</p>
      )}
    </div>
  );
}
