/**
 * How a job no single handyman can do is split between two (HAO-876, team days). Pure: who has a yes
 * for which line, and each line's minutes, come in; the possible splits come out, best first.
 *
 * A line is never split: each goes whole to one handyman. The lead takes every line they have a yes
 * for, the partner takes the rest, and the partner's part must fit the one day they are given.
 */

export interface SplitLine {
  id: string;
  /** The diary minutes the line takes on site. */
  minutes: number;
}

export interface SplitHandyman {
  partyId: string;
  /** The lines he has a yes for. */
  coveredLineIds: readonly string[];
}

export interface TeamSplit {
  leadPartyId: string;
  partnerPartyId: string;
  leadLineIds: string[];
  partnerLineIds: string[];
  partnerMinutes: number;
}

/**
 * Every lead and partner that together do every line, the partner's lines within `partnerMinutesMax`,
 * fewest partner minutes first (the lead does most of the work), then by id so the order is the same
 * on every read. Nobody who alone covers every line is a lead here: that job needs no team.
 */
export function teamSplits(
  lines: readonly SplitLine[],
  handymen: readonly SplitHandyman[],
  partnerMinutesMax: number,
): TeamSplit[] {
  if (!lines.length) return [];
  const all = lines.map((line) => line.id);
  const minutesOf = new Map(lines.map((line) => [line.id, line.minutes]));
  const splits: TeamSplit[] = [];
  for (const lead of handymen) {
    const covered = new Set(lead.coveredLineIds);
    const leadLineIds = all.filter((id) => covered.has(id));
    const rest = all.filter((id) => !covered.has(id));
    if (!leadLineIds.length || !rest.length) continue;
    const partnerMinutes = rest.reduce((sum, id) => sum + (minutesOf.get(id) ?? 0), 0);
    if (partnerMinutes > partnerMinutesMax) continue;
    for (const partner of handymen) {
      if (partner.partyId === lead.partyId) continue;
      const held = new Set(partner.coveredLineIds);
      if (rest.every((id) => held.has(id)))
        splits.push({
          leadPartyId: lead.partyId,
          partnerPartyId: partner.partyId,
          leadLineIds,
          partnerLineIds: rest,
          partnerMinutes,
        });
    }
  }
  return splits.sort(
    (a, b) =>
      a.partnerMinutes - b.partnerMinutes ||
      a.leadPartyId.localeCompare(b.leadPartyId) ||
      a.partnerPartyId.localeCompare(b.partnerPartyId),
  );
}
