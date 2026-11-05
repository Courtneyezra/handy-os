/**
 * The town's layout engine (Handy Street, phase 1). Pure: no DOM, no clock, no randomness.
 *
 * Everything the picture needs to know about where things go is worked out here from two inputs: a
 * town config (rows of district codes) and the list of jobs that have earned a house. Growing the
 * town is a change to the config, never to this file: the same code places one district and
 * fourteen.
 *
 * The rules it keeps, each proved by `town.test.ts` on a replayed day at 10, 200 and 1,000 jobs:
 *   - no two houses on one plot;
 *   - a house never moves: a job keeps its plot until it leaves the board;
 *   - nothing that needs a person or is at risk is left off while a calmer house has a plot;
 *   - a handymen's home is never given to a job and never gives way.
 *
 * A plot is not an address. The town is a picture of the work, not a map.
 */

/** One grid unit drawn in isometric: 44 across, 22 down. */
export const TOWN_HW = 44;
export const TOWN_HH = 22;
/** One district cell, road centre to road centre, in grid units. */
export const TOWN_CELL = 14;
export const TOWN_HALF = TOWN_CELL / 2;
/** A house's footprint, in grid units. */
export const TOWN_HOUSE = 1.7;
/** A cell is four quads round a cross of lanes; each quad holds 2 by 2 plots. */
const PLOT_AT = [2.375, 5.125, 8.875, 11.625] as const;
export const TOWN_PLOTS_PER_CELL = PLOT_AT.length * PLOT_AT.length;
/**
 * The plots kept for handymen's homes, in the order they are taken: one by the crossing, one at the
 * front corner and one at each side. Each has its stop on the road or lane in front of it, so a van
 * parked at home is seen and not hidden behind the house. A cell holds at most this many homes.
 */
export const TOWN_HOME_PLOTS = [5, 15, 7, 13] as const;

export type TownPoint = readonly [number, number];

/** A grid point drawn on the screen plane; `z` lifts it. */
export const townIso = (gx: number, gy: number, z = 0): [number, number] => [
  (gx - gy) * TOWN_HW,
  (gx + gy) * TOWN_HH - z,
];

export interface TownPlot {
  /** Its index in the cell, 0 to 15. */
  i: number;
  gx: number;
  gy: number;
  /** Where a van stops for it: the nearest road or lane line. */
  stop: TownPoint;
  /** Which of the two near walls the door is on. */
  door: 'l' | 'r';
  /** Which of the three roof colours it wears. */
  roof: 0 | 1 | 2;
}

