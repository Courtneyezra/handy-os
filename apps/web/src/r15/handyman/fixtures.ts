/** Invented values shared by the handyman previews and their test. No data is read. */
import type { Obligation, ScopeItem } from './types';

export const subjects = ['Test Customer', '27 Example Road', 'Bathroom refit, day 2'] as const;

export const agreedScope = (): ScopeItem[] => [
  {
    id: 'a1',
    title: 'Fit the new basin tap',
    detail: 'Isolate, remove the old tap, fit and test',
    time: 'About 1 hr',
    status: 'agreed',
    changed: false,
  },
  {
    id: 'a2',
    title: 'Re-seal around the bath',
    detail: 'Strip and renew the silicone',
    time: 'About 45 min',
    status: 'agreed',
    changed: false,
  },
];

export const changedScope = (status: ScopeItem['status']): ScopeItem[] => [
  {
    id: 'c1',
    title: 'Replace the rotten floor panel',
    detail: 'Soft board found under the basin',
    time: 'About 1 hr 30 min',
    status,
    changed: true,
  },
  {
    id: 'c2',
    title: 'Fit an isolating valve',
    detail: 'The old pipe has none',
    time: 'About 30 min',
    status,
    changed: true,
  },
];

export const baseObligation: Obligation = {
  subjects: [...subjects],
  accountableRole: 'You, on site',
};
