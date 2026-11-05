// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { ConversationWhy } from './ConversationThread';

it('shows recorded reasons, context evidence and versioned price factors in an expandable panel', async () => {
  render(
    <ConversationWhy
      why={{
        cases: [
          {
            caseFileId: 'case',
            context: {
              caseFileId: 'case',
              reading: null,
              mark: null,
              evidence: [
                { kind: 'asks_best_price', value: true, confidence: 1, quote: 'Can you do better?' },
              ],
              picture: {
                schemaVersion: 1,
                version: 2,
                facts: [],
                history: [],
                evidence: [],
                notices: [
                  {
                    id: 'notice',
                    dimension: 'property',
                    value: 'own_home',
                    polarity: 'asserted',
                    quote: "It's my own house, not a rental.",
                    sourceTurnId: 'turn',
                    observedAt: '2026-11-04T10:00:00.000Z',
                  },
                ],
              },
            },
            decisions: [
              {
                id: 'decision',
                at: '2026-11-04T10:00:00Z',
                agent: 'lead',
                action: 'send_message',
                reason: 'The customer asked about the next step.',
              },
            ],
          },
        ],
        quotes: [
          {
            versionId: 'quote',
            version: 2,
            status: 'draft',
            totalPence: 12300,
            depositPence: 4300,
            factors: [{ name: 'travelDistanceMiles', value: '5' }],
          },
        ],
      }}
    />,
  );
  await userEvent.click(screen.getByText('Why the desk chose this'));
  expect(screen.getByText('Context: unknown')).toBeVisible();
  expect(screen.getByText('The customer asked about the next step.')).toBeVisible();
  expect(screen.getByText(/asks_best_price/)).toHaveTextContent('Can you do better?');
  // An ambiguous picture statement is read here as a notice; it is on no queue.
  expect(screen.getByRole('list', { name: 'Customer statements to check' })).toHaveTextContent(
    "To check, not confirmed: property own home — “It's my own house, not a rental.”",
  );
  expect(screen.getByText(/travelDistanceMiles/)).toHaveTextContent('5');
  expect(screen.getByText(/£123.00/)).toHaveTextContent('upfront £43.00');
});
