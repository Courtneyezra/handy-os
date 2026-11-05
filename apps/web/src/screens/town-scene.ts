/**
 * The street's scene (Handy Street, phase 1): the town read, folded and placed, as the drawing takes it.
 *
 * Phase 1 is one district: the whole business in one cell of sixteen plots. The layout engine and the
 * picture reducer are the ones the whole town will use (@handy-os/domain); what is one cell here is a
 * config of one cell, not a different engine. Everything here is pure: the same state, clock and
 * earlier plots give the same scene.
 *
 * There is no office and no yard: the business has no premises. Each district a handyman is based in
 * has one amber-roofed home on the street, labelled with the district and the van numbers, and his
 * van starts and ends its day outside it. A home is a district, never an address.
 */
import type { TownEvent } from '@handy-os/contracts';
import {
  alongRoute,
  assignPlots,
  buildTown,
  cellBox,
  driveShare,
  fitTown,
  groupVans,
  homesOf,
  pictureAt,
  TOWN_CELL,
  TOWN_HALF,
  TOWN_HH,
  TOWN_HOME_PLOTS,
  TOWN_HOUSE,
  TOWN_HW,
  TOWN_LOD,
  townCounts,
  townRoute,
  vansAt,
  type TownClock,
  type TownHome,
  type TownHouse,
  type TownPoint,
  type TownRiskKind,
  type TownStage,
  type TownState,
  type TownVan,
} from '@handy-os/domain';
import type {
  TownGrid,
  TownPictureCell,
  TownPictureHome,
  TownPictureHouse,
  TownPictureVan,
} from '@handy-os/ui';

/** The one cell of phase 1. */
export const STREET = 'STREET';
const TOWN = buildTown({ cells: [[STREET]] });
const CELL = TOWN.byCode.get(STREET)!;

export const TOWN_GRID: TownGrid = { hw: TOWN_HW, hh: TOWN_HH, house: TOWN_HOUSE };
export const TOWN_BOARD = { w: TOWN.W, h: TOWN.H, cols: TOWN.cols, rows: TOWN.rows };

export const TOWN_STAGE_WORDS: Record<TownStage, string> = {
  enquiry: 'Enquiry',
  scoping: 'Scoping',
  quoting: 'Quote being drafted',
  matching: 'Finding a handyman',
  checking: 'Handyman checking the quote',
  sent: 'Quote sent',
  viewed: 'Quote opened',
  accepted: 'Accepted, no date yet',
  booked_later: 'Booked',
  booked: 'Booked for today',
  en_route: 'On the way',
  on_site: 'On site',
  finished: 'Work finished',
  paid: 'Paid',
};

/** Why a job is at risk: the word on the house, and the sentence on its card. */
export const TOWN_RISK_WORDS: Record<TownRiskKind, { short: string; long: string }> = {
  unassigned: { short: 'Unassigned', long: 'The offer ran out of time and nobody holds the job.' },
  late: { short: 'Late', long: 'The booked start has passed and he has not set off.' },
  waiting: { short: 'Waiting', long: 'The customer has waited for a person longer than the desk allows.' },
  unpaid: { short: 'Unpaid', long: 'The balance is past the day it fell due.' },
};

/** The exceptions that cannot wait: their house pulses. */
const PULSING: readonly string[] = ['escalation', 'complaint'];

/** The camera that shows the one cell whole in a stage this size, and how much detail fits. */
export function streetCamera(width: number, height: number) {
  // A little more room below than a cell among others needs: here the board's front edge is in view.
  const box = cellBox(CELL);
  const camera = fitTown({ ...box, y1: box.y1 + 24 }, width, height, 0.96);
  // One cell is drawn close up wherever a caption can be read; the far levels are the whole town's.
  const detail: 'district' | 'street' = camera.z >= 0.6 ? 'street' : 'district';
  return { camera, detail };
}

