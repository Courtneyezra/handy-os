// @vitest-environment jsdom
/**
 * The ready-to-pay sheet, by what the approved checkout plan says is done: Book and Change open one
 * sheet already chosen, the footer pays by wallet or card fields, the day choices open in place,
 * Priority has no tick, nothing dearer arrives chosen unless it is the only visit, and no press does nothing. The client
 * is the fixture's, which prices as the API does; the wallet and the card fields are stand-ins.
 */
import '@testing-library/jest-dom/vitest';
import '../../test/dom';
import type { QuotePageInteraction, QuoteSheetSettings } from '@handy-os/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { ClockProvider } from '../../lib/clock';
import { pounds } from '../format';
import {
  EXPRESS_VIEW,
  expressView,
  fakeApi,
  fakeCard,
  fakeWallet,
  GIFT_BATH,
  PAY_URL,
  priceOf,
  type FakeApi,
  type FakeCard,
  type FakeWallet,
  type View,
} from './fixtures';
import { QuoteRouter } from './QuoteRouter';

const NOW = new Date('2026-10-06T10:00:00.000Z');
const SLOW = { toastAfterMs: 60_000, toastForMs: 60_000, nudgeAfterMs: 600_000 };

type Sheet = Partial<QuoteSheetSettings>;
const sheetView = (
  over: Partial<View> = {},
  sheet: Sheet = {},
  set: Parameters<typeof expressView>[1] = {},
) => expressView(over, { ...set, sheet });

function show(
  page: View = sheetView(),
  options: { wallet?: FakeWallet; card?: FakeCard } = {},
): { api: FakeApi; paid: string[]; user: ReturnType<typeof userEvent.setup> } {
  const api = fakeApi(page);
  const paid: string[] = [];
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  function Host() {
    const [gift, setGift] = useState<string | null>(null);
    return (
      <QuoteRouter
        client={api.client}
        returnedFromPaying={false}
        onPay={(url) => paid.push(url)}
        firstVisit={false}
        onSeen={() => undefined}
        storedGift={gift}
        onGiftChange={setGift}
        loadWallet={options.wallet?.load}
        loadCard={options.card?.load}
        live={{ intro: false, gift }}
        pace={SLOW}
      />
    );
  }
  render(
    <QueryClientProvider client={queries}>
      <ClockProvider value={() => NOW}>
        <Host />
      </ClockProvider>
    </QueryClientProvider>,
  );
  return { api, paid, user: userEvent.setup() };
}

afterEach(() => cleanup());

/** What the preset visit comes to: the soonest cheaper day, with the free gift. */
const PRESET = priceOf(EXPRESS_VIEW, { tier: 'flex', declined: [], gift: GIFT_BATH });
const PRESET_TODAY = pounds(PRESET.deposit.duePence);

const bar = () => screen.getByRole('region', { name: 'Book and pay' });
const sheet = () => screen.getByRole('dialog', { name: 'Book your visit' });
const footer = () => sheet().querySelector<HTMLElement>('.ex-checkout-foot')!;
/** The footer's own yellow button: absent while the wallet's button is the footer's. */
const footerButton = () => footer().querySelector<HTMLElement>('.ex-book');
const footerSum = () => footer().querySelector('.ex-foot-sum')!.textContent;
const visit = () => within(sheet()).getByRole('region', { name: 'Your visit' });
const priority = () => within(sheet()).getByRole('button', { name: /^Priority/ });
/** The screen a payment lands on, confirming until the API has the booking. */
const PAID = 'Confirming your payment';
const paidScreen = () => screen.findByRole('dialog', { name: PAID });
const reported = (api: FakeApi, name: QuotePageInteraction['name']) =>
  api.interactions.filter((i) => i.name === name);

