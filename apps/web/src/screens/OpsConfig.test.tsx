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