export interface TownScene {
  cells: TownPictureCell[];
  houses: TownPictureHouse[];
  homes: TownPictureHome[];
  vans: TownPictureVan[];
  /** The plots as assigned, to hand back next time: a house never moves. */
  plots: Map<string, number>;
  /** Every job with a picture, by id: what a card reads. */
  jobs: Map<string, TownHouse>;
  /** Every van, by handyman. */
  fleet: Map<string, TownVan>;
  /** The jobs live with no plot, most pressing first. */
  over: TownHouse[];
  counts: { live: number; needs: number; risk: number };
}

const vanWords = (vans: readonly number[]): string =>
  vans.length === 1 ? `Van ${vans[0]}` : `${vans.length} vans`;

export const homeLabel = (home: TownHome): string => {
  const where = home.unset
    ? 'Area not set'
    : home.districts.length === 1
      ? home.districts[0]!
      : `${home.districts.length} areas`;
  return `${where} · ${vanWords(home.vans)}`;
};

const list = (items: readonly (string | number)[]): string =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

/** What a house is, in words: a street and a district at most, its stage, and why it wants looking at. */
export function houseName(house: TownHouse, van: number | null, kindWords: (kind: string) => string): string {
  const where = [house.street ?? 'A job', house.district].filter(Boolean).join(', ');
  const why = house.needs
    ? ` Needs you: ${kindWords(house.needs.kind).toLowerCase()}.`
    : house.risk
      ? ` At risk: ${TOWN_RISK_WORDS[house.risk.kind].short.toLowerCase()}.`
      : '';
  return `${where}: ${TOWN_STAGE_WORDS[house.stage]}.${why}${van === null ? '' : ` Van ${van}.`}`;
}

const onVertical = (p: TownPoint) => Math.abs(p[0] / TOWN_HALF - Math.round(p[0] / TOWN_HALF)) < 1e-6;

