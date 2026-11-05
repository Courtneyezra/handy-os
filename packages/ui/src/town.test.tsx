// @vitest-environment jsdom
/**
 * The street's drawing: what it is handed is what exists, nothing in it is a filter, it stops moving
 * for someone who asked for less motion, and on a wall screen nothing can be pressed.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { TownPicture, type TownPictureProps } from './town';

afterEach(() => cleanup());

const here = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(here, 'town.css'), 'utf8');
const source = readFileSync(path.join(here, 'town.tsx'), 'utf8');

const plots = [2.375, 5.125, 8.875, 11.625].flatMap((gy, j) =>
  [2.375, 5.125, 8.875, 11.625].map((gx, i) => ({ i: j * 4 + i, gx, gy })),
);

const props = (over: Partial<TownPictureProps> = {}): TownPictureProps => ({
  grid: { hw: 44, hh: 22, house: 1.7 },
  board: { w: 14, h: 14, cols: 1, rows: 1 },
  cells: [
    { code: 'STREET', kind: 'district', label: 'All areas', ox: 0, oy: 0, size: 14, plots, live: 3, over: 2 },
  ],
  houses: [
    {
      id: 'a',
      plot: 'STREET:0',
      gx: 2.375,
      gy: 2.375,
      door: 'l',
      roof: 0,
      stage: 'on_site',
      state: 'live',
      caption: 'LARKSPUR LANE',
      name: 'Larkspur Lane, NG7: On site. Van 1.',
    },
    {
      id: 'b',
      plot: 'STREET:3',
      gx: 11.625,
      gy: 2.375,
      door: 'r',
      roof: 1,
      stage: 'finished',
      state: 'needs',
      pulse: true,
      caption: 'QUARRY HILL  ·  COMPLAINT',
      name: 'Quarry Hill, NG5: Work finished. Needs you: complaint.',
    },
  ],
  homes: [
    {
      id: 'home:0',
      plot: 'STREET:5',
      gx: 5.125,
      gy: 5.125,
      door: 'l',
      label: 'NG7 · 2 vans',
      name: 'Handymen based in NG7: vans 1 and 2.',
    },
  ],
  vans: [
    { id: 'v1', gx: 2.375, gy: 7, face: 'x1', number: 1, name: 'Van 1, on site at Larkspur Lane.' },
    { id: 'v2', gx: 7, gy: 5.125, face: 'y1', number: 2, moving: true, name: 'Van 2, on the way to a job.' },
    { id: 'home:1', gx: 14, gy: 11.625, face: 'y-1', number: 6, group: true, name: '6 vans at home.' },
  ],
  camera: { x: 0, y: 300, z: 0.8 },
  width: 1200,
  height: 640,
  detail: 'street',
  label: 'The street: 3 jobs live.',
  ...over,
});

describe('the street’s drawing', () => {
  it('has no filter, blur or drop shadow, in the picture or in its styles', () => {
    const { container } = render(<TownPicture {...props()} />);
    expect(container.querySelectorAll('filter, feGaussianBlur, feDropShadow, [filter]')).toHaveLength(0);
    expect(css).not.toMatch(/(^|[\s;{])(backdrop-)?filter\s*:/);
    expect(css).not.toMatch(/blur\(|drop-shadow\(|box-shadow/);
    expect(source).not.toMatch(/<filter|feGaussianBlur|feDropShadow|filter=|filter:/);
  });

  it('stops every animation and glide under prefers-reduced-motion', () => {
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced).toMatch(/\.hs-town \*/);
    expect(reduced).toMatch(/animation: none !important/);
    expect(reduced).toMatch(/transition: none !important/);
    // Everything that moves is declared in the stylesheet, so the one rule covers it.
    expect(source).not.toMatch(/<animate|requestAnimationFrame|setInterval/);
  });

  it('draws only what it is handed, each thing named in words', () => {
    render(<TownPicture {...props()} />);
    expect(screen.getByRole('group', { name: 'The street: 3 jobs live.' })).toBeInTheDocument();
    expect(screen.getAllByRole('img')).toHaveLength(7);
    expect(screen.getByRole('img', { name: 'Larkspur Lane, NG7: On site. Van 1.' })).toBeInTheDocument();
    expect(screen.getByText('LARKSPUR LANE')).toBeInTheDocument();
    expect(screen.getByText('NG7 · 2 vans')).toBeInTheDocument();
    expect(screen.getByText('6 vans')).toBeInTheDocument();
    expect(screen.getByText('+2 in the list')).toBeInTheDocument();
    expect(screen.getByText('3 live')).toBeInTheDocument();
  });

  it('colours a plot by what stands on it, and pulses only what needs a person now', () => {
    const { container } = render(<TownPicture {...props()} />);
    expect(container.querySelectorAll('.hs-town-plot')).toHaveLength(16);
    expect(container.querySelectorAll('.hs-town-plot-live')).toHaveLength(1);
    expect(container.querySelectorAll('.hs-town-plot-needs')).toHaveLength(1);
    expect(container.querySelectorAll('.hs-town-plot-home')).toHaveLength(1);
    expect(container.querySelectorAll('.hs-town-halo-pulse')).toHaveLength(1);
    expect(container.querySelectorAll('.hs-town-win').length).toBeGreaterThan(0);
    // Further out there are no doors or windows, and a glow only where something pulses.
    cleanup();
    const far = render(<TownPicture {...props({ detail: 'district' })} />).container;
    expect(far.querySelectorAll('.hs-town-win')).toHaveLength(0);
    expect(far.querySelectorAll('.hs-town-halo')).toHaveLength(1);
  });

  it('opens a house, a home, a van and the signpost by tap, Enter or Space', async () => {
    const [house, home, van, more] = [vi.fn(), vi.fn(), vi.fn(), vi.fn()];
    render(
      <TownPicture
        {...props()}
        onOpenHouse={house}
        onOpenHome={home}
        onOpenVan={van}
        onOpenOverflow={more}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: /^Quarry Hill/ }));
    expect(house).toHaveBeenCalledWith('b');
    screen.getByRole('button', { name: /^Handymen based in NG7/ }).focus();
    await userEvent.keyboard('{Enter}');
    expect(home).toHaveBeenCalledWith('home:0');
    screen.getByRole('button', { name: /^Van 2/ }).focus();
    await userEvent.keyboard(' ');
    expect(van).toHaveBeenCalledWith('v2');
    await userEvent.click(screen.getByRole('button', { name: '2 more in the list' }));
    expect(more).toHaveBeenCalledWith('STREET');
  });

  it('has nothing to press on a wall screen', () => {
    const open = vi.fn();
    const { container } = render(
      <TownPicture
        {...props({ tv: true })}
        onOpenHouse={open}
        onOpenHome={open}
        onOpenVan={open}
        onOpenOverflow={open}
      />,
    );
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(container.querySelectorAll('[tabindex]')).toHaveLength(0);
    expect(screen.getByRole('img', { name: 'Van 1, on site at Larkspur Lane.' })).toBeInTheDocument();
  });

  it('stays inside the element budget for a full district', () => {
    const houses = plots.slice(0, 12).map((plot, n) => ({
      ...props().houses[0]!,
      id: `h${n}`,
      plot: `STREET:${plot.i}`,
      gx: plot.gx,
      gy: plot.gy,
    }));
    const { container } = render(<TownPicture {...props({ houses })} />);
    expect(container.querySelectorAll('svg *').length).toBeLessThan(2_500);
  });
});
