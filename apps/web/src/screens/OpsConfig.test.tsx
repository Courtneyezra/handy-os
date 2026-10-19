// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

it('shows the approved templates read only, and who owns each config not on main yet', async () => {
  renderApp({
    at: '/desk/config',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('opsConfig', {
        sections: [
          {
            key: 'templates',
            title: 'Approved templates',
            owner: 'The outbound gate (packages/comms)',
            available: true,
            reason: null,
            source: 'packages/contracts/src/approved-templates.ts',
            templates: [
              {
                purpose: 'quote_ready_link',
                category: 'utility',
                body: 'Hi {{1}}, your quote is ready: {{2}}.',
                slots: ['name', 'link'],
                contentSid: 'HXe181e8dc98db5977824e58d7190b7af1',
                overridden: false,
              },
            ],
          },
          {
            key: 'taxonomy',
            title: 'Category taxonomy',
            owner: 'WP4',
            available: false,
            reason: 'Not on main yet: WP4 adds the versioned taxonomy file.',
            source: null,
          },
        ],
      }),
    },
  });
  const templates = await screen.findByRole('list', { name: 'Approved templates' });
  const quote = within(templates).getByRole('listitem', { name: 'quote_ready_link' });
  expect(quote).toHaveTextContent('Slots: name, link');
  expect(quote).toHaveTextContent('HXe181e8dc98db5977824e58d7190b7af1');
  const taxonomy = screen.getByRole('region', { name: 'Category taxonomy' });
  expect(taxonomy).toHaveTextContent('Owned by WP4');
  expect(taxonomy).toHaveTextContent('Not on main yet');
  expect(within(taxonomy).queryByRole('button')).toBeNull();
});

it('renders the effective discount tiers without editing controls', async () => {
  renderApp({
    at: '/desk/config',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('opsConfig', {
        sections: [
          {
            key: 'discount_tiers',
            title: 'Flex discount tiers',
            owner: 'WP5',
            available: true,
            reason: null,
            source: 'quoting.flex_tiers',
            discountTiers: {
              roundToWholePounds: false,
              tiers: [
                {
                  tier: 'flex',
                  label: 'Flex',
                  summary: 'Choose three dates',
                  discountBps: 1250,
                  windowDays: 7,
                  horizonDays: 14,
                  chooser: 'up_to_dates',
                  maxDates: 3,
                  confirmNoticeHours: 0,
                  popular: true,
                },
              ],
            },
          },
        ],
      }),
    },
  });
  const tiers = await screen.findByRole('list', { name: 'Discount tiers' });
  expect(tiers).toHaveTextContent('12.5% discount');
  expect(tiers).toHaveTextContent('7 day window');
  expect(tiers).toHaveTextContent('14 day horizon');
  expect(tiers).toHaveTextContent('up to dates');
  expect(tiers).toHaveTextContent('up to 3 dates');
  expect(tiers).toHaveTextContent('0 hours confirmation notice');
  expect(tiers).toHaveTextContent('Most popular');
  const section = screen.getByRole('region', { name: 'Flex discount tiers' });
  expect(section).toHaveTextContent('Round discounted prices to whole pounds: No');
  expect(within(section).queryByRole('button')).toBeNull();
  expect(within(section).queryByRole('textbox')).toBeNull();
});