export interface TownBox {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export interface TownCell {
  kind: 'district' | 'park';
  code: string;
  col: number;
  row: number;
  ox: number;
  oy: number;
  centre: TownPoint;
  /** The cell's box on the world plane, with headroom for roofs and badges. */
  box: TownBox;
  plots: TownPlot[];
}

/** Rows of district codes as they sit on the board; `''` is a park. */
export interface TownConfig {
  cells: readonly (readonly string[])[];
}

export interface Town {
  cols: number;
  rows: number;
  cells: TownCell[];
  byCode: ReadonlyMap<string, TownCell>;
  districts: TownCell[];
  /** The board's size in grid units. */
  W: number;
  H: number;
  bounds: TownBox;
}

interface StopChoice {
  d: number;
  at: TownPoint;
  front: boolean;
  door: 'l' | 'r';
}

/** Where a van stops for a plot: the nearest road or lane line, and which wall the door is on. */
function stopFor(ox: number, oy: number, px: number, py: number): StopChoice {
  let best: StopChoice | null = null;
  for (const line of [0, TOWN_HALF, TOWN_CELL]) {
    // Only the two near walls are seen, so the door goes on the one that faces the line's way.
    const choices: StopChoice[] = [
      { d: Math.abs(px - line), at: [ox + line, oy + py], front: line > px, door: 'r' },
      { d: Math.abs(py - line), at: [ox + px, oy + line], front: line > py, door: 'l' },
    ];
    for (const c of choices)
      if (!best || c.d < best.d - 1e-9 || (Math.abs(c.d - best.d) < 1e-9 && c.front && !best.front)) best = c;
  }
  return best!;
}

/** The town a config describes. A code used twice is a config mistake and is refused. */
export function buildTown(config: TownConfig): Town {
  const rows = config.cells.length;
  const cols = config.cells[0]?.length ?? 0;
  if (!rows || !cols) throw new RangeError('a town needs at least one cell');
  const cells: TownCell[] = [];
  const byCode = new Map<string, TownCell>();
  config.cells.forEach((row, r) => {
    if (row.length !== cols) throw new RangeError('every row of a town has the same number of cells');
    row.forEach((code, c) => {
      const ox = c * TOWN_CELL;
      const oy = r * TOWN_CELL;
      const centre = townIso(ox + TOWN_HALF, oy + TOWN_HALF);
      const cell: TownCell = {
        kind: code ? 'district' : 'park',
        code: code || `park${c}${r}`,
        col: c,
        row: r,
        ox,
        oy,
        centre,
        box: {
          x0: centre[0] - TOWN_HALF * 2 * TOWN_HW,
          x1: centre[0] + TOWN_HALF * 2 * TOWN_HW,
          y0: centre[1] - TOWN_HALF * 2 * TOWN_HH - 150,
          y1: centre[1] + TOWN_HALF * 2 * TOWN_HH + 30,
        },
        plots: [],
      };
      if (cell.kind === 'district')
        PLOT_AT.forEach((py, j) =>
          PLOT_AT.forEach((px, i) => {
            const stop = stopFor(ox, oy, px, py);
            cell.plots.push({
              i: j * PLOT_AT.length + i,
              gx: ox + px,
              gy: oy + py,
              stop: stop.at,
              door: stop.door,
              roof: ((i * 2 + j * 3 + c + r) % 3) as 0 | 1 | 2,
            });
          }),
        );
      if (byCode.has(cell.code)) throw new RangeError(`the town names ${cell.code} twice`);
      cells.push(cell);
      byCode.set(cell.code, cell);
    });
  });
  const W = cols * TOWN_CELL;
  const H = rows * TOWN_CELL;
  return {
    cols,
    rows,
    cells,
    byCode,
    districts: cells.filter((c) => c.kind === 'district'),
    W,
    H,
    bounds: { x0: townIso(0, H)[0], x1: townIso(W, 0)[0], y0: -160, y1: townIso(W, H)[1] + 40 },
  };
}

/** Deterministic small hash, so a job prefers the same plot every time the day is replayed. */
export function townHash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** A job that has earned a house: where, how pressing (0 is the most), and since when. */
export interface WantedHouse {
  id: string;
  /** The district cell it belongs in. A code the town does not have gets no plot. */
  code: string;
  rank: number;
  since: number;
}

export interface PlotAssignment {
  /** Job id to plot index, in the job's own district. */
  plot: Map<string, number>;
  /** District code to the jobs that are live there with no plot: the signpost's count. */
  over: Map<string, string[]>;
}

/** The ranks that always get a plot while a calmer house has one: needs a person, or at risk. */
export const TOWN_PRESSING_RANK = 1;

/**
 * The add-and-remove rule. `wanted` is every job that has earned a house right now. `prev` is the
 * last answer. `reserved` is the plots kept for homes, by district.
 *   1. A job that already has a plot keeps it: houses never jump.
 *   2. A newcomer takes a free plot in its district, the one its id hashes to or the next free.
 *   3. With no free plot, a job that needs a person or is at risk takes the plot of the least
 *      pressing house there; anything else waits in the overflow.
 *   4. Whatever is in the overflow is counted on the district's signpost and stays in the list.
 */
export function assignPlots(
  town: Town,
  prev: ReadonlyMap<string, number>,
  wanted: readonly WantedHouse[],
  reserved: Readonly<Record<string, readonly number[]>> = {},
): PlotAssignment {
  const next = new Map<string, number>();
  const over = new Map<string, string[]>();
  const byDistrict = new Map<string, WantedHouse[]>();
  for (const w of wanted) {
    const list = byDistrict.get(w.code);
    if (list) list.push(w);
    else byDistrict.set(w.code, [w]);
  }
  /** A home: never given to a job, never gives way. */
  const HOME: WantedHouse = { id: '', code: '', rank: -1, since: 0 };
  for (const cell of town.districts) {
    const list = byDistrict.get(cell.code) ?? [];
    const taken: (WantedHouse | null)[] = new Array<WantedHouse | null>(TOWN_PLOTS_PER_CELL).fill(null);
    for (const p of reserved[cell.code] ?? []) if (p >= 0 && p < TOWN_PLOTS_PER_CELL) taken[p] = HOME;
    const waiting: WantedHouse[] = [];
    for (const w of list) {
      const had = prev.get(w.id);
      if (had !== undefined && had >= 0 && had < TOWN_PLOTS_PER_CELL && taken[had] === null) {
        taken[had] = w;
        next.set(w.id, had);
      } else waiting.push(w);
    }
    waiting.sort((a, b) => a.rank - b.rank || a.since - b.since || (a.id < b.id ? -1 : 1));
    const spill: WantedHouse[] = [];
    for (const w of waiting) {
      const start = townHash(w.id) % TOWN_PLOTS_PER_CELL;
      let at = -1;
      // Five is coprime with sixteen, so the walk visits every plot once.
      for (let k = 0; k < TOWN_PLOTS_PER_CELL; k++) {
        const p = (start + k * 5) % TOWN_PLOTS_PER_CELL;
        if (taken[p] === null) {
          at = p;
          break;
        }
      }
      if (at < 0 && w.rank <= TOWN_PRESSING_RANK) {
        let worst = -1;
        taken.forEach((t, p) => {
          if (!t || t.rank <= TOWN_PRESSING_RANK) return;
          const held = worst < 0 ? null : taken[worst]!;
          if (!held || t.rank > held.rank || (t.rank === held.rank && t.since > held.since)) worst = p;
        });
        if (worst >= 0) {
          const out = taken[worst]!;
          spill.push(out);
          next.delete(out.id);
          at = worst;
        }
      }
      if (at < 0) {
        spill.push(w);
        continue;
      }
      taken[at] = w;
      next.set(w.id, at);
    }
    if (spill.length)
      over.set(
        cell.code,
        spill.map((w) => w.id),
      );
  }
  return { plot: next, over };
}

/**
 * Level of detail, from the zoom alone (screen pixels to one world pixel). The small overlap
 * between `up` and `down` stops the picture flickering at a boundary.
 */
export const TOWN_LOD = { town: 0, district: 1, street: 2 } as const;
export type TownLod = (typeof TOWN_LOD)[keyof typeof TOWN_LOD];
export const TOWN_LOD_UP = [0.36, 0.95] as const;
const LOD_DOWN = [0.32, 0.86] as const;

export function lodFor(zoom: number, was?: TownLod | null): TownLod {
  let l: number = was ?? (zoom >= TOWN_LOD_UP[1] ? 2 : zoom >= TOWN_LOD_UP[0] ? 1 : 0);
  while (l < 2 && zoom >= TOWN_LOD_UP[l as 0 | 1]) l++;
  while (l > 0 && zoom < LOD_DOWN[(l - 1) as 0 | 1]) l--;
  return l as TownLod;
}

/** Where the camera looks (world pixels) and how close (screen pixels to one world pixel). */
export interface TownCamera {
  x: number;
  y: number;
  z: number;
}

/** The cells any part of which is on screen. Nothing outside them is drawn above town level. */
export function visibleCells(town: Town, cam: TownCamera, vw: number, vh: number): TownCell[] {
  const hw = vw / 2 / cam.z;
  const hh = vh / 2 / cam.z;
  // Roofs and badges stand up to 150 above the ground, so look that far below the screen too.
  const x0 = cam.x - hw;
  const x1 = cam.x + hw;
  const y0 = cam.y - hh;
  const y1 = cam.y + hh + 150;
  const a = TOWN_HALF * 2 * TOWN_HW;
  const b = TOWN_HALF * 2 * TOWN_HH;
  // A cell is a diamond: it is on screen when the nearest point of the screen is inside it.
  return town.cells.filter((c) => {
    const px = Math.min(x1, Math.max(x0, c.centre[0]));
    const py = Math.min(y1, Math.max(y0, c.centre[1]));
    return Math.abs(px - c.centre[0]) / a + Math.abs(py - c.centre[1]) / b <= 1;
  });
}

/** The zoom and centre that show a box whole. */
export function fitTown(box: TownBox, vw: number, vh: number, pad = 0.94): TownCamera {
  const w = box.x1 - box.x0;
  const h = box.y1 - box.y0;
  return { x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2, z: Math.min((vw * pad) / w, (vh * pad) / h) };
}

/** One cell's box, close enough to fill a screen with it. */
export const cellBox = (c: TownCell): TownBox => ({
  x0: c.box.x0,
  x1: c.box.x1,
  y0: c.centre[1] - TOWN_HALF * 2 * TOWN_HH - 90,
  y1: c.centre[1] + TOWN_HALF * 2 * TOWN_HH + 20,
});

/** The cell a grid point is in. */
export function cellAt(town: Town, gx: number, gy: number): TownCell {
  const c = Math.min(town.cols - 1, Math.max(0, Math.floor(gx / TOWN_CELL)));
  const r = Math.min(town.rows - 1, Math.max(0, Math.floor(gy / TOWN_CELL)));
  return town.cells[r * town.cols + c]!;
}

export interface TownRoute {
  pts: TownPoint[];
  seg: number[];
  len: number;
}

export type VanFace = 'x1' | 'x-1' | 'y1' | 'y-1';

/**
 * A van's way between two stops. Roads and lanes are every line at a multiple of half a cell, so
 * the way is: along the line you are on to a crossing, an L across the lattice, and along the
 * last line to the stop. There is no route table to maintain.
 */
export function townRoute(a: TownPoint, b: TownPoint): TownRoute {
  if (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) < 1e-6) return { pts: [a], seg: [], len: 0 };
  const onV = (p: TownPoint) => Math.abs(p[0] / TOWN_HALF - Math.round(p[0] / TOWN_HALF)) < 1e-6;
  const snap = (p: TownPoint, to: TownPoint): TownPoint => {
    if (onV(p)) {
      const lo = Math.floor(p[1] / TOWN_HALF) * TOWN_HALF;
      const hi = lo + TOWN_HALF;
      return [p[0], Math.abs(to[1] - lo) < Math.abs(to[1] - hi) ? lo : hi];
    }
    const lo = Math.floor(p[0] / TOWN_HALF) * TOWN_HALF;
    const hi = lo + TOWN_HALF;
    return [Math.abs(to[0] - lo) < Math.abs(to[0] - hi) ? lo : hi, p[1]];
  };
  const a1 = snap(a, b);
  const b1 = snap(b, a);
  const all: TownPoint[] = [a, a1, [b1[0], a1[1]], b1, b];
  // A stop already on a crossing, or two stops on one line, repeat a point: each is kept once.
  const way: TownPoint[] = [];
  for (const p of all) {
    const last = way[way.length - 1];
    if (!last || Math.abs(p[0] - last[0]) + Math.abs(p[1] - last[1]) > 1e-6) way.push(p);
  }
  let len = 0;
  const seg: number[] = [];
  for (let i = 1; i < way.length; i++) {
    const d = Math.abs(way[i]![0] - way[i - 1]![0]) + Math.abs(way[i]![1] - way[i - 1]![1]);
    seg.push(d);
    len += d;
  }
  return { pts: way, seg, len };
}