/** The quote is on screen with the preset visit priced on the bar. */
async function ready(today = PRESET_TODAY) {
  await screen.findByRole('heading', { name: 'Hi Priya,' });
  await waitFor(() => expect(bar().querySelector('.ex-bar-now')!.textContent).toContain(today));
}
async function book() {
  fireEvent.click(within(bar()).getByRole('button', { name: /^Book/ }));
  await screen.findByRole('dialog', { name: 'Book your visit' });
}
/** On a phone with no wallet, once the card fields are there. */
async function onCardFields(card: FakeCard, wallet = fakeWallet(null), page = sheetView()) {
  const shown = show(page, { wallet, card });
  await ready();
  await book();
  await waitFor(() => expect(within(sheet()).getByText('card fields')).toBeVisible());
  await waitFor(() => expect(within(sheet()).queryByText('Loading the card fields…')).toBeNull());
  return shown;
}
async function onWallet(wallet = fakeWallet('apple'), page = sheetView(), card = fakeCard()) {
  const shown = show(page, { wallet, card });
  await ready();
  await book();
  await waitFor(() =>
    expect(within(footer()).getByRole('button', { name: 'Pay by card instead' })).toBeVisible(),
  );
  return { ...shown, wallet, card };
}

describe('the sheet opens ready to pay', () => {
  it('opens from Book with the bar’s day and the deposit chosen, and nothing dearer chosen', async () => {
    const { api } = show();
    await ready();
    await book();
    expect(screen.queryByRole('dialog', { name: 'Review and pay' })).toBeNull();
    expect(visit()).toHaveTextContent('Wed 14 Oct');
    // The guarantee goes by its approved name.
    expect(sheet().querySelector('.ex-trust')!.textContent).toBe('Fixed priceHandy GuaranteeSecure payment');
    expect(footerSum()).toBe(
      `Reserve today${PRESET_TODAY}+${pounds(PRESET.deposit.balancePence)} after the job`,
    );
    const pays = within(sheet()).getByRole('radiogroup', { name: 'How would you like to pay?' });
    expect(within(pays).getByRole('radio', { name: /today/ })).toBeChecked();
    expect(within(pays).getByRole('radio', { name: /in full/ })).not.toBeChecked();
    expect(priority()).toHaveAttribute('aria-pressed', 'false');
    expect(within(sheet()).queryByRole('checkbox', { name: /start within the 14-day/i })).toBeNull();
    // One suggested extra, not ticked; the rest are not offered before paying.
    const adds = within(sheet()).getAllByRole('button', { name: /^(Add|Remove) / });
    expect(adds.map((b) => b.getAttribute('aria-label'))).toEqual(['Add Photo report']);
    expect(adds[0]).toHaveAttribute('aria-pressed', 'false');
    expect(api.checkouts).toEqual([]);
    expect(api.walletCheckouts).toEqual([]);
  });

  it('offers the extras in the order the page is told and adds none of them', async () => {
    const order = ['arrival_window', 'photo_report', 'tenant_liaison', 'key_collection'] as const;
    const { api } = show(
      sheetView({}, { extrasOffered: 'all_before' }, { presentation: { extrasOrder: [...order] } }),
    );
    await ready();
    await book();
    const adds = within(sheet()).getAllByRole('button', { name: /^(Add|Remove) / });
    // The fixture's two offered options, the page's order first.
    expect(adds.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Add Guaranteed 2-hour arrival window',
      'Add Photo report',
    ]);
    expect(adds.every((b) => b.getAttribute('aria-pressed') === 'false')).toBe(true);
    expect(footerSum()).toContain(PRESET_TODAY);
    expect(api.checkouts).toEqual([]);
  });

  it('opens the same sheet from Change, and grows no panel from the bar', async () => {
    const { user } = show();
    await ready();
    await user.click(within(bar()).getByRole('button', { name: 'Change' }));
    expect(sheet()).toHaveFocus();
    expect(screen.queryByRole('heading', { name: 'When suits you?' })).toBeNull();
  });

  it('adds the extra she taps to what is booked, at the API’s price', async () => {
    const card = fakeCard();
    const { user, api } = await onCardFields(card);
    await user.click(within(sheet()).getByRole('button', { name: 'Add Photo report' }));
    const added = priceOf(EXPRESS_VIEW, {
      tier: 'flex',
      declined: [],
      gift: GIFT_BATH,
      options: ['photo_report'],
    });
    await waitFor(() => expect(footerSum()).toContain(pounds(added.deposit.duePence)));
    await user.click(footerButton()!);
    await paidScreen();
    expect(api.walletCheckouts).toEqual([
      expect.objectContaining({ options: ['photo_report'], tier: 'flex', days: ['2026-10-14'] }),
    ]);
  });
});

