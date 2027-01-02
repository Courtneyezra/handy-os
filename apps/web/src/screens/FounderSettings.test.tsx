// @vitest-environment jsdom
/** The founder's settings, read only: grouped, where each value comes from, and its last change. */
import type { FounderSettingsView } from '@handy-os/contracts';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { meAs, minutesAgo } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

function settings(): FounderSettingsView {
  return {
    groups: [
      {
        id: 'voice',
        title: 'Voice and wording',
        settings: [
          {
            id: 'emoji',
            label: 'Emoji',
            source: 'code',
            signer: 'founder',
            summary: 'A wave, a smile or a laugh where it fits',
            facts: [],
            edit: null,
            lastChange: null,
          },
        ],
      },
      {
        id: 'prices',
        title: 'Quotes and prices',
        settings: [
          {
            id: 'deposit',
            label: 'Deposit',
            source: 'set',
            signer: 'ben',
            summary: 'All of the materials and 35% of the labour; 3% off paid in full',
            facts: [
              { label: 'Deposit on labour', value: '35%' },
              { label: 'Paid in full', value: '3% off' },
            ],
            edit: null,
            lastChange: { by: 'Test Owner', at: minutesAgo(90), versions: 2 },
          },
        ],
      },
    ],
  };
}

const owner = answer('me', meAs('owner', 'Test Owner'));

