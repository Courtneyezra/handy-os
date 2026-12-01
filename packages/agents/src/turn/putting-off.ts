/** A customer putting the job off for now: not ready, not decided, later, or back to us another time. */
const RE_PUTTING_OFF =
  /(?:^|[.!?;,]\s*)(?:(?:i|we)(?:['’](?:m|ve)| am| are| have)?\s+)?(?:just\s+)?(?:not ready|not decided|(?:haven['’]?t|have not|not) (?:decided|made up my mind))(?: yet)?(?:\s+(?:for (?:the |this |my |our )?(?:job|work)|to (?:go ahead|proceed)|whether (?:to |we |I )?(?:go ahead|proceed)))?(?: yet)?(?=\s*(?:[.!?;,]|$))|\b(?:(?:hold (?:off|fire)|on hold)(?=\s*(?:[.!?,]|$|(?:on )?(?:the (?:job|work)|this|it)\b|(?:for|until)\b))|stop (?:with )?(?:the |all )?messag\w*|leave it (?:for now|with me))\b/i;

/**
 * Whether any of the customer's messages puts the job off (ruling 8: acknowledge and stop, no
 * chasing). `jobType` is what the case calls the job, so "back to you next week about the fence"
 * counts only where the fence is this job.
 */
export function putsOff(messages: readonly string[], jobType?: unknown): boolean {
  return messages.some((text) =>
    text.split(/[.!?]/).some((part) => {
      if (RE_PUTTING_OFF.test(part.trim())) return true;
      const back = /\b(?:come|get) back to you\s+(?:next\s+(?:week|month)|(?:in|at)\b)/i.exec(part);
      if (!back) return false;
      const topic = /\babout\s+(.+)$/i.exec(part.slice(back.index))?.[1];
      if (!topic) return true;
      const subject = topic
        .trim()
        .toLowerCase()
        .replace(/^(?:the|this|my|our)\s+/, '');
      return (
        /^(?:job|work|project)(?:\s|$)/i.test(subject) ||
        (typeof jobType === 'string' && jobType.toLowerCase().includes(subject))
      );
    }),
  );
}
