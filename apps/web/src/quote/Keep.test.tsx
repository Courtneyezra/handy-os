// @vitest-environment jsdom
/**
 * The booked page's two asks of a paid homeowner. Intent: the approved homeowner-portal plan: one tap
 * keeps the job in Handy Home, and "Getting in and parking" is asked after booking and saved to the home
 * file. The client is the contract's calls, answered by hand; no session, no network.
 */
import '@testing-library/jest-dom/vitest';
import '../test/dom';
import type { QuotePageView } from '@handy-os/contracts';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as analytics from '../analytics/analytics';
import { QuoteFailure, type QuoteClient } from './api';
import { useQuoteView } from './express/useQuoteView';
import { BookAgainTap, GettingIn, KeepJob } from './Keep';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Only what these two cards read of the page. */
const booked = (extra: Partial<QuotePageView> = {}) =>
  ({ state: 'accepted', handymanName: 'Sam', ...extra }) as unknown as QuotePageView;
const asClient = (client: Partial<QuoteClient>) => client as QuoteClient;

describe('keeping the job', () => {
  it('offers the tap on a paid job and says so once it is kept', async () => {
    const keepInPortal = vi.fn().mockResolvedValue(booked({ portal: { state: 'kept' } }));
    render(<KeepJob view={booked({ portal: { state: 'offer' } })} client={asClient({ keepInPortal })} />);
    await userEvent.click(screen.getByRole('button', { name: 'Keep this job' }));
    expect(await screen.findByRole('heading', { name: 'Kept in Handy Home' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/private link/);
    expect(keepInPortal).toHaveBeenCalledTimes(1);
  });

  it('shows nothing where the page offers nothing, and a problem where the tap fails', async () => {
    const { container, rerender } = render(
      <KeepJob view={booked()} client={asClient({ keepInPortal: vi.fn() })} />,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(
      <KeepJob
        view={booked({ portal: { state: 'offer' } })}
        client={asClient({ keepInPortal: vi.fn().mockRejectedValue(new QuoteFailure(500, 'error')) })}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Keep this job' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not do that just now');
  });
});

describe('what the page says of the text', () => {
  const tap = async (portal: NonNullable<QuotePageView['portal']>) => {
    const keepInPortal = vi.fn().mockResolvedValue(booked({ portal }));
    render(<KeepJob view={booked({ portal: { state: 'offer' } })} client={asClient({ keepInPortal })} />);
    await userEvent.click(screen.getByRole('button', { name: 'Keep this job' }));
  };

  it('counts the account once when it opens, and says a confirmed text went', async () => {
    const counted = vi.spyOn(analytics, 'trackPortal').mockImplementation(() => {});
    await tap({ state: 'kept', delivery: 'sent', joined: true });
    expect(await screen.findByRole('status')).toHaveTextContent('We have texted a private link');
    expect(counted.mock.calls).toEqual([['portal_joined']]);
  });

  it('keeps the tap and names the problem when the text did not go, but still counts the account', async () => {
    const counted = vi.spyOn(analytics, 'trackPortal').mockImplementation(() => {});
    await tap({ state: 'offer', delivery: 'failed', joined: true });
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not text your link just now');
    expect(screen.getByRole('button', { name: 'Keep this job' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Kept in Handy Home' })).not.toBeInTheDocument();
    expect(counted.mock.calls).toEqual([['portal_joined']]);
  });

  it('does not say a text arrived when the gate has not confirmed it, and counts no join on a repeat tap', async () => {
    const counted = vi.spyOn(analytics, 'trackPortal').mockImplementation(() => {});
    await tap({ state: 'kept', delivery: 'unconfirmed' });
    expect(await screen.findByRole('status')).toHaveTextContent('We are sending a private link');
    expect(screen.getByRole('status')).not.toHaveTextContent('We have texted');
    expect(counted).not.toHaveBeenCalled();
  });

  it('asks to recover by number, and keeps the tap, when no number can be trusted', async () => {
    const counted = vi.spyOn(analytics, 'trackPortal').mockImplementation(() => {});
    await tap({ state: 'offer', delivery: 'no_number', joined: true });
    expect(await screen.findByRole('alert')).toHaveTextContent('by your mobile number');
    expect(screen.getByRole('link', { name: 'Send me my link' })).toHaveAttribute('href', '/handy-home');
    expect(screen.getByRole('button', { name: 'Keep this job' })).toBeInTheDocument();
    expect(counted.mock.calls).toEqual([['portal_joined']]);
  });

  it('says nothing of delivery on a reload of a kept page, and offers the tap afresh after it was confirmed', async () => {
    const keepInPortal = vi.fn().mockResolvedValue(booked({ portal: { state: 'kept', delivery: 'sent' } }));
    const { rerender } = render(
      <KeepJob view={booked({ portal: { state: 'kept' } })} client={asClient({ keepInPortal })} />,
    );
    expect(screen.getByRole('status')).not.toHaveTextContent('We have texted');
    expect(screen.getByRole('status')).not.toHaveTextContent('We are sending');
    rerender(<KeepJob view={booked({ portal: { state: 'offer' } })} client={asClient({ keepInPortal })} />);
    await userEvent.click(screen.getByRole('button', { name: 'Keep this job' }));
    expect(await screen.findByRole('status')).toHaveTextContent('We have texted a private link');
  });

  it('follows each fresh read of the page: a page that offers the tap again, or none, replaces the tap’s answer', async () => {
    const keepInPortal = vi.fn().mockResolvedValue(booked({ portal: { state: 'kept', delivery: 'sent' } }));
    const { rerender, container } = render(
      <KeepJob view={booked({ portal: { state: 'offer' } })} client={asClient({ keepInPortal })} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Keep this job' }));
    expect(await screen.findByRole('heading', { name: 'Kept in Handy Home' })).toBeInTheDocument();
    // Read again and still offered (the link was lost, say): the tap is there to press, with no claim of a link.
    rerender(<KeepJob view={booked({ portal: { state: 'offer' } })} client={asClient({ keepInPortal })} />);
    expect(screen.getByRole('button', { name: 'Keep this job' })).toBeInTheDocument();
    expect(screen.queryByText(/We have texted/)).not.toBeInTheDocument();
    rerender(<KeepJob view={booked()} client={asClient({ keepInPortal })} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('the page read through the quote query', () => {
  it('drops a confirmed tap when a fresh read says the same offer again', async () => {
    const keepInPortal = vi.fn().mockResolvedValue(booked({ portal: { state: 'kept', delivery: 'sent' } }));
    const client = asClient({
      open: vi.fn().mockResolvedValue(booked({ portal: { state: 'offer' } })),
      view: vi.fn().mockImplementation(async () => booked({ portal: { state: 'offer' } })),
      keepInPortal,
    });
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function Page() {
      const read = useQuoteView(client, null);
      return read.data ? <KeepJob view={read.data} client={client} /> : null;
    }
    render(
      <QueryClientProvider client={queries}>
        <Page />
      </QueryClientProvider>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Keep this job' }));
    expect(await screen.findByRole('heading', { name: 'Kept in Handy Home' })).toBeInTheDocument();
    await queries.refetchQueries({ queryKey: ['quote'] });
    expect(await screen.findByRole('button', { name: 'Keep this job' })).toBeInTheDocument();
    expect(screen.queryByText(/We have texted/)).not.toBeInTheDocument();
  });
});

describe('getting in and parking', () => {
  it('saves what the customer writes and then shows it with a way to change it', async () => {
    const saved = booked({ access: { accessNotes: 'Side gate is open', parkingNotes: null } });
    const access = vi.fn().mockResolvedValue(saved);
    const empty = booked({ access: { accessNotes: null, parkingNotes: null } });
    // The page re-reads the quote when a save is reported, as it does in use.
    function Page() {
      const [view, setView] = useState(empty);
      return <GettingIn view={view} client={asClient({ access })} onSaved={() => setView(saved)} />;
    }
    render(<Page />);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await userEvent.type(screen.getByRole('textbox', { name: /Getting in/ }), 'Side gate is open');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(access).toHaveBeenCalledWith({ accessNotes: 'Side gate is open', parkingNotes: '' });
    expect(await screen.findByText('Side gate is open')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change' })).toBeInTheDocument();
  });

  it('is not shown where the office wrote the home’s words', () => {
    const { container } = render(<GettingIn view={booked()} client={asClient({ access: vi.fn() })} />);
    expect(container).toBeEmptyDOMElement();
  });
});

// Intent: the approved perks answer, "Book again in one tap from the job's link", and the review's
// finding that the link alone is no proof of the account: the offer is Handy Home' own, read as its session.
describe('booking a finished job again', () => {
  const offer = { jobId: '5b1f0c2e-4a6d-4e0b-9d7a-1c2b3a4d5e6f', handyman: 'Sam', started: false };

  it('sends the note as the account, says it is started, and counts it once', async () => {
    const counted = vi.spyOn(analytics, 'trackPortal').mockImplementation(() => {});
    const bookAgain = vi
      .fn()
      .mockResolvedValue({ jobId: 'f'.repeat(8) + '-0000-4000-8000-000000000000', created: true });
    const offered = vi.fn();
    render(
      <BookAgainTap
        client={asClient({ bookAgainOffer: vi.fn().mockResolvedValue(offer), bookAgain })}
        onOffered={offered}
      />,
    );
    expect(await screen.findByText(/Sam is asked first, if they are free/)).toBeInTheDocument();
    expect(offered).toHaveBeenCalledWith(true);
    await userEvent.type(screen.getByRole('textbox', { name: /Anything different/ }), 'Also the gate');
    await userEvent.click(screen.getByRole('button', { name: 'Book again' }));
    expect(await screen.findByRole('status')).toHaveTextContent('We have it');
    expect(bookAgain).toHaveBeenCalledWith(offer.jobId, { note: 'Also the gate' });
    expect(counted.mock.calls).toEqual([['portal_book_again']]);
  });

  it('counts nothing when the tap found the job already open', async () => {
    const counted = vi.spyOn(analytics, 'trackPortal').mockImplementation(() => {});
    const bookAgain = vi.fn().mockResolvedValue({ jobId: offer.jobId, created: false });
    render(
      <BookAgainTap client={asClient({ bookAgainOffer: vi.fn().mockResolvedValue(offer), bookAgain })} />,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Book again' }));
    expect(await screen.findByRole('status')).toHaveTextContent('We have it');
    expect(counted).not.toHaveBeenCalled();
  });

  it('shows nothing, and says so, to a link opened without a matching Handy Home session', async () => {
    const offered = vi.fn();
    const { container } = render(
      <BookAgainTap
        client={asClient({ bookAgainOffer: vi.fn().mockResolvedValue(null), bookAgain: vi.fn() })}
        onOffered={offered}
      />,
    );
    await vi.waitFor(() => expect(offered).toHaveBeenCalledWith(false));
    expect(container).toBeEmptyDOMElement();
  });

  it('goes, and gives the page its ordinary ask back, when Handy Home refuses the tap, counting nothing', async () => {
    const counted = vi.spyOn(analytics, 'trackPortal').mockImplementation(() => {});
    const bookAgain = vi.fn().mockRejectedValue(new QuoteFailure(401, 'unauthorized'));
    const offered = vi.fn();
    const { container } = render(
      <BookAgainTap
        client={asClient({ bookAgainOffer: vi.fn().mockResolvedValue(offer), bookAgain })}
        onOffered={offered}
      />,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Book again' }));
    await vi.waitFor(() => expect(offered).toHaveBeenLastCalledWith(false));
    expect(container).toBeEmptyDOMElement();
    expect(counted).not.toHaveBeenCalled();
  });

  it('names no handyman when none is known, and the usual vetted wording stands', async () => {
    render(
      <BookAgainTap
        client={asClient({
          bookAgainOffer: vi.fn().mockResolvedValue({ ...offer, handyman: null }),
          bookAgain: vi.fn(),
        })}
      />,
    );
    expect(await screen.findByText(/One of our vetted handymen does it/)).toBeInTheDocument();
  });
});
