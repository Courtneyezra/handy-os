/**
 * The street (Handy Street, phase 1): the drawing of the town, and nothing else.
 *
 * One SVG. No filter, no blur and no drop shadow anywhere: a glow is a plain gradient. It is handed
 * things already placed, in grid units, by the screen that owns the layout engine; it decides no
 * position and reads no data. Only what it is handed exists as elements, so the screen's cull is
 * the picture's cost.
 *
 * Motion is in `town.css` and stops under `prefers-reduced-motion`: vans glide between the places
 * they are given, and only a house that needs a person now pulses.
 *
 * What it can show of a place or a person is what it is given: a caption (a street's name), a
 * district's label and a van's number.
 */
import { memo, type KeyboardEvent, type ReactNode } from 'react';

/** The stages a house's badge can show. The same words as the picture reducer's. */
export type TownPictureStage =
  | 'enquiry'
  | 'scoping'
  | 'quoting'
  | 'matching'
  | 'checking'
  | 'sent'
  | 'viewed'
  | 'accepted'
  | 'booked_later'
  | 'booked'
  | 'en_route'
  | 'on_site'
  | 'finished'
  | 'paid';

/** One grid unit on the screen plane, and a house's footprint in grid units. */
export interface TownGrid {
  hw: number;
  hh: number;
  house: number;
}

export interface TownPictureCell {
  code: string;
  kind: 'district' | 'park';
  /** The words on its name plate; none for a park. */
  label?: string;
  ox: number;
  oy: number;
  /** Its size in grid units. */
  size: number;
  plots: readonly { i: number; gx: number; gy: number }[];
  /** How many jobs are live in it, housed or not. */
  live: number;
  /** How many are live with no plot: the signpost's count. */
  over: number;
}

export interface TownPictureHouse {
  id: string;
  /** The plot it stands on, as `<cell code>:<plot index>`. */
  plot: string;
  gx: number;
  gy: number;
  door: 'l' | 'r';
  roof: 0 | 1 | 2;
  stage: TownPictureStage;
  /** Needs a person, at risk, or neither. */
  state: 'needs' | 'risk' | 'live';
  /** Needs a person this minute: the glow pulses. */
  pulse?: boolean;
  /** The words under the house; none leaves it unlabelled. */
  caption?: string;
  /** What a screen reader and a tooltip say of it. */
  name: string;
}

export interface TownPictureHome {
  id: string;
  plot: string;
  gx: number;
  gy: number;
  door: 'l' | 'r';
  label: string;
  name: string;
}

export type TownVanFace = 'x1' | 'x-1' | 'y1' | 'y-1';

export interface TownPictureVan {
  id: string;
  gx: number;
  gy: number;
  face: TownVanFace;
  /** The van's number, or a count of vans for a group drawn as one. */
  number: number;
  /** A group of vans drawn as one: `number` is how many. */
  group?: boolean;
  moving?: boolean;
  name: string;
}

export interface TownPictureProps {
  grid: TownGrid;
  /** The board's size in grid units. */
  board: { w: number; h: number; cols: number; rows: number };
  cells: readonly TownPictureCell[];
  houses: readonly TownPictureHouse[];
  homes: readonly TownPictureHome[];
  vans: readonly TownPictureVan[];
  /** Where the camera looks, in world pixels, and how close. */
  camera: { x: number; y: number; z: number };
  width: number;
  height: number;
  /** Street level draws doors, windows, every caption and the handyman at the door. */
  detail: 'district' | 'street';
  /** A wall screen: nothing can be pressed. */
  tv?: boolean;
  /** What the picture is, for a screen reader. */
  label: string;
  onOpenHouse?: (id: string) => void;
  onOpenHome?: (id: string) => void;
  onOpenVan?: (id: string) => void;
  onOpenOverflow?: (cell: string) => void;
}

type Pt = readonly [number, number];
type Project = (gx: number, gy: number, z?: number) => Pt;

const Z0 = 5;
const WALL = 42;
const RISE = 23;
const NAVY = '#1B2A4A';

