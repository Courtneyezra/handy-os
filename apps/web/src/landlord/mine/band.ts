/** The words of the Headline band that opens each Your homes tab: one line of where things stand, and counts under it. */
import type { MyLandlordView } from '@handy-os/contracts';
import { needsYou } from './Home';
import { HOME_PATH, REPAIRS_PATH } from './Repairs';

export interface TabBand {
  label: string;
  line: string;
  sub?: string;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The Home and Repairs line: how many repairs wait for the landlord's yes. */
export function repairsWaitingLine(waiting: number): string {
  return waiting === 0
    ? 'Nothing needs you right now.'
    : `${waiting} ${waiting === 1 ? 'repair needs' : 'repairs need'} your yes.`;
}

export function bandOf(tab: string, view: MyLandlordView, first: string): TabBand {
  const todo = needsYou(view);
  if (tab === HOME_PATH) {
    const visits = todo.visits.length;
    return {
      label: `Hello ${first}`,
      line: repairsWaitingLine(todo.repairs.length),
      sub: visits ? `${plural(visits, 'home visit needs', 'home visits need')} a day from you.` : undefined,
    };
  }
  if (tab === REPAIRS_PATH) {
    const done = view.repairs.filter((repair) => repair.state === 'done').length;
    return {
      label: 'Repairs',
      line: todo.repairs.length
        ? repairsWaitingLine(todo.repairs.length)
        : view.repairs.length
          ? 'No repair needs your yes.'
          : 'No repairs yet.',
      sub: `${view.repairs.length - done} open · ${done} done`,
    };
  }
  if (tab === `${HOME_PATH}/homes`) {
    const papers = view.homes.flatMap((home) => home.papers).filter((paper) => paper.due).length;
    return {
      label: 'Homes',
      line: view.homes.length
        ? `You have ${plural(view.homes.length, 'home', 'homes')} on Handy.`
        : 'No homes yet.',
      sub: `${plural(todo.visits.length, 'visit', 'visits')} to book · ${plural(papers, 'paper', 'papers')} due`,
    };
  }
  return {
    label: 'Plan',
    line: 'Your plan and your limits.',
    sub: `${plural(view.homes.length, 'home', 'homes')} on your account`,
  };
}

/** The visits page sits under the Homes tab but is titled for what it lists. */
export const visitsBand = (view: MyLandlordView): TabBand => ({
  label: 'Visits',
  line: view.visits.length ? 'Your home visits.' : 'No home visits yet.',
  sub: `${plural(needsYou(view).visits.length, 'visit', 'visits')} to book`,
});
