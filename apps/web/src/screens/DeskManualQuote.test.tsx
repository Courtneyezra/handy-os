// @vitest-environment jsdom
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { answer, renderApp } from '../test/harness';
import { job, meAs } from '../test/fixtures';

const work = job(1);
const params = { jobId: work.jobId };
const start = {
  jobId: work.jobId,
  available: true,
  services: [
    { skuCode: 'TAP-CARTRIDGE-01', name: 'Replace tap cartridge', shape: 'fixed' as const, tiers: [] },
  ],
  materials: [{ skuCode: 'MAT-PTFE', name: 'PTFE tape' }],
  receipts: [],
  emergencyRate: { version: 1, hourlyPence: 9000, minimumChargePence: 9000 },
};
const base = {
  ...answer('me', meAs('operator')),
  ...answer('deskJobs', {
    jobs: [
      {
        ...work,
        customerName: 'Taylor Sample',
        customerPartyId: '00000000-0000-4000-8000-000000000800',
        leadName: null,
      },
    ],
  }),
  ...answer('deskManualQuote', start, params),
};
it('opens the builder from an existing desk job', async () => {
  renderApp({ at: '/desk/jobs', answers: base });
  expect(await screen.findByRole('link', { name: 'Build a quote' })).toHaveAttribute(
    'href',
    `/desk/jobs/${work.jobId}/manual-quote`,
  );
});
it('requires preview and explicit review before sending human inputs', async () => {
  const view = renderApp({
    at: `/desk/jobs/${work.jobId}/manual-quote`,
    answers: {
      ...base,
      ...answer(
        'deskManualQuotePreview',
        {
          previewKey: 'a'.repeat(64),
          totalPence: 15000,
          depositPence: 4500,
          lines: [
            {
              lineKey: 'shelves',
              description: 'Fit shelves',
              minutes: 120,
              amountPence: 15000,
              materials: [],
            },
          ],
        },
        params,
      ),
      ...answer(
        'deskManualQuoteSend',
        { quoteId: work.jobId, versionId: work.jobId, versionNo: 1, created: true },
        params,
      ),
    },
  });
  await screen.findByRole('heading', { name: 'Build a quote' });
  expect(screen.queryByRole('button', { name: 'Send for handyman review' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Work description'), { target: { value: 'Fit shelves' } });
  fireEvent.change(screen.getByLabelText('Time on site (minutes)'), { target: { value: '120' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add custom work' }));
  fireEvent.click(screen.getByRole('button', { name: 'Preview engine price' }));
  await screen.findByRole('heading', { name: 'Review before sending' });
  expect(view.calls.filter((c) => c.path.endsWith('/send'))).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Back to editing' }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove work' }));
  expect(screen.queryByRole('button', { name: 'Send for handyman review' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Work description'), { target: { value: 'Fit shelves' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add custom work' }));
  fireEvent.click(screen.getByRole('button', { name: 'Preview engine price' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Send for handyman review' }));
  await screen.findByRole('heading', { name: 'Quote sent for handyman review' });
  const call = view.calls.find((c) => c.path.endsWith('/send'));
  expect(call?.body).toMatchObject({
    previewKey: 'a'.repeat(64),
    lines: [{ add: { title: 'Fit shelves', category: 'general_fixing', minutes: 120 } }],
  });
});
it('prices an emergency at the published attendance rate, shown where Ben prices it', async () => {
  const emergencyRate = start.emergencyRate;
  const view = renderApp({
    at: `/desk/jobs/${work.jobId}/manual-quote`,
    answers: {
      ...base,
      ...answer(
        'deskManualQuotePreview',
        {
          previewKey: 'b'.repeat(64),
          emergencyRate,
          totalPence: 18000,
          depositPence: 5400,
          lines: [
            { lineKey: 'leak', description: 'Stop a leak', minutes: 120, amountPence: 18000, materials: [] },
          ],
        },
        params,
      ),
      ...answer(
        'deskManualQuoteSend',
        { quoteId: work.jobId, versionId: work.jobId, versionNo: 1, created: true },
        params,
      ),
    },
  });
  await screen.findByRole('heading', { name: 'Build a quote' });
  expect(
    screen.getByText(/Emergency attendance rate: £90\.00 an hour, at least £90\.00/),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText('Price as an emergency'));
  fireEvent.change(screen.getByLabelText('Work description'), { target: { value: 'Stop a leak' } });
  fireEvent.change(screen.getByLabelText('Time on site (minutes)'), { target: { value: '120' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add custom work' }));
  fireEvent.click(screen.getByRole('button', { name: 'Preview engine price' }));
  await screen.findByText(/Emergency: labour at £90\.00 an hour/);
  expect(view.calls.find((c) => c.path.endsWith('/preview'))?.body).toMatchObject({ emergency: true });
  fireEvent.click(screen.getByRole('button', { name: 'Send for handyman review' }));
  await screen.findByRole('heading', { name: 'Quote sent for handyman review' });
  expect(view.calls.find((c) => c.path.endsWith('/send'))?.body).toMatchObject({
    emergency: true,
    previewKey: 'b'.repeat(64),
  });
});
it('shows a refusal without claiming the quote was sent', async () => {
  const view = renderApp({ at: `/desk/jobs/${work.jobId}/manual-quote`, answers: base });
  await screen.findByRole('heading', { name: 'Build a quote' });
  fireEvent.change(screen.getByLabelText('Service'), { target: { value: 'TAP-CARTRIDGE-01' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add price-list work' }));
  fireEvent.click(screen.getByRole('button', { name: 'Preview engine price' }));
  await screen.findByRole('alert');
  await waitFor(() => expect(view.calls.filter((c) => c.path.endsWith('/send'))).toHaveLength(0));
});

it('keeps the manual builder closed to a handyman without operator authority', async () => {
  const view = renderApp({
    at: `/desk/jobs/${work.jobId}/manual-quote`,
    answers: { ...base, ...answer('me', meAs('contractor')) },
  });
  await screen.findByText('There is nothing at this address');
  expect(view.calls.map((c) => c.path)).toEqual(['/v1/me']);
});

it('disables emergency quoting until a business rate is configured', async () => {
  renderApp({
    at: `/desk/jobs/${work.jobId}/manual-quote`,
    answers: {
      ...base,
      ...answer('deskManualQuote', { ...start, emergencyRate: null }, params),
    },
  });
  expect(await screen.findByText('Set the emergency attendance rate in settings first')).toBeVisible();
  expect(screen.getByLabelText('Price as an emergency')).toBeDisabled();
});
