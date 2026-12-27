/** Intent: the host finds each screen part's preview by file name and shows a malformed one as a problem, so no shared list is edited. */
import { describe, expect, it } from 'vitest';
import { collect, shapeProblem } from './discover';
import { parseRoute, routeHash } from './route';

const moment = (id: string) => ({ id, label: id, render: () => null });
const screen = (id: string, extra = {}) => ({ id, title: id, moments: [moment('open')], ...extra });

describe('collect', () => {
  it('orders screens by order then title and reports files that do not hold the shape', () => {
    const { screens, problems } = collect({
      'b.preview.tsx': { default: screen('founder', { title: 'Founder Controls', order: 5 }) },
      'a.preview.tsx': { default: screen('desk', { title: 'Desk Operate', order: 1 }) },
      'c.preview.tsx': { default: screen('homes', { title: 'Your homes', order: 5 }) },
      'd.preview.tsx': { default: { id: 'x', title: 'X', moments: [] } },
      'e.preview.tsx': {},
      'f.preview.tsx': { default: screen('desk') },
    });
    expect(screens.map((s) => s.title)).toEqual(['Desk Operate', 'Founder Controls', 'Your homes']);
    expect(problems.map((p) => p.file)).toEqual(['d.preview.tsx', 'e.preview.tsx', 'f.preview.tsx']);
    expect(problems[2]?.problem).toBe('screen id desk is already used by another file');
  });

  it('refuses a repeated moment id', () => {
    expect(shapeProblem(screen('a', { moments: [moment('x'), moment('x')] }))).toBe(
      'moment id x is used twice',
    );
  });

  it('is empty when no screen part has landed, so the home page shows the mock-up', () => {
    expect(collect({})).toEqual({ screens: [], problems: [] });
  });
});

describe('route', () => {
  it('round-trips screen, size and moment, and reads a bare frame', () => {
    const hash = routeHash({ screen: 'desk-operate', size: 'phone', moment: 'two jobs', frame: true });
    expect(hash).toBe('#/frame/desk-operate/phone/two%20jobs');
    expect(parseRoute(hash)).toEqual({
      screen: 'desk-operate',
      size: 'phone',
      moment: 'two jobs',
      frame: true,
    });
    expect(parseRoute('')).toEqual({ screen: null, size: 'computer', moment: null, frame: false });
  });
});