describe('the footer pays', () => {
  it('is the wallet’s own button at once on a phone with a wallet, and pays what was shown', async () => {
    const { api, wallet } = await onWallet();
    expect(footerButton()).toBeNull();
    expect(within(sheet()).queryByRole('heading', { name: 'Card details' })).toBeNull();
    let sheetOpened: unknown;
    act(() => void (sheetOpened = wallet.handlers!.onClick('apple')));
    expect(sheetOpened).not.toBeNull();
    await act(async () => void (await wallet.handlers!.onApprove(undefined)));
    act(() => wallet.handlers!.onPaid(null));
    await paidScreen();
    expect(api.walletCheckouts).toEqual([
      { paymentOption: 'deposit_then_balance', tier: 'flex', days: ['2026-10-14'], gift: GIFT_BATH },
    ]);
  });

  it('shows card fields at once without a wallet, and a card payment confirms on the page', async () => {
    const card = fakeCard();
    const { user, api, paid } = await onCardFields(card);
    expect(footerButton()).toHaveTextContent(`Pay ${PRESET_TODAY}`);
    expect(within(footer()).queryByRole('button', { name: /instead/ })).toBeNull();
    await user.click(footerButton()!);
    await paidScreen();
    expect(api.walletCheckouts).toHaveLength(1);
    expect(card.confirmed).toEqual([
      { clientSecret: 'pi_invented_secret_invented', returnUrl: expect.stringMatching(/\?paid=1$/) },
    ]);
    expect(api.checkouts).toEqual([]);
    expect(paid).toEqual([]);
  });

  it('swaps the wallet for card fields on Pay by card instead, and back', async () => {
    const { user } = await onWallet();
    await user.click(within(footer()).getByRole('button', { name: 'Pay by card instead' }));
    await waitFor(() => expect(within(sheet()).getByText('card fields')).toBeVisible());
    expect(footerButton()).toHaveTextContent(`Pay ${PRESET_TODAY}`);
    await user.click(within(footer()).getByRole('button', { name: 'Use Apple Pay instead' }));
    expect(footerButton()).toBeNull();
    expect(within(sheet()).getByText('card fields')).not.toBeVisible();
  });

  it('goes to the provider’s card page where the card fields cannot load', async () => {
    const { user, api, paid } = show(sheetView(), { wallet: fakeWallet(null), card: fakeCard('broken') });
    await ready();
    await book();
    const pay = await within(sheet()).findByRole('button', { name: `Pay ${PRESET_TODAY} by card` });
    await user.click(pay);
    await waitFor(() => expect(paid).toEqual([PAY_URL]));
    expect(api.checkouts).toHaveLength(1);
  });

  it('offers an unticked box for offers and news, and sends consent only when it is ticked', async () => {
    for (const ticked of [false, true]) {
      cleanup();
      const { user, api } = show(sheetView(), { wallet: fakeWallet(null), card: fakeCard('broken') });
      await ready();
      await book();
      const box = within(sheet()).getByRole('checkbox', { name: /offers and news from/ });
      expect(box).not.toBeChecked();
      expect(box.closest('label')!.textContent).not.toMatch(/\bAI\b/);
      if (ticked) await user.click(box);
      await user.click(await within(sheet()).findByRole('button', { name: `Pay ${PRESET_TODAY} by card` }));
      await waitFor(() => expect(api.checkouts).toHaveLength(1));
      if (ticked) expect(api.checkouts[0]).toMatchObject({ marketingConsent: true });
      else expect(api.checkouts[0]).not.toHaveProperty('marketingConsent');
    }
  });

  it('offers no such box where another party is named to pay', async () => {
    show(sheetView({ payerNamed: true }), { wallet: fakeWallet(null), card: fakeCard('broken') });
    await ready();
    await book();
    await within(sheet()).findByRole('button', { name: `Pay ${PRESET_TODAY} by card` });
    expect(within(sheet()).queryByRole('checkbox', { name: /offers and news/ })).toBeNull();
  });

  it('takes an address first, where paying still needs one', async () => {
    show(sheetView({ serviceAddress: { needed: true, postcode: null } }), { wallet: fakeWallet('apple') });
    await ready();
    await book();
    expect(footerButton()).toHaveTextContent('Save address');
    expect(within(sheet()).getByLabelText('Address line 1')).toBeInTheDocument();
    expect(within(footer()).queryByRole('button', { name: /by card/ })).toBeNull();
  });
});