/** The point a share `p` (0 to 1) of the way along a route, and which way the van faces there. */
export function alongRoute(route: TownRoute, p: number): { x: number; y: number; face: VanFace } {
  const first = route.pts[0]!;
  if (route.pts.length < 2) return { x: first[0], y: first[1], face: 'x1' };
  let d = Math.min(1, Math.max(0, p)) * route.len;
  for (let i = 0; i < route.seg.length; i++) {
    const length = route.seg[i]!;
    if (d <= length || i === route.seg.length - 1) {
      const f = length ? Math.min(1, d / length) : 0;
      const [x0, y0] = route.pts[i]!;
      const [x1, y1] = route.pts[i + 1]!;
      return {
        x: x0 + (x1 - x0) * f,
        y: y0 + (y1 - y0) * f,
        face: x1 !== x0 ? (x1 > x0 ? 'x1' : 'x-1') : y1 > y0 ? 'y1' : 'y-1',
      };
    }
    d -= length;
  }
  const last = route.pts[route.pts.length - 1]!;
  return { x: last[0], y: last[1], face: 'x1' };
}

/**
 * The van rule. Above this many vans in one area (a district) they are drawn as one van with a
 * count; at town level they are always a count on the tile.
 */
export const TOWN_VANS_SHOWN_PER_AREA = 4;

export function groupVans<V extends { area: string }>(
  vans: readonly V[],
  lod: TownLod,
): { single: V[]; groups: { area: string; vans: V[] }[] } {
  const areas = new Map<string, V[]>();
  for (const v of vans) {
    const list = areas.get(v.area);
    if (list) list.push(v);
    else areas.set(v.area, [v]);
  }
  const out: { single: V[]; groups: { area: string; vans: V[] }[] } = { single: [], groups: [] };
  for (const [area, list] of areas) {
    if (lod === TOWN_LOD.town || list.length > TOWN_VANS_SHOWN_PER_AREA)
      out.groups.push({ area, vans: list });
    else out.single.push(...list);
  }
  return out;
}
