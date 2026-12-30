// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { LadderRungView, LadderView } from '@handy-os/contracts';
import { meAs } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';

const rung = (over: Partial<LadderRungView>): LadderRungView => ({
  action: 'transition.not_serviceable',
  segment: null,
  level: 'approve',
  launchLevel: 'approve',
  decisions: 0,
  reviewed: 0,
  agreementRate: null,
  uneditedRate: null,
  editRate: null,
  rejectRate: null,
  approvalMinutesMedian: null,
  highSeverityFailures: 0,
  promotion: { holds: false, reason: '0 of 100 consecutive reviewed cases' },
  canPromote: false,
  canDemote: true,
  ...over,
});

const ladder: LadderView = {
  rungs: [
    rung({ action: 'price.set', level: 'never', launchLevel: 'never', canDemote: false }),
    rung({
      segment: 'plumbing_minor',
      decisions: 100,
      reviewed: 100,
      agreementRate: 1,
      uneditedRate: 0.95,
      editRate: 0.05,
      approvalMinutesMedian: 30,
      promotion: { holds: true, reason: 'unedited 95% over the last 100 reviewed' },
      canPromote: true,
    }),
    rung({}),
  ],
};

it('shows each action per segment with its rates, and lets the founder promote', async () => {
  const { calls } = renderApp({
    at: '/desk/ladder',
    answers: {
      ...answer('me', meAs('owner')),
      ...answer('opsLadder', ladder),
      ...answer('opsLadderChange', {
        action: 'transition.not_serviceable',
        segment: 'plumbing_minor',
        from: 'approve',
        to: 'auto',
      }),
    },
  });
  const plumbing = await screen.findByRole('listitem', {
    name: 'transition.not_serviceable in plumbing_minor',
  });
  expect(plumbing).toHaveTextContent(
    '100 decisions, 100 reviewed · agreement 100% · unedited 95% · edited 5%',
  );
  expect(plumbing).toHaveTextContent('review time 30 min');
  expect(plumbing).toHaveTextContent('Approval recorded');
  expect(screen.getByText(/Recorded levels govern the lead agent’s actions/)).toBeInTheDocument();
  expect(plumbing).toHaveTextContent('Promotion: unedited 95% over the last 100 reviewed');
  const never = screen.getByRole('listitem', { name: 'price.set' });
  expect(within(never).queryByRole('button')).toBeNull();
  await userEvent.click(within(plumbing).getByRole('button', { name: 'Promote' }));
  expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
    action: 'transition.not_serviceable',
    segment: 'plumbing_minor',
    direction: 'promote',
  });
});