describe('the founder’s settings', () => {
  it('shows each setting in its group with where its value comes from', async () => {
    renderApp({ at: '/founder/settings', answers: { ...owner, ...answer('founderSettings', settings()) } });
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    const voice = screen.getByRole('region', { name: 'Voice and wording' });
    expect(within(voice).getByText('Emoji')).toBeInTheDocument();
    expect(within(voice).getByText('Fixed for now')).toBeInTheDocument();
    const prices = screen.getByRole('region', { name: 'Quotes and prices' });
    expect(within(prices).getByText('Set by you')).toBeInTheDocument();
    expect(
      within(prices).getByText('All of the materials and 35% of the labour; 3% off paid in full'),
    ).toBeInTheDocument();
    // Read only: nothing on the page changes a setting.
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('opens a setting to its parts, who signs a change, and its last change', async () => {
    renderApp({ at: '/founder/settings', answers: { ...owner, ...answer('founderSettings', settings()) } });
    await userEvent.click(await screen.findByRole('button', { name: 'Show deposit' }));
    expect(screen.getByText('Deposit on labour')).toBeInTheDocument();
    expect(
      screen.getByText(/Ben co-signs\. Last changed .* by Test Owner; 2 in its history\./),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show emoji' }));
    expect(screen.getByText(/Becomes a setting you can change in a later release\./)).toBeInTheDocument();
  });

  it('is offered to an admin, who may change settings, as well as the owner', async () => {
    renderApp({
      at: '/founder/settings',
      answers: { ...answer('me', meAs('admin', 'Test Admin')), ...answer('founderSettings', settings()) },
    });
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Settings' }).length).toBeGreaterThan(0);
  });

  it('changes the price card only through a preview of what it would do', async () => {
    const edit = {
      hourlyPence: 4_500,
      minimumChargePence: 6_000,
      materialsMarkupPercent: 27,
      tvMountMinimumPence: 9_500,
      emergency: null,
    };
    const view = settings();
    view.groups[1]!.settings.push({
      id: 'price_card',
      label: 'Price card',
      source: 'default',
      signer: 'founder',
      summary: '£45 an hour, £60 minimum, 27% on materials',
      facts: [],
      edit,
      lastChange: null,
    });
    const preview = {
      previewKey: 'key-1',
      changes: [{ label: 'Hourly rate', before: '£45', after: '£50' }],
      quotes: [{ title: 'Hang a door', beforePence: 9_000, afterPence: 9_800 }],
      notes: ['Quotes already sent keep their price.'],
    };
    let completePreview!: (value: typeof preview) => void;
    const pendingPreview = new Promise<typeof preview>((resolve) => {
      completePreview = resolve;
    });
    const { calls } = renderApp({
      at: '/founder/settings',
      answers: {
        ...owner,
        ...answer('founderSettings', view),
        'POST /v1/founder/settings/price_card/preview': pendingPreview,
        ...answer(
          'founderSettingSave',
          { ...view.groups[1]!.settings[1]!, source: 'set' },
          { settingId: 'price_card' },
        ),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Show price card' }));
    await userEvent.click(screen.getByRole('button', { name: 'Change price card' }));
    const form = screen.getByRole('form', { name: 'Change price card' });
    expect(within(form).queryByRole('button', { name: 'Make it live' })).not.toBeInTheDocument();
    // The founder's pricing decision of November 2026: the TV mounting minimum is set here.
    const tvMinimum = within(form).getByLabelText('TV mounting minimum (pounds)');
    expect(tvMinimum).toHaveValue('95');
    await userEvent.clear(tvMinimum);
    await userEvent.type(tvMinimum, '120');
    const hourly = within(form).getByLabelText('Hourly rate (pounds)');
    await userEvent.clear(hourly);
    await userEvent.type(hourly, '50');
    await userEvent.click(within(form).getByRole('button', { name: 'Preview the change' }));
    await waitFor(() => expect(calls.some((call) => call.path.endsWith('/preview'))).toBe(true));
    await userEvent.clear(hourly);
    await userEvent.type(hourly, '60');
    await act(async () => completePreview(preview));
    expect(within(form).queryByRole('button', { name: 'Make it live' })).not.toBeInTheDocument();
    await userEvent.clear(hourly);
    await userEvent.type(hourly, '50');
    await userEvent.click(within(form).getByRole('button', { name: 'Preview the change' }));
    expect(await within(form).findByText('£45 → £50')).toBeInTheDocument();
    expect(within(form).getByRole('cell', { name: 'Hang a door' })).toBeInTheDocument();
    await userEvent.type(within(form).getByLabelText('Why (optional, kept with the change)'), 'New rates');
    await userEvent.click(within(form).getByRole('button', { name: 'Make it live' }));
    const save = calls.find(
      (call) => call.method === 'POST' && call.path.endsWith('/v1/founder/settings/price_card'),
    );
    expect(save?.body).toEqual({
      edit: { ...edit, hourlyPence: 5_000, tvMountMinimumPence: 12_000 },
      previewKey: 'key-1',
      reason: 'New rates',
    });
    expect(calls.find((call) => call.path.endsWith('/preview'))?.body).toEqual({
      ...edit,
      hourlyPence: 5_000,
      tvMountMinimumPence: 12_000,
    });
  });

  it('changes when a call is offered and the big-job threshold through the preview of the rule the desk is told', async () => {
    const edit = { policy: 'selective', thresholdPence: 30_000 };
    const view = settings();
    view.groups[0]!.settings.push({
      id: 'call_offer',
      label: 'Call offer',
      source: 'default',
      signer: 'founder',
      summary: 'Offer a call only where it helps',
      facts: [],
      edit,
      lastChange: null,
    });
    const preview = {
      previewKey: 'key-call',
      changes: [
        {
          label: 'The desk is told',
          before: 'Offer a call only where it helps',
          after: 'Offer a call only when the customer asks for one',
        },
      ],
      quotes: [],
      notes: ['The desk follows this from its next reply.'],
    };
    const { calls } = renderApp({
      at: '/founder/settings',
      answers: {
        ...owner,
        ...answer('founderSettings', view),
        ...answer('founderSettingPreview', preview, { settingId: 'call_offer' }),
        ...answer(
          'founderSettingSave',
          { ...view.groups[0]!.settings[1]!, source: 'set' },
          { settingId: 'call_offer' },
        ),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Show call offer' }));
    await userEvent.click(screen.getByRole('button', { name: 'Change call offer' }));
    const form = screen.getByRole('form', { name: 'Change call offer' });
    await userEvent.selectOptions(within(form).getByLabelText('Offer a call'), 'on_request');
    const threshold = within(form).getByLabelText('A quote from this amount offers a call (pounds)');
    await userEvent.clear(threshold);
    await userEvent.type(threshold, '500');
    await userEvent.click(within(form).getByRole('button', { name: 'Preview the change' }));
    expect(
      await within(form).findByText(
        'Offer a call only where it helps → Offer a call only when the customer asks for one',
      ),
    ).toBeInTheDocument();
    await userEvent.click(within(form).getByRole('button', { name: 'Make it live' }));
    expect(calls.find((call) => call.path.endsWith('/preview'))?.body).toEqual({
      policy: 'on_request',
      thresholdPence: 50_000,
    });
    expect(
      calls.find((call) => call.method === 'POST' && call.path.endsWith('/v1/founder/settings/call_offer'))
        ?.body,
    ).toMatchObject({ edit: { policy: 'on_request', thresholdPence: 50_000 }, previewKey: 'key-call' });
  });

  // HAO-1300: the weekly drafting switch is changed only through the preview, and shows no control without the right.
  it('turns Growth drafts on only through the preview, and offers no control to someone who may not', async () => {
    const entry = (edit: { enabled: boolean } | null) => ({
      id: 'growth_drafts',
      label: 'Growth drafts',
      source: 'default' as const,
      signer: 'founder' as const,
      summary: 'Off',
      facts: [],
      edit,
      lastChange: null,
    });
    const view = settings();
    view.groups[0]!.settings.push(entry({ enabled: false }));
    const preview = {
      previewKey: 'key-growth',
      changes: [{ label: 'Growth drafts', before: 'Off', after: 'On' }],
      quotes: [],
      notes: ['Nothing reaches a customer until you approve it.'],
    };
    const { calls } = renderApp({
      at: '/founder/settings',
      answers: {
        ...owner,
        ...answer('founderSettings', view),
        ...answer('founderSettingPreview', preview, { settingId: 'growth_drafts' }),
        ...answer('founderSettingSave', entry({ enabled: true }), { settingId: 'growth_drafts' }),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Show growth drafts' }));
    await userEvent.click(screen.getByRole('button', { name: 'Change growth drafts' }));
    const form = screen.getByRole('form', { name: 'Change growth drafts' });
    await userEvent.click(
      within(form).getByRole('checkbox', { name: /Draft a page and an offer each week/ }),
    );
    await userEvent.click(within(form).getByRole('button', { name: 'Preview the change' }));
    expect(await within(form).findByText('Off → On')).toBeInTheDocument();
    // Nothing is saved until the founder confirms the preview.
    expect(
      calls.some(
        (call) => call.method === 'POST' && call.path.endsWith('/v1/founder/settings/growth_drafts'),
      ),
    ).toBe(false);
    await userEvent.click(within(form).getByRole('button', { name: 'Make it live' }));
    expect(
      calls.find((call) => call.method === 'POST' && call.path.endsWith('/v1/founder/settings/growth_drafts'))
        ?.body,
    ).toMatchObject({ edit: { enabled: true }, previewKey: 'key-growth' });
  });

  // HAO-2130: the founder sets the monthly cap on calls through the treg caller in dollars, and the page sends it as a number.
  it('previews the treg cap in dollars and saves only what was previewed', async () => {
    const entry = (usd: number) => ({
      id: 'growth_treg_cap',
      label: 'Monthly cap on calls through the treg caller',
      source: 'default' as const,
      signer: 'founder' as const,
      summary:
        'At most $5 a month on calls through the treg caller, which the Maps rank check is not one of; a call that would pass it is not sent',
      facts: [],
      edit: { usd },
      lastChange: null,
    });
    const view = settings();
    view.groups[0]!.settings.push(entry(5));
    const preview = {
      previewKey: 'key-treg',
      changes: [{ label: 'Monthly cap on calls through the treg caller', before: '$5', after: '$12.5' }],
      quotes: [],
      notes: ['A call that would take the calendar month’s treg spend past $12.5 is not sent.'],
    };
    const { calls } = renderApp({
      at: '/founder/settings',
      answers: {
        ...owner,
        ...answer('founderSettings', view),
        ...answer('founderSettingPreview', preview, { settingId: 'growth_treg_cap' }),
        ...answer('founderSettingSave', entry(12.5), { settingId: 'growth_treg_cap' }),
      },
    });
    await userEvent.click(
      await screen.findByRole('button', { name: 'Show monthly cap on calls through the treg caller' }),
    );
    await userEvent.click(
      screen.getByRole('button', { name: 'Change monthly cap on calls through the treg caller' }),
    );
    const form = screen.getByRole('form', { name: 'Change monthly cap on calls through the treg caller' });
    const field = within(form).getByRole('textbox');
    expect(field).toHaveValue('5');
    await userEvent.clear(field);
    await userEvent.type(field, '12.50');
    await userEvent.click(within(form).getByRole('button', { name: 'Preview the change' }));
    expect(await within(form).findByText(/past \$12\.5 is not sent/)).toBeInTheDocument();
    await userEvent.click(within(form).getByRole('button', { name: 'Make it live' }));
    expect(
      calls.find(
        (call) => call.method === 'POST' && call.path.endsWith('/v1/founder/settings/growth_treg_cap'),
      )?.body,
    ).toMatchObject({ edit: { usd: 12.5 }, previewKey: 'key-treg' });
  });

  // HAO-1940 milestone 7 and HAO-725 part review-ask: the server prepares the profile's own address for the
  // business that owns it, so the founder opens the form, sees its preview and confirms once.
  describe('the Review link', () => {
    const link = 'https://search.google.com/local/writereview?placeid=ChIJQa8rVwLBeUgRpMFt67kxqHE';
    const entry = (url: string, prepared?: { url: string }) => ({
      id: 'review_link',
      label: 'Review link',
      source: 'default' as const,
      signer: 'founder' as const,
      summary: 'No link set: the agent asks for no review',
      facts: [],
      edit: { url },
      ...(prepared ? { prepared } : {}),
      lastChange: null,
    });
    const preview = {
      previewKey: 'key-review',
      changes: [{ label: 'Review link', before: 'None', after: link }],
      quotes: [],
      notes: [
        `Thanks for letting us know, Sam. If you have a minute, a short review helps other people find us: ${link}`,
      ],
    };
    const open = (prepared?: { url: string }) => {
      const view = settings();
      view.groups[0]!.settings.push(entry('', prepared));
      return renderApp({
        at: '/founder/settings',
        answers: {
          ...owner,
          ...answer('founderSettings', view),
          ...answer('founderSettingPreview', preview, { settingId: 'review_link' }),
          ...answer('founderSettingSave', entry(link), { settingId: 'review_link' }),
        },
      });
    };

    it('opens already previewed with the prepared address, and saves it with one confirmation', async () => {
      const { calls } = open({ url: link });
      await userEvent.click(await screen.findByRole('button', { name: 'Show review link' }));
      await userEvent.click(screen.getByRole('button', { name: 'Change review link' }));
      const form = screen.getByRole('form', { name: 'Change review link' });
      expect(within(form).getByRole('textbox', { name: /Where happy customers/ })).toHaveValue(link);
      expect(await within(form).findByText(/a short review helps other people find us/)).toBeInTheDocument();
      await userEvent.click(within(form).getByRole('button', { name: 'Make it live' }));
      expect(
        calls
          .filter((call) => call.method === 'POST' && call.path.endsWith('/v1/founder/settings/review_link'))
          .map((call) => call.body),
      ).toMatchObject([{ edit: { url: link }, previewKey: 'key-review' }]);
    });

    it('previews and saves a different link typed by hand over the prepared one, unchanged', async () => {
      const typed = 'https://reviews.example.invalid/handy';
      const { calls } = open({ url: link });
      await userEvent.click(await screen.findByRole('button', { name: 'Show review link' }));
      await userEvent.click(screen.getByRole('button', { name: 'Change review link' }));
      const form = screen.getByRole('form', { name: 'Change review link' });
      const field = within(form).getByRole('textbox', { name: /Where happy customers/ });
      await within(form).findByRole('button', { name: 'Make it live' });
      await userEvent.clear(field);
      await userEvent.type(field, typed);
      // Editing drops the preview of the prepared link; the typed one is previewed before it can go live.
      expect(within(form).queryByRole('button', { name: 'Make it live' })).toBeNull();
      await userEvent.click(within(form).getByRole('button', { name: 'Preview the change' }));
      await userEvent.click(await within(form).findByRole('button', { name: 'Make it live' }));
      const posts = calls.filter(
        (call) => call.method === 'POST' && call.path.includes('/v1/founder/settings/review_link'),
      );
      expect(posts.map((call) => call.body)).toMatchObject([
        { url: link },
        { url: typed },
        { edit: { url: typed }, previewKey: 'key-review' },
      ]);
    });

    it('opens empty and unpreviewed for a business with no prepared address, and previews what is typed', async () => {
      const { calls } = open();
      await userEvent.click(await screen.findByRole('button', { name: 'Show review link' }));
      await userEvent.click(screen.getByRole('button', { name: 'Change review link' }));
      const form = screen.getByRole('form', { name: 'Change review link' });
      expect(within(form).getByRole('textbox')).toHaveValue('');
      expect(within(form).queryByRole('button', { name: 'Make it live' })).toBeNull();
      expect(calls.some((call) => call.path.endsWith('/v1/founder/settings/review_link/preview'))).toBe(
        false,
      );
      await userEvent.type(within(form).getByRole('textbox'), link);
      await userEvent.click(within(form).getByRole('button', { name: 'Preview the change' }));
      expect(await within(form).findByRole('button', { name: 'Make it live' })).toBeInTheDocument();
    });
  });

  it('shows Growth drafts with no change button when the viewer may not turn it on', async () => {
    const view = settings();
    view.groups[0]!.settings.push({
      id: 'growth_drafts',
      label: 'Growth drafts',
      source: 'default',
      signer: 'founder',
      summary: 'Off',
      facts: [],
      edit: null,
      lastChange: null,
    });
    renderApp({ at: '/founder/settings', answers: { ...owner, ...answer('founderSettings', view) } });
    await userEvent.click(await screen.findByRole('button', { name: 'Show growth drafts' }));
    expect(screen.queryByRole('button', { name: 'Change growth drafts' })).toBeNull();
  });

  // Intent: HAO-876 plan card, "strategy preview and rollback in the founder's settings".
  it('switches who gets a booked day through its preview, and as built is the way back', async () => {
    const edit = { strategy: 'as_built', headStartMinutes: 10, lateHandback: 'last_in_line' };
    const view = settings();
    view.groups[0]!.settings.push({
      id: 'allocation',
      label: 'Who gets a booked day',
      source: 'default',
      signer: 'ben',
      summary: 'Off: a booked day goes to the nearest handyman who is free',
      facts: [],
      edit,
      lastChange: null,
    });
    const preview = {
      previewKey: 'key-allocation',
      changes: [{ label: 'Who gets a booked day', before: 'as_built', after: 'short_drives' }],
      quotes: [],
      notes: ['As built is the way back.'],
    };
    const { calls } = renderApp({
      at: '/founder/settings',
      answers: {
        ...owner,
        ...answer('founderSettings', view),
        ...answer('founderSettingPreview', preview, { settingId: 'allocation' }),
        ...answer(
          'founderSettingSave',
          { ...view.groups[0]!.settings[1]!, source: 'set' },
          { settingId: 'allocation' },
        ),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Show who gets a booked day' }));
    await userEvent.click(screen.getByRole('button', { name: 'Change who gets a booked day' }));
    const form = screen.getByRole('form', { name: 'Change who gets a booked day' });
    await userEvent.selectOptions(within(form).getByLabelText('Who gets a booked day'), 'short_drives');
    await userEvent.selectOptions(within(form).getByLabelText('A hand-back inside 48 hours'), 'bar');
    await userEvent.click(within(form).getByRole('button', { name: 'Preview the change' }));
    expect(await within(form).findByText('as_built → short_drives')).toBeInTheDocument();
    expect(calls.find((call) => call.path.endsWith('/preview'))?.body).toEqual({
      strategy: 'short_drives',
      headStartMinutes: 10,
      lateHandback: 'bar',
    });
  });
});
