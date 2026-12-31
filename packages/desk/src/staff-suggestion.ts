/**
 * The reply the lead agent drafts while a staff message holds the chat (HAO-952 part 4). It waits on
 * Ben's desk as a proposed send and is marked with the hold it was drafted under, so only these
 * items are closed when staff answer or the chat returns; any other approval is left alone.
 */
import type { CaseFile, HeldItem } from './case-file';
import { recordRuleRelease } from './model-retry';

export const SUGGESTION_CLOSED = {
  id: 'suggestion-closed',
  words: 'Closed by itself: staff have answered the customer, or the chat went back to the AI',
} as const;

/** Mark the reply a run proposed since `before` as a draft for the hold; an escalation or failure card it raised is not one. */
export function markStaffSuggestions(file: CaseFile, before: ReadonlySet<string>, holdId: string): void {
  for (const item of file.held)
    if (!before.has(item.id) && item.proposal && !item.staffSuggestion) item.staffSuggestion = { holdId };
}

export const staffSuggestions = (file: CaseFile): HeldItem[] => file.held.filter((i) => i.staffSuggestion);

/** Close the drafts for a person who has now answered, or whose chat is handed on: those for one message when `sourceTurnId` names it, otherwise all, but `except`, the draft being approved. True if any closed. */
export function closeStaffSuggestions(
  file: CaseFile,
  at: Date,
  sourceTurnId?: string,
  except?: string,
): boolean {
  const open = staffSuggestions(file).filter(
    (item) => item.id !== except && (!sourceTurnId || item.turnId === sourceTurnId),
  );
  for (const item of open) recordRuleRelease(file, item, SUGGESTION_CLOSED, at);
  return open.length > 0;
}

/** Close every draft written under a hold that has ended, whichever message it answers. True if any closed. */
export function closeHoldSuggestions(file: CaseFile, at: Date, holdId: string): boolean {
  const open = staffSuggestions(file).filter((item) => item.staffSuggestion?.holdId === holdId);
  for (const item of open) recordRuleRelease(file, item, SUGGESTION_CLOSED, at);
  return open.length > 0;
}
