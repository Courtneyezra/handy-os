// @vitest-environment jsdom
/**
 * A landlord with no card to approve with pays the tenant's repair on the pay sheet of their page.
 * On Handy's instant price that sheet books through the picks route, as the express page does:
 * the ordinary checkout refuses a job with no lead handyman, which is the usual tenant repair.
 */
import '@testing-library/jest-dom/vitest';
import '../../test/dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ClockProvider } from '../../lib/clock';
import { expressView, fakeApi } from '../express/fixtures';
import { QuoteRouter } from '../express/QuoteRouter';
import { picksView, withPicks } from './fixtures';

const NOW = new Date('2026-12-04T10:00:00.000Z');

afterEach(() => cleanup());

describe("a landlord's page on Handy's instant price", () => {
  it('pays through the instant booking route on the days the booking accepts, and plays no opening', async () => {
    const base = expressView();
    const page = expressView({
      quote: { ...base.quote!, dateTiers: [] },
      repairHome: '14 Test Road, Beeston, NG9 2AB',
      landlord: {
        savedCard: null,
        limitPence: 15_000,
        withinLimit: true,
        tenantDays: [{ day: '2026-12-08', slot: 'am' }],
        bookedUnderLimit: false,
      },
    });
    const api = fakeApi(page);
    const client = withPicks(
      api.client,
      picksView({
        instant: {
          totalPence: 20_000,
          depositPence: 6_000,
          fastTrack: null,
          checkFirst: false,
          days: [{ day: '2026-12-08', slots: ['am', 'pm'] }],
          priority: null,
          flexible: null,
        },
      }),
    );
    const paid: string[] = [];
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })
        }
      >
        <ClockProvider value={() => NOW}>
          <QuoteRouter
            client={client}
            returnedFromPaying={false}
            onPay={(url) => paid.push(url)}
            firstVisit={true}
            onSeen={() => undefined}
            storedGift={null}
            onGiftChange={() => undefined}
            live={{ intro: true, gift: null }}
          />
        </ClockProvider>
      </QueryClientProvider>,
    );

    // A first open holds the recap screen about two seconds before the page draws.
    expect(
      await screen.findByText(/Your tenant’s repair at 14 Test Road/, undefined, { timeout: 6_000 }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Approve and pay/ })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: /Tue 8 Dec/ }));
    fireEvent.click(screen.getByRole('button', { name: /Morning/ }));
    fireEvent.click(await screen.findByRole('button', { name: /pay £\d/i }));

    await waitFor(() => expect(paid).toEqual(['https://pay.example.invalid/instant']));
    expect(client.fake.instantBookings).toEqual([expect.objectContaining({ day: '2026-12-08', slot: 'am' })]);
  });
});