const f1 = (n: number) => n.toFixed(1);
const pts = (list: readonly Pt[]) => list.map((p) => `${f1(p[0])},${f1(p[1])}`).join(' ');
const at = (p: Pt) => `translate(${f1(p[0])} ${f1(p[1])})`;

const projector =
  (grid: TownGrid): Project =>
  (gx, gy, z = 0) => [(gx - gy) * grid.hw, (gx + gy) * grid.hh - z];

interface Shape {
  points: string;
  fill?: string;
  className?: string;
  edge?: boolean;
}

const Shapes = ({ shapes }: { shapes: readonly Shape[] }) => (
  <>
    {shapes.map((shape, i) => (
      <polygon
        key={i}
        points={shape.points}
        fill={shape.fill}
        className={shape.className}
        {...(shape.edge ? { stroke: '#C3CCD9', strokeWidth: 1, strokeLinejoin: 'round' as const } : {})}
      />
    ))}
  </>
);

/** A box's three seen faces: left wall, right wall, top. */
function box(
  P: Project,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  z0: number,
  z1: number,
  c: { l: string; r: string; t: string },
): Shape[] {
  return [
    { points: pts([P(x0, y1, z0), P(x1, y1, z0), P(x1, y1, z1), P(x0, y1, z1)]), fill: c.l },
    { points: pts([P(x1, y1, z0), P(x1, y0, z0), P(x1, y0, z1), P(x1, y1, z1)]), fill: c.r },
    { points: pts([P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1)]), fill: c.t },
  ];
}

/** Navy, two slates, and amber for a handymen's home. */
const ROOFS = [
  ['#2E4373', '#1B2A4A'],
  ['#52627A', '#334155'],
  ['#7486A0', '#56677F'],
  ['#F5A623', '#DB8F14'],
] as const;
const WALL_LIT = '#FFFFFF';
const WALL_SHADE = '#E6EBF2';

const houseCache = new Map<string, Shape[]>();

/** A house, drawn round its own centre. `full` adds the door and the windows. */
function houseShapes(grid: TownGrid, door: 'l' | 'r', roof: 0 | 1 | 2 | 3, full: boolean): Shape[] {
  const key = `${grid.hw}:${grid.hh}:${grid.house}:${door}${roof}${full ? 'f' : 's'}`;
  const cached = houseCache.get(key);
  if (cached) return cached;
  const P = projector(grid);
  const size = grid.house;
  const a = size / 2;
  const [x0, x1, y0, y1] = [-a, a, -a, a];
  const z = Z0;
  const h = WALL;
  const r = RISE;
  const scale = WALL / 54;
  const [lit, shade] = ROOFS[roof];
  const o = 0.12;
  const drop = (r * o) / a;
  const quad = (side: 'l' | 'r', p: number, q: number, za: number, zb: number): Pt[] =>
    side === 'l'
      ? [
          P(x0 + p * size, y1, za),
          P(x0 + q * size, y1, za),
          P(x0 + q * size, y1, zb),
          P(x0 + p * size, y1, zb),
        ]
      : [
          P(x1, y1 - p * size, za),
          P(x1, y1 - q * size, za),
          P(x1, y1 - q * size, zb),
          P(x1, y1 - p * size, zb),
        ];
  const shapes: Shape[] = [
    {
      className: 'hs-town-shade',
      points: pts([
        P(x0 + 0.3, y1 + 0.25, Z0),
        P(x1 + 0.7, y1 + 0.25, Z0),
        P(x1 + 0.7, y0 + 0.5, Z0),
        P(x1, y0, Z0),
        P(x0, y1, Z0),
      ]),
    },
  ];
  if (door === 'l')
    shapes.push(
      {
        points: pts([P(x1, y1, z), P(x1, y0, z), P(x1, y0, z + h), P(x1, 0, z + h + r), P(x1, y1, z + h)]),
        fill: WALL_SHADE,
        edge: true,
      },
      {
        points: pts([P(x0, y1, z), P(x1, y1, z), P(x1, y1, z + h), P(x0, y1, z + h)]),
        fill: WALL_LIT,
        edge: true,
      },
      {
        points: pts([P(x0, y0, z + h), P(x1, y0, z + h), P(x1, 0, z + h + r), P(x0, 0, z + h + r)]),
        fill: shade,
      },
      {
        points: pts([
          P(x0 - o, y1 + o, z + h - drop),
          P(x1 + o, y1 + o, z + h - drop),
          P(x1 + o, 0, z + h + r),
          P(x0 - o, 0, z + h + r),
        ]),
        fill: lit,
      },
    );
  else
    shapes.push(
      {
        points: pts([P(x1, y1, z), P(x1, y0, z), P(x1, y0, z + h), P(x1, y1, z + h)]),
        fill: WALL_SHADE,
        edge: true,
      },
      {
        points: pts([P(x0, y1, z), P(x1, y1, z), P(x1, y1, z + h), P(0, y1, z + h + r), P(x0, y1, z + h)]),
        fill: WALL_LIT,
        edge: true,
      },
      {
        points: pts([P(x0, y0, z + h), P(x0, y1, z + h), P(0, y1, z + h + r), P(0, y0, z + h + r)]),
        fill: lit,
      },
      {
        points: pts([
          P(x1 + o, y0 - o, z + h - drop),
          P(x1 + o, y1 + o, z + h - drop),
          P(0, y1 + o, z + h + r),
          P(0, y0 - o, z + h + r),
        ]),
        fill: shade,
      },
    );
  if (full) {
    const other = door === 'l' ? 'r' : 'l';
    const [low, high] = [z + 20 * scale, z + 41 * scale];
    shapes.push(
      { points: pts(quad(door, 0.4, 0.6, z, z + 28 * scale)), fill: NAVY },
      { points: pts(quad(door, 0.1, 0.29, low, high)), className: 'hs-town-win' },
      { points: pts(quad(door, 0.71, 0.9, low, high)), className: 'hs-town-win' },
      { points: pts(quad(other, 0.16, 0.4, low, high)), className: 'hs-town-win' },
      { points: pts(quad(other, 0.6, 0.84, low, high)), className: 'hs-town-win' },
    );
  }
  houseCache.set(key, shapes);
  return shapes;
}

