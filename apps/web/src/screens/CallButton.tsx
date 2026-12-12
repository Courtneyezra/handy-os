/**
 * Ring the customer through the Handy number. His own number is not on this button.
 */
import { Button, OutlineIcon, RoundButton } from '@handy-os/ui';
import { usePost } from '../api/hooks';

/**
 * The desk card's own ring, by the job it is about, or by the conversation where there is no job yet
 * or the card is a new lead's. Either way it is Ben's call: his phone rings first, then the customer.
 * Answered with one line.
 */
export function useRing(
  { jobId, conversationId }: { jobId?: string | undefined; conversationId?: string | undefined },
  name: string,
) {
  // Not `placeCall`: that is the handyman's button, which rings him and needs his Handy number.
  const byJob = usePost('deskJobCall', { jobId: jobId ?? '' }, ['deskCalls']);
  const byConversation = usePost('deskLeadCall', { conversationId: conversationId ?? '' }, ['deskCalls']);
  const call = jobId ? byJob : byConversation;
  return {
    can: !!(jobId || conversationId),
    busy: call.isPending,
    failed: call.isError,
    ring: () => call.mutate({}),
    line: call.isError
      ? `The call did not go through. Try again. ${name} has not been rung.`
      : call.data
        ? `Calling ${name} through the Handy number.`
        : null,
  };
}

/**
 * Ready for a call we placed: the office's phone rings now. The same as tapping Acknowledge on the
 * heads-up push, for when the push did not arrive or the phone is in hand at the desk.
 */
export function RingMeNow({ bridgeId }: { bridgeId: string }) {
  const ready = usePost('deskReadyCall', { bridgeId }, ['deskExceptions']);
  return (
    <div className="hs-stack">
      <p className="hs-tiny hs-mut">This call rings your phone only once you are ready.</p>
      <Button onClick={() => ready.mutate({})} busy={ready.isPending}>
        Ring me now
      </Button>
      {ready.isError && <p role="alert">That did not go through. Try again.</p>}
      {ready.data?.outcome === 'rang' && <p role="status">Ringing you now.</p>}
      {ready.data?.outcome === 'in_line' && (
        <p role="status">Another call is on the line. This one rings you once its turn comes.</p>
      )}
      {ready.data?.outcome === 'not_waiting' && <p role="status">This call is not waiting any more.</p>}
    </div>
  );
}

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
