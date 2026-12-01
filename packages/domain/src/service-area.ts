/**
 * THE SERVICE AREA'S MATCHING RULES (the founder, 26 Nov 2026): the business works in named areas
 * ("Nottingham", "Derby"), each holding its postcode districts and the towns, villages and
 * neighbourhoods in it. Whatever a customer gives, a full postcode, an outward code or a place name,
 * is matched here against that list, and nowhere else: the desk's coverage check, the postcode gate
 * and the area the customer is told are all made from the same areas.
 *
 *   A full postcode or an outward code is settled by its district: listed in an area, it is covered;
 *   not listed anywhere, it is not covered. The districts are the business's own list, so a valid
 *   district missing from it is a no, never a maybe.
 *   A place name is covered when it is an area's name or one of its places. Case, spacing, hyphens
 *   and full stops do not matter ("west-bridgford", "West  Bridgford"). A misspelling is forgiven
 *   only when it is one slip in a long name (two in a very long one) and exactly one place is that
 *   close: "Mickelover" is Mickleover, but a short name is never guessed at, so "Denby" is not Derby.
 *   Anything else is unknown: a place not on the list may be inside the area or far outside it, and
 *   the postcode settles it. So is an unlisted district named beside a listed place ("Derby DE55"),
 *   where the words disagree; and a road number ("Beeston, off the A52") is no district at all.
 *
 * Pure: no IO and no imports. The areas' shape is checked by `ServiceAreas` in @handy-os/contracts.
 */

export interface ServiceAreaShape {
  readonly name: string;
  readonly districts: readonly string[];
  readonly places: readonly string[];
}

export type CoverageStatus = 'covered' | 'not_covered' | 'unknown';

export interface Coverage {
  readonly status: CoverageStatus;
  /** The area it is in, when covered. */
  readonly area: string | null;
  /** What it matched: the district of a postcode, or the place as the area lists it. */
  readonly matched: { readonly kind: 'district' | 'place'; readonly value: string } | null;
}

const RE_FULL_POSTCODE = /\b([A-Z]{1,2}[0-9][0-9A-Z]?)\s*([0-9][A-Z]{2})\b/;
const RE_OUTWARD = /^[A-Z]{1,2}[0-9][0-9A-Z]?$/;
const RE_OUTWARD_IN_TEXT = /\b([A-Z]{1,2}[0-9][0-9A-Z]?)\b/g;

/**
 * The UK's one-letter postcode areas (Birmingham, East London, Glasgow, Liverpool, Manchester, North
 * London, Sheffield, West London): every other area has two letters. So "A52" or "A6" among a
 * customer's words is a road, never a district.
 */
const ONE_LETTER_AREAS = new Set(['B', 'E', 'G', 'L', 'M', 'N', 'S', 'W']);
const mayBeDistrict = (token: string): boolean => {
  const letters = /^[A-Z]+/.exec(token)![0];
  return letters.length === 2 || ONE_LETTER_AREAS.has(letters);
};

/** A place name as it is compared: lower case, letters and digits only ("West-Bridgford" is westbridgford). */
export const placeKey = (name: string): string =>
  name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]/g, '');

/** The district of a postcode ("NG2 5AA" is NG2), an outward code alone is itself; null when it is neither. */
export function outwardCodeOf(text: string): string | null {
  const upper = text.toUpperCase().replace(/\s+/g, ' ').trim();
  const full = RE_FULL_POSTCODE.exec(upper);
  if (full && upper.replace(/\s/g, '') === `${full[1]}${full[2]}`) return full[1]!;
  const compact = upper.replace(/\s/g, '');
  return RE_OUTWARD.test(compact) ? compact : null;
}

/** Edit distance with transpositions (Damerau, optimal string alignment), stopped once past `limit`. */
function distance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  const rows: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i += 1) {
    let best = Infinity;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        d = Math.min(d, rows[i - 2]![j - 2]! + 1);
      rows[i]![j] = d;
      best = Math.min(best, d);
    }
    if (best > limit) return limit + 1;
  }
  return rows[a.length]![b.length]!;
}

/** The slips forgiven in a name of this length: none under six letters, one from six, two from ten. */
const slipsFor = (length: number) => (length >= 10 ? 2 : length >= 6 ? 1 : 0);

interface Named {
  readonly key: string;
  readonly place: string;
  readonly area: string;
}

/** Every name the areas answer to: each area's own name and each of its places. */
function namesOf(areas: readonly ServiceAreaShape[]): Named[] {
  return areas.flatMap((area) =>
    [area.name, ...area.places].map((place) => ({ key: placeKey(place), place, area: area.name })),
  );
}

