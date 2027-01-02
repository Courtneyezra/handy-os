/**
 * Intent: HAO-2124's maps-rank-check part. The grid is 5 by 5 points 2 km apart centred on the premises,
 * and the panel names a change only when a rank moved.
 */
import { describe, expect, it } from 'vitest';
import { MapsPlaceItem, mapsGridPoints, mapsRankMoves, mapsReviewGap, type MapsRankPoint } from './maps-rank';

const CENTRE = { latitude: 52.9548, longitude: -1.1581 };
const haversineKm = (
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
) => {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(b.latitude - a.latitude) / 2) ** 2 +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(rad(b.longitude - a.longitude) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
};

describe('mapsGridPoints', () => {
  const grid = mapsGridPoints(CENTRE);

  it('is 25 points with the premises in the middle', () => {
    expect(grid).toHaveLength(25);
    expect(grid.find((p) => p.row === 2 && p.col === 2)).toMatchObject(CENTRE);
  });

  it('puts neighbouring points about 2 km apart, north up and east right', () => {
    const at = (row: number, col: number) => grid.find((p) => p.row === row && p.col === col)!;
    expect(haversineKm(at(2, 2), at(2, 3))).toBeCloseTo(2, 1);
    expect(haversineKm(at(2, 2), at(3, 2))).toBeCloseTo(2, 1);
    expect(at(0, 2).latitude).toBeGreaterThan(at(4, 2).latitude);
    expect(at(2, 4).longitude).toBeGreaterThan(at(2, 0).longitude);
  });
});

const point = (search: string, row: number, rank: number | null): MapsRankPoint => ({
  search,
  row,
  col: 0,
  rank,
  resultCount: 20,
  firstPlaceId: 'other',
});
const week = (runOn: string, points: MapsRankPoint[]) => ({ runOn, points, rivals: [] });

describe('mapsRankMoves', () => {
  it('names nothing when no rank moved, or when there is no week before', () => {
    const same = [point('handyman', 0, 4), point('odd jobs', 0, null)];
    expect(mapsRankMoves({ thisWeek: week('2027-01-11', same), lastWeek: week('2027-01-04', same) })).toEqual(
      [],
    );
    expect(mapsRankMoves({ thisWeek: week('2027-01-11', same), lastWeek: null })).toEqual([]);
  });

  it('counts a rise and a fall, coming into the list as a rise and leaving it as a fall', () => {
    const last = week('2027-01-04', [
      point('handyman', 0, 9),
      point('handyman', 1, 3),
      point('handyman', 2, null),
      point('handyman', 3, 5),
      point('carpenter', 0, 2),
    ]);
    const now = week('2027-01-11', [
      point('handyman', 0, 6),
      point('handyman', 1, null),
      point('handyman', 2, 12),
      point('handyman', 3, 5),
      point('carpenter', 0, 2),
    ]);
    expect(mapsRankMoves({ thisWeek: now, lastWeek: last })).toEqual([
      { search: 'handyman', up: 2, down: 1 },
    ]);
  });
});

// HAO-2130 maps-rivals: only business names and figures are kept from a Maps item.
describe('MapsPlaceItem', () => {
  const item = {
    type: 'maps_search',
    place_id: 'ChIJ-invented-1',
    title: 'Invented Repairs Ltd',
    phone: '+447700900123',
    address: '1 Made-up Street, Nottingham NG1 1AA',
    url: 'https://invented.example.invalid',
    rating: { value: 4.9, votes_count: 212, rating_max: 5 },
  };

  it('keeps the place id, name, rating and review count and drops the phone, address and the rest', () => {
    const parsed = MapsPlaceItem.parse(item);
    expect(parsed).toEqual({
      placeId: 'ChIJ-invented-1',
      name: 'Invented Repairs Ltd',
      rating: 4.9,
      reviewCount: 212,
    });
    expect(JSON.stringify(parsed)).not.toMatch(/7700900123|Made-up Street|invalid/);
  });

  it('keeps a business with no rating yet, with the figures null', () => {
    expect(MapsPlaceItem.parse({ ...item, rating: null })).toMatchObject({ rating: null, reviewCount: null });
  });
});

describe('mapsReviewGap', () => {
  const top = [
    { placeId: 'a', name: 'A', rating: 4.9, reviewCount: 212 },
    { placeId: 'b', name: 'B', rating: 4.5, reviewCount: 40 },
  ];
  it('is the leader’s reviews less the profile’s', () => {
    expect(mapsReviewGap({ search: 'handyman', top, own: { rank: 6, rating: 4.8, reviewCount: 27 } })).toBe(
      185,
    );
  });
  it('is null when the profile leads, is not listed or a count is unknown', () => {
    expect(mapsReviewGap({ search: 'x', top, own: { rank: 1, rating: 5, reviewCount: 300 } })).toBeNull();
    expect(mapsReviewGap({ search: 'x', top, own: null })).toBeNull();
    expect(mapsReviewGap({ search: 'x', top, own: { rank: 3, rating: null, reviewCount: null } })).toBeNull();
  });
});