interface VanSprite {
  body: Shape[];
  wheels: Pt[];
  top: Pt;
}
const vanCache = new Map<string, VanSprite>();

/** One van, drawn for the way it faces. */
function vanSprite(grid: TownGrid, face: TownVanFace): VanSprite {
  const key = `${grid.hw}:${grid.hh}:${face}`;
  const cached = vanCache.get(key);
  if (cached) return cached;
  const P = projector(grid);
  const axis = face[0] as 'x' | 'y';
  const sign = Number(face.slice(1));
  const [length, width, cab, z0, cargoHeight, cabHeight] = [1.0, 0.5, 0.34, 4, 27, 19];
  const span = (u0: number, u1: number): [number, number] => (sign > 0 ? [u0, u1] : [-u1, -u0]);
  const part = (u: [number, number], zt: number) => {
    const [a, b] = span(u[0], u[1]);
    return axis === 'x'
      ? { x0: a, x1: b, y0: -width / 2, y1: width / 2, zt }
      : { x0: -width / 2, x1: width / 2, y0: a, y1: b, zt };
  };
  const cargo = part([-length / 2, length / 2 - cab], z0 + cargoHeight);
  const front = part([length / 2 - cab, length / 2], z0 + cabHeight);
  const draw = (b: typeof cargo, isCab: boolean): Shape[] => {
    const out = box(P, b.x0, b.y0, b.x1, b.y1, z0, b.zt, { l: '#F5A623', r: '#DB8F14', t: '#FBBF24' });
    if (isCab) {
      const [za, zb, w, d] = [z0 + cabHeight * 0.42, z0 + cabHeight * 0.88, b.x1 - b.x0, b.y1 - b.y0];
      out.push(
        {
          points: pts([
            P(b.x0 + w * 0.14, b.y1, za),
            P(b.x1 - w * 0.14, b.y1, za),
            P(b.x1 - w * 0.14, b.y1, zb),
            P(b.x0 + w * 0.14, b.y1, zb),
          ]),
          fill: '#EAF0F7',
        },
        {
          points: pts([
            P(b.x1, b.y1 - d * 0.14, za),
            P(b.x1, b.y0 + d * 0.14, za),
            P(b.x1, b.y0 + d * 0.14, zb),
            P(b.x1, b.y1 - d * 0.14, zb),
          ]),
          fill: '#D5DEE9',
        },
      );
    }
    return out;
  };
  // The part further from the eye is drawn first.
  const cargoFirst = cargo.x0 + cargo.y0 < front.x0 + front.y0;
  const wheel = (u: number): Pt => {
    const [uu] = span(u, u);
    return axis === 'x' ? P(uu, width / 2, 4) : P(width / 2, uu, 4);
  };
  const sprite: VanSprite = {
    body: cargoFirst
      ? [...draw(cargo, false), ...draw(front, true)]
      : [...draw(front, true), ...draw(cargo, false)],
    wheels: [wheel(-0.28), wheel(0.3)],
    top: P((cargo.x0 + cargo.x1) / 2, (cargo.y0 + cargo.y1) / 2, cargo.zt),
  };
  vanCache.set(key, sprite);
  return sprite;
}