it('says a watch rule keeps running at approval and stops only at never', async () => {
  renderApp({
    at: '/desk/ladder',
    answers: {
      ...answer('me', meAs('owner')),
      ...answer('opsLadder', {
        rungs: [
          rung({ action: 'close_quiet_chat', level: 'approve', launchLevel: 'approve' }),
          rung({ action: 'clear_moot_hold', level: 'auto', launchLevel: 'approve' }),
        ],
      }),
    },
  });
  const closer = await screen.findByRole('listitem', { name: 'close_quiet_chat' });
  expect(within(closer).getByRole('button', { name: 'Stop this rule' })).toBeEnabled();
  const clearer = screen.getByRole('listitem', { name: 'clear_moot_hold' });
  expect(within(clearer).getByRole('button', { name: 'Step down (the rule still runs)' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Hold every one for approval' })).toBeNull();
});

it('lets the founder hold an action for approval business-wide, and lift it again', async () => {
  const held: LadderView = {
    rungs: [
      rung({ action: 'send_message', level: 'auto', launchLevel: 'auto' }),
      rung({
        action: 'nudge',
        level: 'approve',
        launchLevel: 'auto',
        canPromote: true,
        promotion: { holds: true, reason: 'Held business-wide; the founder can lift it back a rung' },
      }),
    ],
  };
  const { calls } = renderApp({
    at: '/desk/ladder',
    answers: {
      ...answer('me', meAs('owner')),
      ...answer('opsLadder', held),
      ...answer('opsLadderChange', { action: 'send_message', segment: null, from: 'auto', to: 'approve' }),
    },
  });
  const send = await screen.findByRole('listitem', { name: 'send_message' });
  expect(within(send).getByRole('button', { name: 'Lift for every segment' })).toBeDisabled();
  await userEvent.click(within(send).getByRole('button', { name: 'Hold every one for approval' }));
  expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
    action: 'send_message',
    segment: null,
    direction: 'demote',
  });
  const nudge = screen.getByRole('listitem', { name: 'nudge' });
  expect(within(nudge).getByRole('button', { name: 'Stop for every segment' })).toBeEnabled();
  await userEvent.click(within(nudge).getByRole('button', { name: 'Lift for every segment' }));
  expect(calls.filter((call) => call.method === 'POST').at(-1)?.body).toEqual({
    action: 'nudge',
    segment: null,
    direction: 'promote',
  });
});

it('says why a move was refused', async () => {
  renderApp({
    at: '/desk/ladder',
    answers: {
      ...answer('me', meAs('owner')),
      ...answer('opsLadder', ladder),
      'POST /v1/ops/ladder/change': refusal(409, 'promotion_not_held'),
    },
  });
  const every = await screen.findByRole('listitem', { name: 'transition.not_serviceable in plumbing_minor' });
  await userEvent.click(within(every).getByRole('button', { name: 'Demote' }));
  expect(await within(every).findByRole('alert')).toHaveTextContent(
    'Promotion does not hold over the decision log yet.',
  );
});

it('shows the effective capped level returned by the ladder', async () => {
  renderApp({
    at: '/desk/ladder',
    answers: {
      ...answer('me', meAs('owner')),
      ...answer('opsLadder', {
        rungs: [rung({ segment: 'plumbing_minor', level: 'never', canDemote: false })],
      }),
    },
  });
  const row = await screen.findByRole('listitem', { name: 'transition.not_serviceable in plumbing_minor' });
  expect(row).toHaveTextContent('Never agentic recorded');
  expect(row).toHaveTextContent('initially Approval recorded');
});

it('disables promotion with the business-wide cap reason', async () => {
  renderApp({
    at: '/desk/ladder',
    answers: {
      ...answer('me', meAs('owner')),
      ...answer('opsLadder', {
        rungs: [
          rung({
            segment: 'plumbing_minor',
            level: 'never',
            canPromote: false,
            canDemote: false,
            promotion: { holds: false, reason: 'Capped by the business-wide level' },
          }),
        ],
      }),
    },
  });
  const row = await screen.findByRole('listitem', { name: 'transition.not_serviceable in plumbing_minor' });
  expect(within(row).getByRole('button', { name: 'Promote' })).toBeDisabled();
  expect(row).toHaveTextContent('Promotion: Capped by the business-wide level');
});

it('shows the founder the SKU policy and saves the kill switch through its route', async () => {
  const policy = { enabled: false, maxValuePence: 30_000, reviewEvery: 5 };
  const { calls } = renderApp({
    at: '/desk/ladder',
    answers: {
      ...answer('me', meAs('owner')),
      ...answer('opsLadder', { ...ladder, skuAutoSend: policy }),
      ...answer('opsSkuAutoSendPolicyChange', { ...policy, enabled: true }),
    },
  });
  const control = await screen.findByRole('checkbox', { name: 'Enable auto-send' });
  expect(control).not.toBeChecked();
  await userEvent.click(control);
  await userEvent.click(screen.getByRole('button', { name: 'Save auto-send policy' }));
  expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ ...policy, enabled: true });
});