describe('no press does nothing', () => {
  it('moves to the card fields and says so, each time, while the card is unfinished', async () => {
    const card = fakeCard();
    card.unfinished = 'Your card number is incomplete.';
    const { user, api } = await onCardFields(card);
    await user.click(footerButton()!);
    const first = await within(sheet()).findByText('Enter your card details to pay.');
    expect(first).toHaveAttribute('role', 'alert');
    await waitFor(() => expect(card.focused).toBe(1));
    await user.click(footerButton()!);
    await waitFor(() => expect(card.focused).toBe(2));
    // Said anew, so that a screen reader reads it again.
    expect(within(sheet()).getByText('Enter your card details to pay.')).not.toBe(first);
    expect(api.walletCheckouts).toEqual([]);
    // The page reports each kind once for a version.
    expect(reported(api, 'book_blocked')).toEqual([expect.objectContaining({ reason: 'card' })]);
  });

  // Intent: HAO-1285, the pay sheet asks no early-start tick; Priority is chosen as it is, then paid.
  it('books Priority with no tick, by card', async () => {
    const { user, api } = await onWallet();
    await user.click(priority());
    await waitFor(() => expect(footerSum()).toContain('£71'));
    expect(within(sheet()).queryByRole('checkbox', { name: /^(?!.*offers and news)/ })).toBeNull();
    expect(within(sheet()).queryByText(/Tick the box/)).toBeNull();
    await user.click(within(footer()).getByRole('button', { name: 'Pay by card instead' }));
    await waitFor(() => expect(within(sheet()).queryByText('Loading the card fields…')).toBeNull());
    await user.click(footerButton()!);
    await paidScreen();
    expect(api.walletCheckouts).toEqual([
      expect.objectContaining({ tier: 'priority', day: '2026-10-07', slot: 'am' }),
    ]);
    expect(api.walletCheckouts[0]).not.toHaveProperty('startWithinCancellationPeriod');
    expect(reported(api, 'book_blocked')).toEqual([]);
  });

  // Intent: HAO-1285, a wallet payment for Priority is sent with no early-start flag.
  it('books Priority by wallet with no tick and no early-start flag', async () => {
    const { user, api, wallet } = await onWallet();
    await user.click(priority());
    await waitFor(() => expect(footerSum()).toContain('£71'));
    act(() => {
      wallet.handlers!.onClick('apple');
    });
    let approval: unknown;
    await act(async () => {
      approval = await wallet.handlers!.onApprove(undefined);
    });
    expect(approval).toMatchObject({ kind: 'started' });
    act(() => wallet.handlers!.onPaid(null));
    await paidScreen();
    expect(api.cancels).toBe(0);
    expect(api.walletCheckouts).toEqual([
      expect.objectContaining({ tier: 'priority', day: '2026-10-07', slot: 'am' }),
    ]);
    expect(api.walletCheckouts[0]).not.toHaveProperty('startWithinCancellationPeriod');
    expect(reported(api, 'book_blocked')).toEqual([]);
  });

  // Intent: HAO-1285, Book takes Priority where it is the only visit free: no second tap to choose it.
  it('where only Priority is free, Book chooses it at its price and paying needs no other tap', async () => {
    const only = sheetView({
      dates: [],
      quote: {
        ...EXPRESS_VIEW.quote!,
        dateTiers: EXPRESS_VIEW.quote!.dateTiers.filter((t) => t.tier === 'priority'),
      },
    });
    const card = fakeCard();
    const { user, api } = show(only, { wallet: fakeWallet(null), card });
    await screen.findByRole('heading', { name: 'Hi Priya,' });
    await waitFor(() => expect(within(bar()).getByRole('button', { name: /^Book/ })).toBeEnabled());
    await book();
    expect(priority()).toHaveAttribute('aria-pressed', 'true');
    expect(within(sheet()).queryByRole('checkbox', { name: /^(?!.*offers and news)/ })).toBeNull();
    await waitFor(() => expect(footerSum()).toContain('£71'));
    await waitFor(() => expect(within(sheet()).queryByText('Loading the card fields…')).toBeNull());
    await user.click(footerButton()!);
    await paidScreen();
    expect(api.walletCheckouts).toEqual([expect.objectContaining({ tier: 'priority' })]);
    expect(reported(api, 'book_blocked')).toEqual([]);
  });

  // Intent: HAO-1285, the wallet pays the priced sole Priority visit straight from Book, with no row tap.
  it('pays a sole Priority visit by wallet straight from Book, named and priced on the bar', async () => {
    const only = sheetView({
      dates: [],
      quote: {
        ...EXPRESS_VIEW.quote!,
        dateTiers: EXPRESS_VIEW.quote!.dateTiers.filter((t) => t.tier === 'priority'),
      },
    });
    const wallet = fakeWallet('apple');
    const { api } = show(only, { wallet, card: fakeCard() });
    await screen.findByRole('heading', { name: 'Hi Priya,' });
    const book = await within(bar()).findByRole('button', { name: 'Book Priority' });
    expect(bar().querySelector('.ex-bar-now')!.textContent).toContain('£71');
    fireEvent.click(book);
    await screen.findByRole('dialog', { name: 'Book your visit' });
    await waitFor(() => expect(footerSum()).toContain('£71'));
    // The wallet is the footer's own button, not parked offscreen, before its handlers are used.
    await waitFor(() =>
      expect(within(footer()).getByRole('button', { name: 'Pay by card instead' })).toBeVisible(),
    );
    expect(footerButton()).toBeNull();
    act(() => {
      wallet.handlers!.onClick('apple');
    });
    let approval: unknown;
    await act(async () => {
      approval = await wallet.handlers!.onApprove(undefined);
    });
    expect(approval).toMatchObject({ kind: 'started' });
    act(() => wallet.handlers!.onPaid(null));
    await paidScreen();
    expect(api.walletCheckouts).toEqual([expect.objectContaining({ tier: 'priority' })]);
    expect(api.walletCheckouts[0]).not.toHaveProperty('startWithinCancellationPeriod');
  });

  // Plan (HAO-454): with Priority on evenings alone, the sheet asks for an evening before the tick it cannot yet show.
  it('where only Priority is free and only in the evening, asks for an evening before the tick, then books it', async () => {
    const only = sheetView({
      dates: [],
      quote: {
        ...EXPRESS_VIEW.quote!,
        eveningFeePence: 2000,
        dateTiers: EXPRESS_VIEW.quote!.dateTiers.filter((t) => t.tier === 'priority').map((t) => ({
          ...t,
          days: [{ day: '2026-10-07', slots: ['evening' as const], reason: null }],
        })),
      },
    });
    const card = fakeCard();
    const { user, api } = show(only, { wallet: fakeWallet(null), card });
    await screen.findByRole('heading', { name: 'Hi Priya,' });
    await waitFor(() => expect(within(bar()).getByRole('button', { name: 'Book' })).toBeEnabled());
    await book();
    expect(priority()).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(within(sheet()).queryByText('Loading the card fields…')).toBeNull());
    await user.click(footerButton()!);
    expect(await within(sheet()).findByText('Choose an evening to book Priority.')).toBeVisible();
    expect(api.walletCheckouts).toEqual([]);
    await user.click(within(sheet()).getByRole('radio', { name: 'Wed 7 Oct · Evening · 6pm to 9pm · +£20' }));
    await user.click(tick());
    await user.click(footerButton()!);
    await paidScreen();
    expect(api.walletCheckouts).toEqual([
      expect.objectContaining({ tier: 'priority', day: '2026-10-07', slot: 'evening' }),
    ]);
  });

  it('opens the days and moves to them where no day is chosen yet', async () => {
    const card = fakeCard();
    const { user, api } = show(sheetView({}, {}, { variation: { defaultDay: 'required' } }), {
      wallet: fakeWallet(null),
      card,
    });
    await screen.findByRole('heading', { name: 'Hi Priya,' });
    await waitFor(() => expect(within(bar()).getByRole('button', { name: /^Book/ })).toBeEnabled());
    await book();
    expect(visit()).toHaveTextContent('Pick a day');
    await waitFor(() => expect(within(sheet()).queryByText('Loading the card fields…')).toBeNull());
    await user.click(footerButton()!);
    expect(await within(sheet()).findByText('Pick a day to book.')).toBeVisible();
    const days = within(sheet()).getByRole('list', { name: 'Dates and prices' });
    await waitFor(() => expect(days.contains(document.activeElement)).toBe(true));
    expect(api.walletCheckouts).toEqual([]);
  });
});