type IconName =
  | 'chat'
  | 'photo'
  | 'board'
  | 'person'
  | 'pencil'
  | 'envelope'
  | 'eye'
  | 'pin'
  | 'van'
  | 'hammer'
  | 'tick'
  | 'coin';

const ICONS: Record<IconName, ReactNode> = {
  chat: (
    <>
      <path d="M5 5.5h14a2 2 0 0 1 2 2V15a2 2 0 0 1-2 2h-7.5L7 20.5V17H5a2 2 0 0 1-2-2V7.5a2 2 0 0 1 2-2z" />
      <g stroke="none" fill="currentColor">
        <circle cx="8.3" cy="11.3" r="1.25" />
        <circle cx="12" cy="11.3" r="1.25" />
        <circle cx="15.7" cy="11.3" r="1.25" />
      </g>
    </>
  ),
  photo: (
    <>
      <rect x="3" y="6.5" width="18" height="13" rx="2.2" />
      <path d="M8.5 6.5 10 4h4l1.5 2.5" />
      <circle cx="12" cy="13" r="3.2" />
    </>
  ),
  board: (
    <>
      <rect x="4" y="3.5" width="16" height="11.5" rx="1.6" />
      <path d="M8.5 15 6.5 21M15.5 15l2 6M12 15v4" />
      <path d="M7.5 11.5l3-3.2 2.6 2 3.4-3.6" />
    </>
  ),
  person: (
    <>
      <circle cx="12" cy="8.2" r="3.4" />
      <path d="M5 20.5a7 7 0 0 1 14 0" />
    </>
  ),
  pencil: (
    <>
      <path d="M4 20l1-4.2L16 4.8l3.2 3.2L8.2 19z" />
      <path d="M13.8 7l3.2 3.2" />
    </>
  ),
  envelope: (
    <>
      <rect x="3" y="5.5" width="18" height="13" rx="2.2" />
      <path d="M3.5 7.5 12 13.5l8.5-6" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12S6.3 6 12 6s9.5 6 9.5 6-3.8 6-9.5 6-9.5-6-9.5-6z" />
      <circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" />
    </>
  ),
  pin: (
    <>
      <rect x="4" y="5" width="16" height="15" rx="2.2" />
      <path d="M4 10h16M8.5 3v4M15.5 3v4" />
      <path d="M9 15l2.2 2.2 4-4.2" />
    </>
  ),
  van: (
    <>
      <path d="M2.5 7h11v9.5h-11zM13.5 10.5h4l3 3v3h-7z" />
      <circle cx="7" cy="17.5" r="1.9" fill="currentColor" stroke="none" />
      <circle cx="17" cy="17.5" r="1.9" fill="currentColor" stroke="none" />
    </>
  ),
  hammer: (
    <g className="hs-town-tap">
      <path d="M5 20.5 13.5 10" />
      <path d="M10.5 6.5l4-3.3 6 6.5-2.6 2.2-2-2.2-2.6 1.9z" fill="currentColor" />
    </g>
  ),
  tick: <path d="M5 12.8l4.6 4.6L19.2 7" strokeWidth="2.6" />,
  coin: (
    <>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M15 9.2a2.7 2.7 0 0 0-5.2 1v5.6M8.3 15.8h7M8.3 12.4h4.6" strokeWidth="1.7" />
    </>
  ),
};