export function sceneOf(
  state: TownState<TownEvent>,
  clock: TownClock,
  earlier: ReadonlyMap<string, number>,
  options: { detail: 'district' | 'street'; kindWords: (kind: string) => string },
): TownScene {
  const full = options.detail === 'street';
  const pictures = pictureAt(state, clock);
  const jobs = new Map(pictures.map((house) => [house.jobId, house]));
  const vanOf = new Map(state.handymen.map((h) => [h.handymanId, h.van]));

  const bases = homesOf(state.handymen, TOWN_HOME_PLOTS.length);
  // Every home plot is kept from jobs, taken or not: a handyman based somewhere new gets a home
  // without a house having to move for it.
  const homePlots = TOWN_HOME_PLOTS;
  const wanted = pictures.flatMap((house) =>
    house.rank === null ? [] : [{ id: house.jobId, code: STREET, rank: house.rank, since: house.since }],
  );
  const assigned = assignPlots(TOWN, earlier, wanted, { [STREET]: [...homePlots] });

  const houses: TownPictureHouse[] = [];
  for (const [jobId, index] of assigned.plot) {
    const house = jobs.get(jobId)!;
    const plot = CELL.plots[index]!;
    const flag = house.needs
      ? options.kindWords(house.needs.kind)
      : house.risk
        ? TOWN_RISK_WORDS[house.risk.kind].short
        : null;
    // Close up every house is named by its street; further out only what needs a person is.
    const caption = full
      ? [house.street ?? house.district, flag].filter(Boolean).join('  ·  ')
      : house.needs
        ? flag
        : null;
    houses.push({
      id: jobId,
      plot: `${STREET}:${index}`,
      gx: plot.gx,
      gy: plot.gy,
      door: plot.door,
      roof: plot.roof,
      stage: house.stage,
      state: house.needs ? 'needs' : house.risk ? 'risk' : 'live',
      pulse: !!house.needs && PULSING.includes(house.needs.kind),
      ...(caption ? { caption: caption.toUpperCase() } : {}),
      name: houseName(
        house,
        house.handymanId ? (vanOf.get(house.handymanId) ?? null) : null,
        options.kindWords,
      ),
    });
  }

  const homes: TownPictureHome[] = bases.map((home, i) => {
    const plot = CELL.plots[homePlots[i]!]!;
    const where = home.unset ? 'with no area set' : `based in ${list(home.districts)}`;
    return {
      id: `home:${i}`,
      plot: `${STREET}:${plot.i}`,
      gx: plot.gx,
      gy: plot.gy,
      door: plot.door,
      label: homeLabel(home),
      name: `Handymen ${where}: ${home.vans.length === 1 ? 'van' : 'vans'} ${list(home.vans)}.`,
    };
  });

  const fleet = new Map<string, TownVan>();
  const homeStop = (van: TownVan): { stop: TownPoint; home: number } => {
    const home = bases.findIndex((base) => base.vans.includes(van.van));
    const plot = home < 0 ? null : CELL.plots[homePlots[home]!];
    return { stop: plot?.stop ?? [CELL.ox + TOWN_HALF, CELL.oy + TOWN_HALF], home };
  };
  const jobStop = (jobId: string | null): TownPoint => {
    const index = jobId === null ? undefined : assigned.plot.get(jobId);
    return index === undefined ? [CELL.ox + TOWN_HALF, CELL.oy + TOWN_HALF] : CELL.plots[index]!.stop;
  };
  const whereabouts = vansAt(state, clock).map((van) => {
    fleet.set(van.handymanId, van);
    // Vans out on a job are each their own area; the ones at home share their home's.
    return { van, area: van.mode === 'home' ? `home:${homeStop(van).home}` : `out:${van.handymanId}` };
  });
  const grouped = groupVans(whereabouts, TOWN_LOD.district);
  const vans: TownPictureVan[] = [];
  const bays = new Map<string, number>();
  for (const { van, area } of grouped.single) {
    const { stop } = homeStop(van);
    if (van.mode === 'home') {
      const size = whereabouts.filter((other) => other.area === area).length;
      const bay = bays.get(area) ?? 0;
      bays.set(area, bay + 1);
      const along = (bay - (size - 1) / 2) * 1.1;
      const vertical = onVertical(stop);
      vans.push({
        id: van.handymanId,
        gx: stop[0] + (vertical ? 0 : along),
        gy: stop[1] + (vertical ? along : 0),
        face: vertical ? 'y1' : 'x1',
        number: van.van,
        name: `Van ${van.van}, at home.`,
      });
      continue;
    }
    const to = jobStop(van.jobId);
    const street = (van.jobId && jobs.get(van.jobId)?.street) || 'a job';
    if (van.mode === 'site') {
      vans.push({
        id: van.handymanId,
        gx: to[0],
        gy: to[1],
        face: onVertical(to) ? 'y1' : 'x1',
        number: van.van,
        name: `Van ${van.van}, on site at ${street}.`,
      });
      continue;
    }
    const spot = alongRoute(townRoute(stop, to), driveShare(van.setOffAt, clock.now));
    vans.push({
      id: van.handymanId,
      gx: spot.x,
      gy: spot.y,
      face: spot.face,
      number: van.van,
      moving: true,
      name: `Van ${van.van}, on the way to ${street}.`,
    });
  }
  for (const group of grouped.groups) {
    const first = group.vans[0]!;
    const { stop } = homeStop(first.van);
    vans.push({
      id: group.area,
      gx: stop[0],
      gy: stop[1],
      face: onVertical(stop) ? 'y1' : 'x1',
      number: group.vans.length,
      group: true,
      name: `${group.vans.length} vans at home.`,
    });
  }

  const overIds = assigned.over.get(STREET) ?? [];
  const over = overIds
    .map((id) => jobs.get(id)!)
    .sort((a, b) => (a.rank ?? 9) - (b.rank ?? 9) || a.since - b.since || (a.jobId < b.jobId ? -1 : 1));
  const counts = townCounts(pictures);
  return {
    cells: [
      {
        code: STREET,
        kind: 'district',
        label: 'All areas',
        ox: CELL.ox,
        oy: CELL.oy,
        size: TOWN_CELL,
        plots: CELL.plots,
        live: counts.live,
        over: over.length,
      },
    ],
    houses,
    homes,
    vans,
    plots: assigned.plot,
    jobs,
    fleet,
    over,
    counts,
  };
}
