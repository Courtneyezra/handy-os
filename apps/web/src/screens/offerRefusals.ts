/** What the Offers page says for each refusal of an offer save; an approved draft reads the same words. */
export const REFUSAL_WORDS: Record<string, string> = {
  overlap:
    'It overlaps another offer: only one offer can be on at a time. Move its days or end the other one.',
  ends_before_start: 'The last day comes before the first day.',
  past_start: 'The first day has already gone: pick today or a later day.',
  terms_fixed:
    'This offer has started, so its days and gift are a promise to customers and cannot change. Its words and snow can.',
  finished: 'That offer is over, so it cannot change.',
  not_found: 'That offer is no longer there: reload the page.',
  too_many: 'There are too many offers on the list.',
  invalid: 'Something in the form is not right.',
  forbidden: 'Only the founder and Ben can change offers.',
};
export const refusalWords = (code: string | null) => REFUSAL_WORDS[code ?? ''] ?? 'That did not go through.';