const Icon = ({ name, size }: { name: IconName; size: number }) => (
  <g
    transform={`scale(${size / 24}) translate(-12 -12)`}
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {ICONS[name]}
  </g>
);

type Tone = 'live' | 'soft' | 'plain' | 'lit' | 'good' | 'amber';

/** The badge over a house for each stage. Green only ever means good. */
const BADGE: Record<TownPictureStage, { icon: IconName; tone: Tone }> = {
  enquiry: { icon: 'chat', tone: 'live' },
  scoping: { icon: 'photo', tone: 'live' },
  quoting: { icon: 'board', tone: 'live' },
  matching: { icon: 'person', tone: 'soft' },
  checking: { icon: 'pencil', tone: 'soft' },
  sent: { icon: 'envelope', tone: 'plain' },
  viewed: { icon: 'eye', tone: 'lit' },
  accepted: { icon: 'tick', tone: 'lit' },
  booked_later: { icon: 'pin', tone: 'good' },
  booked: { icon: 'pin', tone: 'plain' },
  en_route: { icon: 'van', tone: 'amber' },
  on_site: { icon: 'hammer', tone: 'amber' },
  finished: { icon: 'tick', tone: 'good' },
  paid: { icon: 'coin', tone: 'good' },
};

/** A thing that can be pressed, unless nothing can (a wall screen) or nothing would happen. */
function pressable(name: string, onOpen: (() => void) | undefined) {
  if (!onOpen) return { 'aria-label': name, role: 'img' as const };
  return {
    'aria-label': name,
    role: 'button' as const,
    tabIndex: 0,
    onClick: onOpen,
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      onOpen();
    },
  };
}

/** The handyman at the door of a house he is working in. */
const Worker = () => (
  <>
    <ellipse cx="2" cy="0" rx="10" ry="4.6" fill={NAVY} opacity=".14" />
    <rect x="-7.5" y="-25" width="15" height="24" rx="7.5" fill="#475569" stroke={NAVY} strokeWidth="1.6" />
    <circle cx="0" cy="-32" r="7.5" fill="#F3DDB9" stroke={NAVY} strokeWidth="1.6" />
    <path d="M-8.6 -33.5a8.6 8.6 0 0 1 17.2 0z" fill="#F5A623" stroke={NAVY} strokeWidth="1.4" />
    <path d="M-10.5 -33.5h21" stroke={NAVY} strokeWidth="1.8" strokeLinecap="round" />
  </>
);

interface Standing {
  key: string;
  depth: number;
  node: ReactNode;
}