it('shows an actual service name beside its per-SKU effective state', async () => {
  renderApp({
    at: '/desk/ladder',
    answers: {
      ...answer('me', meAs('owner')),
      ...answer('opsLadder', {
        rungs: [
          rung({
            action: 'quote.auto_send',
            segment: 'sku_123',
            segmentLabel: 'Replace a tap cartridge',
            level: 'auto',
            promotion: { holds: true, reason: 'unedited 90% over the last 50 reviewed cases' },
          }),
        ],
      }),
    },
  });
  const row = await screen.findByRole('listitem', { name: 'quote.auto_send in sku_123' });
  expect(row).toHaveTextContent('Replace a tap cartridge');
  expect(row).toHaveTextContent('Auto recorded');
  expect(row).toHaveTextContent('last 50 reviewed cases');
});

it('shows a pooled level and its count toward 100, and lifts the pooled row once it holds', async () => {
  const pooled: LadderView = {
    rungs: [
      rung({
        action: 'propose_close',
        decisions: 100,
        reviewed: 100,
        toward: { reviewed: 100, of: 100, scope: 'pooled' },
        promotion: { holds: true, reason: 'unedited 92% over the last 100 reviewed cases' },
        canPromote: true,
      }),
      rung({
        action: 'propose_close',
        segment: 'fencing',
        level: 'auto',
        levelSource: 'pooled',
        toward: { reviewed: 7, of: 100, scope: 'category' },
      }),
    ],
  };
  const { calls } = renderApp({
    at: '/desk/ladder',
    answers: {
      ...answer('me', meAs('owner')),
      ...answer('opsLadder', pooled),
      ...answer('opsLadderChange', { action: 'propose_close', segment: null, from: 'approve', to: 'auto' }),
    },
  });
  const row = await screen.findByRole('listitem', { name: 'propose_close' });
  expect(within(row).getByText(/100 of 100 reviewed across categories toward promotion/)).toBeTruthy();
  const fencing = screen.getByRole('listitem', { name: 'propose_close in fencing' });
  expect(
    within(fencing).getByText(/Pooled across categories · 7 of 100 reviewed in this category/),
  ).toBeTruthy();
  await userEvent.click(within(row).getByRole('button', { name: 'Lift for every segment' }));
  expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
    action: 'propose_close',
    segment: null,
    direction: 'promote',
  });
});

it('names the catalogue item, not a category, for catalogue auto-send counts', async () => {
  renderApp({
    at: '/desk/ladder',
    answers: {
      ...answer('me', meAs('owner')),
      ...answer('opsLadder', {
        rungs: [
          rung({
            action: 'quote.auto_send',
            segment: 'sku_boiler_service',
            levelSource: 'launch',
            toward: { reviewed: 12, of: 50, scope: 'catalogue_item' },
          }),
        ],
      }),
    },
  });
  expect(await screen.findByText(/12 of 50 reviewed for this catalogue item toward promotion/)).toBeVisible();
});

// HAO-1300: the growth skill's levels are fixed, so the page shows them and offers nothing that does nothing.
it('shows the growth skill’s fixed levels with no control, and says where drafting is switched', async () => {
  renderApp({
    at: '/desk/ladder',
    answers: {
      ...answer('me', meAs('owner')),
      ...answer('opsLadder', {
        rungs: [
          rung({
            action: 'draft_page',
            fixed: true,
            canDemote: false,
            promotion: {
              holds: false,
              reason:
                'Fixed: the founder approves every draft. Growth drafting is switched in Founder settings',
            },
          }),
          rung({ action: 'read_growth', level: 'auto', launchLevel: 'auto', fixed: true, canDemote: false }),
        ],
      }),
    },
  });
  const draft = await screen.findByRole('listitem', { name: 'draft_page' });
  expect(within(draft).queryByRole('button')).toBeNull();
  expect(draft).toHaveTextContent('Growth drafting is switched in Founder settings');
  expect(within(screen.getByRole('listitem', { name: 'read_growth' })).queryByRole('button')).toBeNull();
});