// The ruling that Pick a day is never dead, held for the sheet: later dates are in plain sight.
describe('a window with no day on the calendar and later dates free', () => {
  const window = {
    urgency: 'urgent' as const,
    through: '2026-10-08',
    byDate: null,
    wider: 'next_two_weeks' as const,
    laterDates: true,
  };
  /** Nothing in the window but the tiers named, and a client that widens to the whole quote. */
  async function narrow(keeping: readonly string[], options: { wallet?: FakeWallet; card?: FakeCard } = {}) {
    const welcomeGift = undefined;
    const page = sheetView({
      welcomeGift,
      dates: [],
      window,
      quote: {
        ...EXPRESS_VIEW.quote!,
        dateTiers: EXPRESS_VIEW.quote!.dateTiers.filter((t) => t.tier !== 'relax').map((t) =>
          keeping.includes(t.tier) ? t : { ...t, days: [] },
        ),
      },
    });
    const shown = show(page, options);
    shown.api.client.widenWindow = async () => {
      shown.api.page = sheetView({
        welcomeGift,
        window: { ...window, urgency: 'next_two_weeks', laterDates: false },
      });
      return shown.api.page;
    };
    await screen.findByRole('heading', { name: 'Hi Priya,' });
    await waitFor(() => expect(within(bar()).getByRole('button', { name: /^Book/ })).toBeEnabled());
    await book();
    return shown;
  }

  it('offers them under the visit where only Priority is free', async () => {
    const { user } = await narrow(['priority']);
    // Book took Priority; the later dates are still one press away, beside it.
    expect(visit()).toHaveTextContent('Priority');
    await user.click(within(visit()).getByRole('button', { name: 'Later dates are free. Show them' }));
    // One press shows the widened dates, with no second tap on Change.
    await waitFor(() => expect(sheet()).toHaveTextContent('14£180Nearby'));
  });

  it('makes the footer the way to them where no visit is free at all', async () => {
    const { user } = await narrow([], { card: fakeCard() });
    expect(within(sheet()).queryByRole('heading', { name: 'Card details' })).toBeNull();
    await user.click(within(footer()).getByRole('button', { name: 'Later dates' }));
    await waitFor(() => expect(visit()).toHaveTextContent('Wed 14 Oct'));
  });

  // The kept measurements: a wallet counts as shown only when its button is the footer's.
  it('counts the wallet as shown only once its button takes the footer from the later dates', async () => {
    const { user, api } = await narrow([], { wallet: fakeWallet('apple') });
    const later = within(footer()).getByRole('button', { name: 'Later dates' });
    await act(async () => {});
    expect(reported(api, 'wallet_shown')).toEqual([]);
    await user.click(later);
    await waitFor(() => expect(reported(api, 'wallet_shown')).toHaveLength(1));
  });
});

