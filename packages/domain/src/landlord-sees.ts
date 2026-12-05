/**
 * What a landlord may read of their tenant's chat. Anything about the landlord's own behaviour goes
 * to Ben only, and no model marks such a message, so one that so much as names the landlord, their
 * agent, the tenancy or a complaint is kept back: hiding a harmless message costs less than showing
 * one a tenant wrote about the person reading it.
 */
const ABOUT_THE_LANDLORD =
  /\b(land ?lords?|land ?lad(?:y|ies)|letting|agents?|agency|owner|evict\w*|rent|rented|renting|deposit|tenancy|lease|notice to (?:quit|leave)|section ?(?:8|21)|harass\w*|complain\w*|council|environmental health|solicitor|ombudsman|tribunal|police|without (?:asking|telling|warning|permission)|unannounced|let (?:him|her|them)sel(?:f|ves) in)\b/i;

export function mayBeAboutLandlord(words: string, landlordName: string): boolean {
  if (ABOUT_THE_LANDLORD.test(words)) return true;
  const said = new Set(words.toLowerCase().split(/[^\p{L}]+/u));
  // A title or an initial would match half of what anyone writes.
  return landlordName
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .some(
      (part) => part.length > 2 && !['mrs', 'miss', 'the', 'and', 'ltd'].includes(part) && said.has(part),
    );
}

export interface ChatTurn {
  from: 'tenant' | 'handy';
  words: string;
}

/**
 * Which turns of a chat, oldest first, are kept back: each of the tenant's that may be about the
 * landlord, and what Handy answered it, which can say it again.
 */
export function keptFromLandlord(turns: readonly ChatTurn[], landlordName: string): boolean[] {
  let answeringKept = false;
  return turns.map((turn) => {
    const about = mayBeAboutLandlord(turn.words, landlordName);
    if (turn.from === 'tenant') return (answeringKept = about);
    return answeringKept;
  });
}