const covered = (area: string, kind: 'district' | 'place', value: string): Coverage => ({
  status: 'covered',
  area,
  matched: { kind, value },
});

function byDistrict(areas: readonly ServiceAreaShape[], district: string): Coverage {
  const area = areas.find((a) => a.districts.includes(district));
  return area
    ? covered(area.name, 'district', district)
    : { status: 'not_covered', area: null, matched: { kind: 'district', value: district } };
}

/**
 * Whether the areas cover what a customer gave: a full postcode, an outward code or a place name,
 * alone or with a few words round it ("Mickleover, Derby", "DE23 area").
 */
export function coverageOf(areas: readonly ServiceAreaShape[], query: string): Coverage {
  const unknown: Coverage = { status: 'unknown', area: null, matched: null };
  const text = query.trim();
  if (!text) return unknown;

  // A postcode, alone or in words: its district settles it.
  const whole = outwardCodeOf(text);
  if (whole) return byDistrict(areas, whole);
  const upper = text.toUpperCase();
  const full = RE_FULL_POSTCODE.exec(upper);
  if (full) return byDistrict(areas, full[1]!);

  const names = namesOf(areas);
  const key = placeKey(text);
  if (!key) return unknown;

  // The place exactly as an area lists it.
  const exact = names.find((n) => n.key === key);
  if (exact) return covered(exact.area, 'place', exact.place);

  // A listed outward code among words ("the DE23 area"): a district says more than a town's name.
  const tokens = [...upper.matchAll(RE_OUTWARD_IN_TEXT)].map((match) => match[1]!);
  const listed = tokens.find((district) => areas.some((a) => a.districts.includes(district)));
  if (listed) return byDistrict(areas, listed);

  // A listed place among a few words ("Mickleover, Derby", "near Beeston"): the longest one named.
  const words = text
    .split(/[^\p{L}\p{N}'&.-]+/u)
    .map(placeKey)
    .filter(Boolean);
  const phrases = new Set<string>();
  for (let i = 0; i < words.length; i += 1)
    for (let j = i + 1; j <= Math.min(words.length, i + 4); j += 1) phrases.add(words.slice(i, j).join(''));
  const inside = names
    .filter((n) => phrases.has(n.key))
    .sort((a, b) => b.key.length - a.key.length || (a.place === a.area ? 1 : -1))[0];
  // An unlisted outward code among words is a no only where no listed place is named beside it: with
  // one ("Long Eaton near the M1", "Derby DE55") the words disagree and the postcode settles it. A
  // road number such as A52 is never a district at all (`mayBeDistrict`).
  const unlisted = tokens.find(mayBeDistrict);
  if (inside) return unlisted ? unknown : covered(inside.area, 'place', inside.place);
  if (unlisted) return byDistrict(areas, unlisted);

  // One slip in a long name, when exactly one place is that close.
  const slips = slipsFor(key.length);
  if (slips === 0) return unknown;
  let best = slips + 1;
  let closest: Named[] = [];
  for (const n of names) {
    if (slipsFor(n.key.length) === 0) continue;
    const d = distance(key, n.key, Math.min(slips, slipsFor(n.key.length)));
    if (d < best) {
      best = d;
      closest = [n];
    } else if (d === best) closest.push(n);
  }
  if (best <= slips && new Set(closest.map((n) => n.key)).size === 1)
    return covered(closest[0]!.area, 'place', closest[0]!.place);
  return unknown;
}

/**
 * What is wrong with a set of areas beyond its shape, in words for the founder: a district in two
 * areas, or a place name two areas answer to, would make a match ambiguous.
 */
export function serviceAreaProblems(areas: readonly ServiceAreaShape[]): string[] {
  const problems: string[] = [];
  const districtArea = new Map<string, string>();
  for (const area of areas)
    for (const district of area.districts) {
      const other = districtArea.get(district);
      if (other !== undefined && other !== area.name)
        problems.push(`${district} is in both ${other} and ${area.name}`);
      else if (other === area.name) problems.push(`${district} is listed twice in ${area.name}`);
      districtArea.set(district, area.name);
    }
  const placeArea = new Map<string, { place: string; area: string }>();
  for (const n of namesOf(areas)) {
    if (!n.key) {
      problems.push(`"${n.place}" in ${n.area} has no letters`);
      continue;
    }
    const other = placeArea.get(n.key);
    // Named twice in one area (an area's name among its own places) matches the same either way.
    if (other && other.area !== n.area)
      problems.push(`${n.place} is named in both ${other.area} and ${n.area}`);
    else if (!other) placeArea.set(n.key, { place: n.place, area: n.area });
  }
  return problems;
}