describe('what the server refuses, and a card that is declined', () => {
  /** What the page reads once the last day has gone, with none past the window either. */
  const noDayLeft = () =>
    sheetView({
      dates: [],
      quote: {
        ...EXPRESS_VIEW.quote!,
        dateTiers: EXPRESS_VIEW.quote!.dateTiers.map((t) => ({ ...t, days: [] })),
      },
    });

  it('puts the card fields away when the refusal leaves no day to book at all', async () => {
    const { user, api } = await onCardFields(fakeCard());
    api.refuse = 'slot_unavailable';
    api.page = noDayLeft();
    await user.click(footerButton()!);
    await waitFor(() => expect(footerButton()).toHaveTextContent(/Message us|No dates online/));
    expect(within(sheet()).queryByRole('heading', { name: 'Card details' })).toBeNull();
    expect(sheet().querySelector('.ex-note')).not.toHaveTextContent('card');
  });

  it('puts the wallet away when the refusal leaves no day to book at all', async () => {
    const { api, wallet } = await onWallet();
    const walletPlace = () => footer().querySelector('.ex-foot-pay > div')!;
    expect(walletPlace()).not.toHaveAttribute('inert');
    api.refuse = 'slot_unavailable';
    api.page = noDayLeft();
    act(() => void wallet.handlers!.onClick('apple'));
    await act(async () => void (await wallet.handlers!.onApprove(undefined)));
    await waitFor(() => expect(footerButton()).toHaveTextContent(/Message us|No dates online/));
    expect(walletPlace()).toHaveAttribute('inert');
  });

  /** The words of each alert the sheet scrolled into view: jsdom lays nothing out to look at. */
  function broughtIntoView(): string[] {
    const seen: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      if (this.getAttribute('role') === 'alert') seen.push(this.textContent!);
    };
    return seen;
  }
  afterEach(() => void Reflect.deleteProperty(Element.prototype, 'scrollIntoView'));

  it('shows a day just taken in the sheet, in the page’s words', async () => {
    const seen = broughtIntoView();
    const card = fakeCard();
    const { user, api } = await onCardFields(card);
    api.refuse = 'slot_unavailable';
    await user.click(footerButton()!);
    expect(
      await within(sheet()).findByText('That time was just taken. Please pick another date or time.'),
    ).toBeVisible();
    expect(seen.at(-1)).toContain('That time was just taken.');
    expect(card.confirmed).toEqual([]);
    await waitFor(() => expect(footerButton()).toBeEnabled());
  });

  // A quote open in two windows is paid once: this window presses Pay while the other's payment
  // waits on the bank, and is told so rather than left with a press that did nothing.
  it('says a payment is already under way, withdraws nothing, leads to its status, and drops the reason once it is cancelled', async () => {
    const seen = broughtIntoView();
    const card = fakeCard();
    const { user, api } = await onCardFields(card);
    api.refuse = 'payment_in_progress';
    api.page = sheetView({
      checkout: {
        day: '2026-10-14',
        slot: 'am',
        paymentOption: 'deposit_then_balance',
        amountPence: PRESET.deposit.duePence,
        payUrl: PAY_URL,
        holdExpiresAt: '2026-10-06T10:31:00.000Z',
        wallet: true,
      },
    });
    await user.click(footerButton()!);
    expect(
      await within(sheet()).findByText(
        'A payment for this quote is already under way, perhaps in another window or tab, so we have not started another. Finish it there, or see its status to cancel it and choose again.',
      ),
    ).toBeVisible();
    expect(seen.at(-1)).toContain('already under way');
    expect(card.confirmed).toEqual([]);
    expect(api.cancels).toBe(0);
    await waitFor(() => expect(footerButton()).toHaveTextContent('See payment status'));
    await user.click(footerButton()!);
    const payment = await screen.findByRole('region', { name: 'Your payment' });
    // Cancelling withdraws that payment, so the page answers without it and the reason goes too.
    api.page = sheetView();
    await user.click(within(payment).getByRole('button', { name: 'Cancel this payment and choose again' }));
    await waitFor(() => expect(api.cancels).toBe(1));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Your payment' })).toBeNull());
    expect(within(bar()).getByRole('button', { name: 'Book' })).toBeVisible();
    expect(screen.queryAllByText(/already under way/)).toEqual([]);
  });

  it('keeps the sheet and says why when the card is declined, and lets the held date go', async () => {
    const seen = broughtIntoView();
    const card = fakeCard();
    card.result = { paid: false, message: 'Your card was declined.' };
    const { user, api } = await onCardFields(card);
    await user.click(footerButton()!);
    expect(await within(sheet()).findByText('Your card was declined.')).toBeVisible();
    await waitFor(() => expect(api.cancels).toBe(1));
    expect(
      await within(sheet()).findByText('Nothing was taken. You can book again, or pay by card.'),
    ).toBeVisible();
    // Both lines are in what was last brought into view.
    await waitFor(() => expect(seen.at(-1)).toContain('Nothing was taken.'));
    expect(seen.at(-1)).toContain('Your card was declined.');
    expect(screen.queryByRole('dialog', { name: PAID })).toBeNull();
    expect(reported(api, 'page_error')).toEqual([
      expect.objectContaining({ at: 'checkout', reason: 'card_failed' }),
    ]);
  });
});