function TownPictureImpl({
  grid,
  board,
  cells,
  houses,
  homes,
  vans,
  camera,
  width,
  height,
  detail,
  tv = false,
  label,
  onOpenHouse,
  onOpenHome,
  onOpenVan,
  onOpenOverflow,
}: TownPictureProps) {
  const P = projector(grid);
  const full = detail === 'street';
  const k = `scale(${(1 / camera.z).toFixed(4)})`;
  const open = <T,>(fn: ((id: T) => void) | undefined, id: T) => (tv || !fn ? undefined : () => fn(id));

  const plotState = new Map<string, string>();
  for (const house of houses) plotState.set(house.plot, house.state);
  for (const home of homes) plotState.set(home.plot, 'home');

  const E = 0.7;
  const { w: W, h: H } = board;
  const dash: string[] = [];
  for (let c = 1; c < board.cols; c++) {
    const [a, b] = [P((c * W) / board.cols, -E), P((c * W) / board.cols, H + E)];
    dash.push(`M${f1(a[0])} ${f1(a[1])}L${f1(b[0])} ${f1(b[1])}`);
  }
  for (let r = 1; r < board.rows; r++) {
    const [a, b] = [P(-E, (r * H) / board.rows), P(W + E, (r * H) / board.rows)];
    dash.push(`M${f1(a[0])} ${f1(a[1])}L${f1(b[0])} ${f1(b[1])}`);
  }

  // Things that stand up are drawn back to front.
  const standing: Standing[] = [];
  for (const house of houses) {
    standing.push({
      key: `house:${house.id}`,
      depth: house.gx + house.gy,
      node: (
        <g
          className={`hs-town-house${house.stage === 'viewed' ? ' hs-town-lit' : ''}`}
          transform={at(P(house.gx, house.gy))}
          {...pressable(house.name, open(onOpenHouse, house.id))}
        >
          <title>{house.name}</title>
          <Shapes shapes={houseShapes(grid, house.door, house.roof, full)} />
        </g>
      ),
    });
    if (full && house.stage === 'on_site') {
      const [wx, wy] =
        house.door === 'l'
          ? [house.gx + 0.45, house.gy + grid.house / 2 + 0.36]
          : [house.gx + grid.house / 2 + 0.36, house.gy + 0.45];
      standing.push({
        key: `worker:${house.id}`,
        depth: wx + wy,
        node: (
          <g className="hs-town-worker" transform={at(P(wx, wy, Z0))} aria-hidden="true">
            <Worker />
          </g>
        ),
      });
    }
  }
  for (const home of homes)
    standing.push({
      key: `home:${home.id}`,
      depth: home.gx + home.gy,
      node: (
        <g
          className="hs-town-house hs-town-home"
          transform={at(P(home.gx, home.gy))}
          {...pressable(home.name, open(onOpenHome, home.id))}
        >
          <title>{home.name}</title>
          <Shapes shapes={houseShapes(grid, home.door, 3, full)} />
        </g>
      ),
    });
  for (const van of vans) {
    const sprite = vanSprite(grid, van.face);
    const [x, y] = P(van.gx, van.gy);
    standing.push({
      key: `van:${van.id}`,
      depth: van.gx + van.gy + 0.2,
      node: (
        <g
          className={`hs-town-van${van.moving ? ' hs-town-moving' : ''}`}
          style={{ transform: `translate(${f1(x)}px, ${f1(y)}px)` }}
          {...pressable(van.name, open(onOpenVan, van.id))}
        >
          <title>{van.name}</title>
          <ellipse cx="4" cy="2" rx="30" ry="12" fill={NAVY} opacity=".14" />
          {sprite.body.map((shape, i) => (
            <polygon
              key={i}
              points={shape.points}
              fill={shape.fill}
              stroke={NAVY}
              strokeWidth="1.3"
              strokeLinejoin="round"
            />
          ))}
          {sprite.wheels.map((wheel, i) => (
            <ellipse key={i} cx={f1(wheel[0])} cy={f1(wheel[1])} rx="5" ry="5.6" fill={NAVY} />
          ))}
          {!van.group && (
            <g transform={at(sprite.top)}>
              <ellipse rx="10" ry="5.6" fill="#fff" stroke={NAVY} strokeWidth="1.2" />
              <text y="3.4" textAnchor="middle" className="hs-town-vannum">
                {van.number}
              </text>
            </g>
          )}
        </g>
      ),
    });
  }
  standing.sort((a, b) => a.depth - b.depth || (a.key < b.key ? -1 : 1));

  const radius = full ? 19 : 13;
  return (
    <svg
      className={`hs-town hs-town-${detail}${tv ? ' hs-town-tv' : ''}`}
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      role="group"
      aria-label={label}
    >
      <defs>
        <radialGradient id="hs-town-amber">
          <stop offset="0" stopColor="#F5A623" stopOpacity=".62" />
          <stop offset=".55" stopColor="#F5A623" stopOpacity=".28" />
          <stop offset="1" stopColor="#F5A623" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="hs-town-red">
          <stop offset="0" stopColor="#B91C1C" stopOpacity=".5" />
          <stop offset=".55" stopColor="#B91C1C" stopOpacity=".22" />
          <stop offset="1" stopColor="#B91C1C" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g
        transform={`translate(${f1(width / 2 - camera.x * camera.z)} ${f1(height / 2 - camera.y * camera.z)}) scale(${camera.z.toFixed(4)})`}
      >
        <g aria-hidden="true">
          <polygon
            points={pts([P(-E, H + E), P(W + E, H + E), P(W + E, H + E, -18), P(-E, H + E, -18)])}
            fill="#C9D2DE"
          />
          <polygon
            points={pts([P(W + E, H + E), P(W + E, -E), P(W + E, -E, -18), P(W + E, H + E, -18)])}
            fill="#B5C0CF"
          />
          <polygon points={pts([P(-E, -E), P(W + E, -E), P(W + E, H + E), P(-E, H + E)])} fill="#E2E8F0" />
          {dash.length > 0 && <path className="hs-town-dash" d={dash.join('')} />}
          {cells.map((cell) => {
            const q = cell.size / 14;
            const quads = [
              [1, 1, 6.5, 6.5],
              [7.5, 1, 13, 6.5],
              [1, 7.5, 6.5, 13],
              [7.5, 7.5, 13, 13],
            ] as const;
            const a = grid.house / 2 + 0.28;
            return (
              <g key={cell.code}>
                {quads.map(([x0, y0, x1, y1], i) => (
                  <Shapes
                    key={i}
                    shapes={box(
                      P,
                      cell.ox + x0 * q,
                      cell.oy + y0 * q,
                      cell.ox + x1 * q,
                      cell.oy + y1 * q,
                      0,
                      Z0,
                      {
                        l: '#EDF1F6',
                        r: '#DDE3EB',
                        t: cell.kind === 'district' ? '#FBFCFE' : '#EEF2F7',
                      },
                    )}
                  />
                ))}
                {cell.plots.map((plot) => {
                  const state = plotState.get(`${cell.code}:${plot.i}`);
                  return (
                    <polygon
                      key={plot.i}
                      className={`hs-town-plot${state ? ` hs-town-plot-${state}` : ''}`}
                      points={pts([
                        P(plot.gx - a, plot.gy - a, Z0),
                        P(plot.gx + a, plot.gy - a, Z0),
                        P(plot.gx + a, plot.gy + a, Z0),
                        P(plot.gx - a, plot.gy + a, Z0),
                      ])}
                    />
                  );
                })}
              </g>
            );
          })}
        </g>

        <g aria-hidden="true">
          {houses.map((house) => {
            // The coloured plot carries amber and plain red further out; the wide glow is for street
            // level and for what pulses.
            const glow = house.pulse
              ? 'pulse'
              : !full
                ? null
                : house.state === 'needs'
                  ? 'red'
                  : house.state === 'risk'
                    ? 'risk'
                    : null;
            if (!glow) return null;
            const centre = P(house.gx, house.gy, Z0);
            return (
              <ellipse
                key={house.id}
                className={`hs-town-halo hs-town-halo-${glow}`}
                cx={f1(centre[0])}
                cy={f1(centre[1])}
                rx="132"
                ry="66"
              />
            );
          })}
        </g>

        <g>
          {standing.map((item) => (
            <g key={item.key}>{item.node}</g>
          ))}
        </g>

        {/* Labels keep their size on screen: an anchor in the world, the art scaled back by the zoom. */}
        <g aria-hidden="true">
          {cells.map((cell) =>
            cell.kind === 'district' && cell.label ? (
              <g key={cell.code} className="hs-town-plate" transform={at(P(cell.ox, cell.oy, Z0))}>
                <g transform={`${k} translate(0 -26)`}>
                  <rect
                    className="hs-town-pill"
                    x={f1(-(cell.label.length * 8.6 + 78) / 2)}
                    y="-34"
                    width={cell.label.length * 8.6 + 78}
                    height="24"
                    rx="12"
                  />
                  <text className="hs-town-code" x={f1(-(cell.label.length * 8.6 + 78) / 2 + 12)} y="-17">
                    {cell.label}
                  </text>
                  <text
                    className="hs-town-n"
                    x={f1((cell.label.length * 8.6 + 78) / 2 - 12)}
                    y="-17"
                    textAnchor="end"
                  >
                    {cell.live} live
                  </text>
                </g>
              </g>
            ) : null,
          )}
          {houses.map((house) => {
            const badge = BADGE[house.stage];
            const caption = house.caption;
            const wide = caption ? caption.length * 7.3 + 20 : 0;
            return (
              <g key={house.id}>
                <g
                  className={`hs-town-bub hs-town-tone-${badge.tone}`}
                  transform={at(P(house.gx, house.gy, Z0 + WALL + RISE + 2))}
                >
                  <g transform={k}>
                    <path className="hs-town-tail" d="M-7 -14L0 0L7 -14z" />
                    <g transform={`translate(0 ${-(radius + 11)})`}>
                      <circle className="hs-town-disc" r={radius} />
                      <g className="hs-town-glyph">
                        <Icon name={badge.icon} size={radius * 1.1} />
                      </g>
                      {house.state === 'needs' && (
                        <g className="hs-town-flag" transform={`translate(${radius - 1} ${-(radius - 3)})`}>
                          <circle r={radius * 0.56} />
                          <g
                            transform={`scale(${(radius * 0.66) / 24}) translate(-12 -12)`}
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                          >
                            <path d="M6 21V3.5" />
                            <path d="M6 4.5h12l-3 4 3 4H6z" fill="currentColor" />
                          </g>
                        </g>
                      )}
                    </g>
                  </g>
                </g>
                {caption && (
                  <g
                    className={`hs-town-label hs-town-label-${house.state}`}
                    transform={at(P(house.gx + grid.house / 2, house.gy + grid.house / 2, Z0 - 8))}
                  >
                    <g transform={k}>
                      <rect x={f1(-wide / 2)} y="2" width={f1(wide)} height="21" rx="10.5" />
                      <text y="16.5" textAnchor="middle">
                        {caption}
                      </text>
                    </g>
                  </g>
                )}
              </g>
            );
          })}
          {homes.map((home) => {
            const wide = home.label.length * 7 + 22;
            return (
              <g
                key={home.id}
                className="hs-town-tag hs-town-home-tag"
                transform={at(P(home.gx, home.gy, Z0 + WALL + RISE + 2))}
              >
                <g transform={k}>
                  <path className="hs-town-tail" d="M-6 -12L0 0L6 -12z" />
                  <rect
                    className="hs-town-pill"
                    x={f1(-wide / 2)}
                    y="-34"
                    width={f1(wide)}
                    height="23"
                    rx="11.5"
                  />
                  <text x="0" y="-18" textAnchor="middle">
                    {home.label}
                  </text>
                </g>
              </g>
            );
          })}
          {vans
            .filter((van) => van.group)
            .map((van) => (
              <g key={van.id} className="hs-town-tag hs-town-van-tag" transform={at(P(van.gx, van.gy, 34))}>
                <g transform={k}>
                  <rect className="hs-town-pill" x="-27" y="-30" width="54" height="22" rx="11" />
                  <text x="0" y="-14.5" textAnchor="middle">
                    {van.number} vans
                  </text>
                </g>
              </g>
            ))}
        </g>

        <g>
          {cells.map((cell) =>
            cell.kind === 'district' && cell.over > 0 ? (
              <g
                key={cell.code}
                className="hs-town-more"
                transform={at(P(cell.ox + (13 * cell.size) / 14, cell.oy + (13 * cell.size) / 14, Z0))}
                {...pressable(`${cell.over} more in the list`, open(onOpenOverflow, cell.code))}
              >
                <g transform={k}>
                  <path d="M0 0V-22" stroke={NAVY} strokeWidth="2" />
                  <rect className="hs-town-pill" x="-52" y="-48" width="104" height="26" rx="13" />
                  <text x="0" y="-30.5" textAnchor="middle">
                    +{cell.over} in the list
                  </text>
                </g>
              </g>
            ) : null,
          )}
        </g>
      </g>
    </svg>
  );
}

/** The street's picture. Re-drawn only when what it is handed changes. */
export const TownPicture = memo(TownPictureImpl);