describe('the day choices open in place', () => {
  it('picks a standard day and its half, closes back to the visit, and offers the cheaper day', async () => {
    const { user, api } = show();
    await ready();
    await book();
    expect(within(sheet()).queryByRole('list', { name: 'Dates and prices' })).toBeNull();
    await user.click(within(sheet()).getByRole('button', { name: 'Change the day' }));
    const days = within(visit()).getByRole('list', { name: 'Dates and prices' });
    expect(within(days).getByRole('button', { name: /Wed 14 Oct, Alex is nearby/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(visit()).getByRole('button', { name: /Let us pick/ })).toBeInTheDocument();
    await user.click(within(days).getByRole('button', { name: /Mon 12 Oct/ }));
    await user.click(within(visit()).getByRole('radio', { name: /Afternoon/ }));
    expect(within(sheet()).queryByRole('list', { name: 'Dates and prices' })).toBeNull();
    expect(within(sheet()).getByRole('button', { name: 'Change the day' })).toHaveFocus();
    expect(visit()).toHaveTextContent('Mon 12 Oct · afternoon');
    const less = pounds(19_900 - 18_000);
    await user.click(within(visit()).getByRole('button', { name: `Wed 14 Oct is ${less} less` }));
    expect(visit()).toHaveTextContent('Wed 14 Oct');
    expect(reported(api, 'panel_opened')).toHaveLength(1);
  });
});

describe('the quote page settings', () => {
  it('presets the soonest standard day where the setting says so', async () => {
    const standard = priceOf(EXPRESS_VIEW, { tier: 'pick_a_day', declined: [], gift: GIFT_BATH });
    show(sheetView({}, { dayPreset: 'soonest_standard' }));
    await ready(pounds(standard.deposit.duePence));
    await book();
    expect(visit()).toHaveTextContent('Mon 12 Oct · morning');
  });

  it('offers every extra, or none before paying, as set, none of them ticked', async () => {
    show(sheetView({}, { extrasOffered: 'all_before' }));
    await ready();
    await book();
    const adds = within(sheet()).getAllByRole('button', { name: /^(Add|Remove) / });
    expect(adds).toHaveLength(2);
    for (const add of adds) expect(add).toHaveAttribute('aria-pressed', 'false');
    cleanup();
    show(sheetView({}, { extrasOffered: 'after_only' }));
    await ready();
    await book();
    expect(within(sheet()).queryByRole('button', { name: /^Add / })).toBeNull();
  });

  it('keeps Priority inside the day choices where it has no row of its own', async () => {
    const { user } = show(sheetView({}, { priorityRow: false }));
    await ready();
    await book();
    expect(within(sheet()).queryByRole('button', { name: /^Priority/ })).toBeNull();
    await user.click(within(sheet()).getByRole('button', { name: 'Change the day' }));
    expect(within(visit()).getByRole('button', { name: /^Priority/ })).toBeInTheDocument();
  });
});

describe('by keyboard and screen reader', () => {
  it('takes the focus, keeps the page behind out of reach, and gives the focus back on Escape', async () => {
    const { user, api } = show();
    await ready();
    const opener = within(bar()).getByRole('button', { name: 'Book' });
    await user.click(opener);
    expect(sheet()).toHaveFocus();
    expect(sheet()).toHaveAttribute('aria-modal', 'true');
    expect(document.querySelector('.ex-page')).toHaveAttribute('inert');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Book your visit' })).toBeNull());
    expect(within(bar()).getByRole('button', { name: 'Book' })).toHaveFocus();
    expect(document.querySelector('.ex-page')).not.toHaveAttribute('inert');
    expect(reported(api, 'book_tapped')).toHaveLength(1);
    expect(reported(api, 'review_shown')).toHaveLength(1);
    expect(reported(api, 'review_left')).toEqual([expect.objectContaining({ via: 'close' })]);
  });

  it('reports the wallet shown when its button is the footer’s', async () => {
    const { api } = await onWallet();
    await waitFor(() => expect(reported(api, 'wallet_shown')).toHaveLength(1));
  });
});
