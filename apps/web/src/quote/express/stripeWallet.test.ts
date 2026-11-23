// @vitest-environment jsdom
/**
 * The wallet through Stripe's Express Checkout Element, with Stripe's script replaced by a stand-in:
 * what the page asks Stripe for, and what it does at each moment of the sheet. No network, no key.
 *
 * What is held here: cards only (Apple Pay and Google Pay), no pay-later method, the payment
 * confirmed only with a secret the API gave for this approval, and never confirmed at all when the
 * page could not start it.
 */
import '@testing-library/jest-dom/vitest';
import '../../test/dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClockProvider } from '../../lib/clock';
import { expressView, fakeApi } from './fixtures';
import { QuoteFailure } from '../api';
import { QuoteRouter } from './QuoteRouter';
import type { WalletHandlers, WalletStart } from './wallet';

type Listener = (event: Record<string, unknown>) => unknown;

const stripe = {
  elementsOptions: null as Record<string, unknown> | null,
  createOptions: null as Record<string, unknown> | null,
  listeners: new Map<string, Listener>(),
  updates: [] as Record<string, unknown>[],
  mounted: null as unknown,
  destroyed: 0,
  card: {
    options: null as Record<string, unknown> | null,
    listeners: new Map<string, Listener>(),
    mounted: null as unknown,
    destroyed: 0,
  },
  submit: vi.fn(async () => ({}) as { error?: { message?: string } }),
  confirmPayment: vi.fn(
    async (_options: Record<string, unknown>) => ({}) as { error?: { message?: string } },
  ),
  loaded: true,
};

vi.mock('@stripe/stripe-js', () => ({
  loadStripe: async () =>
    stripe.loaded
      ? {
          elements: (options: Record<string, unknown>) => {
            stripe.elementsOptions = options;
            return {
              create: (type: string, options: Record<string, unknown>) => {
                // The card fields are their own element, beside the wallet's.
                if (type === 'payment') {
                  stripe.card.options = options;
                  return {
                    on: (name: string, listener: Listener) => stripe.card.listeners.set(name, listener),
                    mount: (node: unknown) => {
                      stripe.card.mounted = node;
                    },
                    destroy: () => {
                      stripe.card.destroyed += 1;
                    },
                  };
                }
                stripe.createOptions = options;
                return {
                  on: (name: string, listener: Listener) => stripe.listeners.set(name, listener),
                  mount: (node: unknown) => {
                    stripe.mounted = node;
                  },
                  destroy: () => {
                    stripe.destroyed += 1;
                  },
                };
              },
              update: (change: Record<string, unknown>) => stripe.updates.push(change),
              submit: stripe.submit,
            };
          },
          confirmPayment: stripe.confirmPayment,
        }
      : null,
}));

const START: WalletStart = {
  publishableKey: 'pk_test_invented',
  amountPence: 6_000,
  visitDays: false,
  theme: 'dark',
};
const SHEET = { lineItems: [{ name: '3 jobs, standard price', amount: 6_000 }] };

type Mocked = { [K in keyof WalletHandlers]: WalletHandlers[K] & ReturnType<typeof vi.fn> };

function handlers(over: Partial<WalletHandlers> = {}): Mocked {
  return {
    onReady: vi.fn(),
    onClick: vi.fn(() => SHEET),
    onVisitDayChange: vi.fn(() => ({
      amountPence: 5_700,
      lineItems: [{ name: 'Let us pick', amount: 5_700 }],
    })),
    onCancel: vi.fn(),
    onApprove: vi.fn(async () => ({
      kind: 'started',
      clientSecret: 'pi_invented_secret',
      returnUrl: 'https://quote.example.invalid/?paid=1',
    })),
    onPaid: vi.fn(),
    onFailed: vi.fn(),
    ...over,
  } as never;
}

async function mounted(start = START, given = handlers()) {
  const { loadStripeWallet } = await import('./stripeWallet');
  const session = (await loadStripeWallet(start))!;
  const node = document.createElement('div');
  session.mount(node, given);
  const fire = (name: string, event: Record<string, unknown> = {}) => stripe.listeners.get(name)!(event);
  return { session, node, given, fire };
}

afterEach(() => cleanup());

beforeEach(() => {
  stripe.elementsOptions = null;
  stripe.createOptions = null;
  stripe.listeners.clear();
  stripe.updates = [];
  stripe.mounted = null;
  stripe.destroyed = 0;
  stripe.card.options = null;
  stripe.card.listeners.clear();
  stripe.card.mounted = null;
  stripe.card.destroyed = 0;
  stripe.loaded = true;
  stripe.submit.mockReset().mockResolvedValue({});
  stripe.confirmPayment.mockReset().mockResolvedValue({});
});

describe('what the page asks Stripe for', () => {
  it('is a card payment in pounds for the amount due today, with no intent made yet', async () => {
    await mounted();
    expect(stripe.elementsOptions).toMatchObject({
      mode: 'payment',
      amount: 6_000,
      currency: 'gbp',
      allowedPaymentMethodTypes: ['card'],
    });
  });

  it('is one Book button for Apple Pay or Google Pay, and no other way to pay', async () => {
    const { node } = await mounted();
    expect(stripe.createOptions).toMatchObject({
      buttonType: { applePay: 'book', googlePay: 'book' },
      buttonTheme: { applePay: 'white', googlePay: 'white' },
      buttonHeight: 52,
      layout: { maxColumns: 1, maxRows: 1, overflow: 'never' },
      paymentMethods: {
        applePay: 'auto',
        googlePay: 'auto',
        link: 'never',
        paypal: 'never',
        amazonPay: 'never',
        klarna: 'never',
      },
    });
    expect(stripe.mounted).toBe(node);
    await mounted({ ...START, theme: 'light' });
    expect(stripe.createOptions).toMatchObject({ buttonTheme: { applePay: 'black', googlePay: 'black' } });
  });

  it('asks the wallet for no address unless the visit day is offered in the sheet', async () => {
    await mounted();
    expect(stripe.createOptions).not.toHaveProperty('shippingAddressRequired');
    await mounted({ ...START, visitDays: true });
    expect(stripe.createOptions).toMatchObject({
      shippingAddressRequired: true,
      allowedShippingCountries: ['GB'],
    });
  });

  it('answers null when the script cannot be loaded', async () => {
    stripe.loaded = false;
    const { loadStripeWallet } = await import('./stripeWallet');
    expect(await loadStripeWallet(START)).toBeNull();
  });
});

describe('the card typed into Stripe’s own fields', () => {
  const started = {
    kind: 'started',
    clientSecret: 'pi_invented_secret_invented',
    returnUrl: 'https://quote.example.invalid/q?paid=1',
  } as const;
  async function card() {
    const { loadStripeWallet } = await import('./stripeWallet');
    const session = (await loadStripeWallet(START))!;
    const node = document.createElement('div');
    const handlers = { onReady: vi.fn(), onChange: vi.fn() };
    session.mountCard(node, handlers);
    return { session, node, handlers };
  }

  it('draws card fields only, beneath the wallet: no wallet, Link or terms inside them', async () => {
    const { node, handlers } = await card();
    expect(stripe.card.mounted).toBe(node);
    expect(stripe.card.options).toEqual({
      layout: 'tabs',
      wallets: { applePay: 'never', googlePay: 'never', link: 'never' },
      terms: { card: 'never' },
    });
    stripe.card.listeners.get('ready')!({});
    stripe.card.listeners.get('change')!({ complete: true });
    expect(handlers.onReady).toHaveBeenCalledOnce();
    expect(handlers.onChange).toHaveBeenCalledWith(true);
  });

  it('checks the card before anything is held, then confirms with the secret the API gave', async () => {
    const { session } = await card();
    const begin = vi.fn(async () => started);
    stripe.confirmPayment.mockResolvedValueOnce({ paymentIntent: { status: 'succeeded' } } as never);
    expect(await session.payByCard(begin)).toEqual({ kind: 'paid' });
    expect(stripe.submit).toHaveBeenCalledBefore(begin);
    expect(stripe.confirmPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        clientSecret: started.clientSecret,
        confirmParams: { return_url: started.returnUrl },
        // The bank's check (3-D Secure) is shown over the page; she leaves it only if her bank insists.
        redirect: 'if_required',
      }),
    );
  });

  it('starts nothing when the card is not complete', async () => {
    const { session } = await card();
    stripe.submit.mockResolvedValueOnce({ error: { message: 'Your card number is incomplete.' } });
    const begin = vi.fn(async () => started);
    expect(await session.payByCard(begin)).toEqual({
      kind: 'incomplete',
      message: 'Your card number is incomplete.',
    });
    expect(begin).not.toHaveBeenCalled();
    expect(stripe.confirmPayment).not.toHaveBeenCalled();
  });

  it('tells a decline, a failed bank check and a payment still processing apart', async () => {
    const { session } = await card();
    stripe.confirmPayment.mockResolvedValueOnce({
      error: { type: 'card_error', message: 'Your card was declined.' },
    } as never);
    expect(await session.payByCard(async () => started)).toEqual({
      kind: 'declined',
      message: 'Your card was declined.',
    });
    // Back from the bank's check without paying: the payment waits for another try.
    stripe.confirmPayment.mockResolvedValueOnce({
      paymentIntent: { status: 'requires_payment_method' },
    } as never);
    expect(await session.payByCard(async () => started)).toEqual({ kind: 'declined', message: null });
    stripe.confirmPayment.mockResolvedValueOnce({ paymentIntent: { status: 'processing' } } as never);
    expect(await session.payByCard(async () => started)).toEqual({ kind: 'processing' });
    stripe.confirmPayment.mockResolvedValueOnce({ error: { type: 'api_connection_error' } } as never);
    expect(await session.payByCard(async () => started)).toEqual({ kind: 'unhandled' });
  });

  it('confirms nothing when the API would not start it', async () => {
    const { session } = await card();
    expect(await session.payByCard(async () => ({ kind: 'refused-and-explained' }))).toEqual({
      kind: 'refused-and-explained',
    });
    expect(stripe.confirmPayment).not.toHaveBeenCalled();
  });
});

describe('the moments of the sheet', () => {
  it('says which wallet the device has, or that it has none', async () => {
    const { given, fire } = await mounted();
    fire('ready', { availablePaymentMethods: { applePay: true } });
    fire('ready', { availablePaymentMethods: { googlePay: true } });
    fire('ready', { availablePaymentMethods: undefined });
    expect(given.onReady.mock.calls).toEqual([['apple'], ['google'], [null]]);
  });

  it('opens the sheet on the page’s rows, or keeps it shut when the page has no visit to book', async () => {
    const { fire } = await mounted();
    const resolve = vi.fn();
    const reject = vi.fn();
    fire('click', { expressPaymentType: 'apple_pay', resolve, reject });
    expect(resolve).toHaveBeenCalledWith({ lineItems: SHEET.lineItems });
    const shut = await mounted(START, handlers({ onClick: () => null }));
    shut.fire('click', { expressPaymentType: 'google_pay', resolve, reject });
    expect(reject).toHaveBeenCalledTimes(1);
    // A payment type the page does not take is never opened.
    shut.fire('click', { expressPaymentType: 'klarna', resolve, reject });
    expect(reject).toHaveBeenCalledTimes(2);
  });

  it('offers visits as delivery options with no delivery charge, only when switched on', async () => {
    const days = [{ id: 'current', displayName: 'Wed 14 Oct · £180', detail: 'Alex is nearby' }];
    const sheet = { ...SHEET, visitDays: days };
    const resolve = vi.fn();
    const off = await mounted(START, handlers({ onClick: () => sheet }));
    off.fire('click', { expressPaymentType: 'apple_pay', resolve, reject: vi.fn() });
    expect(resolve).toHaveBeenLastCalledWith({ lineItems: SHEET.lineItems });
    const on = await mounted({ ...START, visitDays: true }, handlers({ onClick: () => sheet }));
    on.fire('click', { expressPaymentType: 'apple_pay', resolve, reject: vi.fn() });
    expect(resolve).toHaveBeenLastCalledWith({
      lineItems: SHEET.lineItems,
      shippingRates: [
        { id: 'current', amount: 0, displayName: 'Wed 14 Oct · £180', deliveryEstimate: 'Alex is nearby' },
      ],
    });
  });

  it('re-prices the sheet when the visit changes: the amount and the rows are the page’s', async () => {
    const { fire, given } = await mounted({ ...START, visitDays: true });
    const resolve = vi.fn();
    fire('shippingratechange', { shippingRate: { id: 'relax' }, resolve, reject: vi.fn() });
    expect(given.onVisitDayChange).toHaveBeenCalledWith('relax');
    expect(stripe.updates).toEqual([{ amount: 5_700 }]);
    expect(resolve).toHaveBeenCalledWith({ lineItems: [{ name: 'Let us pick', amount: 5_700 }] });
    const refused = await mounted({ ...START, visitDays: true }, handlers({ onVisitDayChange: () => null }));
    const reject = vi.fn();
    refused.fire('shippingratechange', { shippingRate: { id: 'gone' }, resolve: vi.fn(), reject });
    expect(reject).toHaveBeenCalled();
  });

  it('never reads the address the wallet gives', async () => {
    const { fire } = await mounted({ ...START, visitDays: true });
    const resolve = vi.fn();
    fire('shippingaddresschange', {
      name: 'Someone',
      address: { postal_code: 'ZZ1' },
      resolve,
      reject: vi.fn(),
    });
    expect(resolve).toHaveBeenCalledWith();
  });

  it('puts the amount back when the sheet is closed, and when the page’s amount moves', async () => {
    const { fire, session, given } = await mounted();
    session.setAmount(7_100);
    fire('cancel');
    expect(stripe.updates).toEqual([{ amount: 7_100 }, { amount: 7_100 }]);
    expect(given.onCancel).toHaveBeenCalled();
  });

  it('confirms the payment with the secret the API gave for this approval', async () => {
    const { fire, given } = await mounted();
    const paymentFailed = vi.fn();
    await fire('confirm', { paymentFailed, shippingRate: { id: 'relax' } });
    expect(given.onApprove).toHaveBeenCalledWith('relax');
    expect(stripe.confirmPayment).toHaveBeenCalledTimes(1);
    expect(stripe.confirmPayment.mock.calls[0]![0]).toMatchObject({
      clientSecret: 'pi_invented_secret',
      confirmParams: { return_url: 'https://quote.example.invalid/?paid=1' },
      redirect: 'if_required',
    });
    expect(given.onPaid).toHaveBeenCalledTimes(1);
    expect(paymentFailed).not.toHaveBeenCalled();
  });

  it('only notifies the wallet when the page has handled the approval refusal', async () => {
    const { fire, given } = await mounted(
      START,
      handlers({ onApprove: async () => ({ kind: 'refused-and-explained' }) }),
    );
    const paymentFailed = vi.fn();
    await fire('confirm', { paymentFailed });
    expect(paymentFailed).toHaveBeenCalledExactlyOnceWith({ reason: 'fail' });
    expect(given.onFailed).not.toHaveBeenCalled();
    expect(stripe.confirmPayment).not.toHaveBeenCalled();
    expect(given.onPaid).not.toHaveBeenCalled();
  });

  it('never starts a payment the wallet did not submit', async () => {
    stripe.submit.mockResolvedValue({ error: { message: 'Card not supported.' } });
    const { fire, given } = await mounted();
    const paymentFailed = vi.fn();
    await fire('confirm', { paymentFailed });
    expect(given.onApprove).not.toHaveBeenCalled();
    expect(stripe.confirmPayment).not.toHaveBeenCalled();
    expect(paymentFailed).toHaveBeenCalledExactlyOnceWith({ reason: 'fail' });
    expect(given.onFailed).toHaveBeenCalledExactlyOnceWith('Card not supported.', false);
    expect(given.onPaid).not.toHaveBeenCalled();
  });

  it('tells the page when Stripe could not take the payment, and whether the card was declined', async () => {
    stripe.confirmPayment.mockResolvedValue({ error: { message: 'Your card was declined.' } });
    const { fire, given } = await mounted();
    const paymentFailed = vi.fn();
    await fire('confirm', { paymentFailed });
    expect(paymentFailed).not.toHaveBeenCalled();
    expect(given.onFailed).toHaveBeenCalledExactlyOnceWith('Your card was declined.', false);
    expect(given.onPaid).not.toHaveBeenCalled();
    given.onFailed.mockClear();
    stripe.confirmPayment.mockResolvedValue({
      error: { type: 'card_error', message: 'Your card was declined.' },
    } as never);
    await fire('confirm', { paymentFailed });
    expect(given.onFailed).toHaveBeenCalledExactlyOnceWith('Your card was declined.', true);
  });

  it.each(['submit', 'approval', 'confirmation'] as const)(
    'catches a rejected %s and reports failure once',
    async (stage) => {
      const given = handlers();
      const error = new Error(`${stage} unavailable`);
      if (stage === 'submit') stripe.submit.mockRejectedValueOnce(error);
      if (stage === 'approval') given.onApprove.mockRejectedValueOnce(error);
      if (stage === 'confirmation') stripe.confirmPayment.mockRejectedValueOnce(error);
      const { fire } = await mounted(START, given);
      const paymentFailed = vi.fn();
      await expect(fire('confirm', { paymentFailed })).resolves.toBeUndefined();
      expect(paymentFailed).toHaveBeenCalledExactlyOnceWith({ reason: 'fail' });
      expect(given.onFailed).toHaveBeenCalledExactlyOnceWith(error.message, false);
      expect(given.onPaid).not.toHaveBeenCalled();
      expect(stripe.confirmPayment).toHaveBeenCalledTimes(stage === 'confirmation' ? 1 : 0);
      expect(given.onApprove).toHaveBeenCalledTimes(stage === 'submit' ? 0 : 1);
    },
  );

  it('takes its button away when the page leaves', async () => {
    const { session } = await mounted();
    session.destroy();
    session.destroy();
    expect(stripe.destroyed).toBe(1);
  });
});

/** Book on the bar opens Review and pay, where the wallet's button is. */
async function bookOnSheet() {
  const book = await screen.findByRole('button', { name: /^Book/ });
  await waitFor(() => expect(book).toBeEnabled());
  await waitFor(() => expect(document.querySelector('.ex-bar-now')?.textContent).toMatch(/£\d/));
  fireEvent.click(book);
  await screen.findByRole('dialog', { name: 'Review and pay' });
}

describe('approval failures through the quote page and Stripe adapter', () => {
  it.each(['accepted', 'checkout', 'open'] as const)(
    'reconciles a lost confirmation response with server outcome %s',
    async (outcome) => {
      const { loadStripeWallet } = await import('./stripeWallet');
      const original = expressView({ welcomeGift: undefined });
      const api = fakeApi(original);
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      let cancels = 0;
      api.client.cancel = async () => {
        cancels += 1;
        await pending;
        if (outcome === 'checkout') throw new Error('Cancellation unavailable');
        return api.page;
      };
      const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        createElement(
          QueryClientProvider,
          { client: queries },
          createElement(
            ClockProvider,
            { value: () => new Date('2026-10-06T10:00:00Z') },
            createElement(QuoteRouter, {
              client: api.client,
              returnedFromPaying: false,
              firstVisit: false,
              onSeen: vi.fn(),
              storedGift: null,
              onGiftChange: vi.fn(),
              loadWallet: loadStripeWallet,
              live: { intro: false, gift: null },
            }),
          ),
        ),
      );
      await bookOnSheet();
      await waitFor(() => expect(stripe.listeners.has('confirm')).toBe(true));
      await act(async () => {
        stripe.listeners.get('ready')!({ availablePaymentMethods: { applePay: true } });
      });
      stripe.confirmPayment.mockRejectedValueOnce(new Error('Connection lost'));
      await act(async () => {
        stripe.listeners.get('click')!({
          expressPaymentType: 'apple_pay',
          resolve: vi.fn(),
          reject: vi.fn(),
        });
      });
      const paymentFailed = vi.fn();
      await act(async () => {
        await stripe.listeners.get('confirm')!({ paymentFailed });
      });
      expect(screen.getByRole('alert')).toHaveTextContent(
        'We could not confirm your payment. We are checking its status.',
      );
      expect(screen.getByRole('alert')).not.toHaveTextContent(/Nothing was taken|did not go through/);
      expect(cancels).toBe(1);
      api.page =
        outcome === 'accepted'
          ? expressView({
              ...original,
              state: 'accepted',
              booking: {
                days: ['2026-10-14'],
                slot: 'am',
                paidPence: 5400,
                balancePence: 12600,
                invoiceUrl: null,
              },
            })
          : outcome === 'checkout'
            ? expressView({
                ...original,
                checkout: {
                  day: '2026-10-14',
                  slot: 'am',
                  paymentOption: 'deposit_then_balance',
                  amountPence: 5400,
                  holdExpiresAt: '2026-10-06T10:15:00Z',
                },
              })
            : original;
      const viewsBefore = api.views;
      await act(async () => {
        release();
        await pending;
      });
      await waitFor(() => expect(api.views).toBeGreaterThan(viewsBefore));
      if (outcome === 'accepted') {
        expect(await screen.findByRole('dialog', { name: 'You’re booked, Priya' })).toHaveTextContent(
          'Paid £54 deposit',
        );
        expect(screen.queryByRole('alert')).toBeNull();
      } else {
        expect(await screen.findByRole('alert')).toHaveTextContent(
          outcome === 'checkout'
            ? 'Your payment is still in progress'
            : 'Nothing was taken. You can book again',
        );
        if (outcome === 'checkout')
          expect(screen.getByRole('alert')).not.toHaveTextContent('Nothing was taken');
      }
      expect(cancels).toBe(1);
      expect(paymentFailed).toHaveBeenCalledExactlyOnceWith({ reason: 'fail' });
    },
  );

  it.each(['slot', 'amount', 'unreachable', 'unexpected', 'thrown', 'decline'] as const)(
    'preserves the %s explanation and cleans up once',
    async (failure) => {
      const { loadStripeWallet } = await import('./stripeWallet');
      const api = fakeApi(expressView({ welcomeGift: undefined }));
      const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        createElement(
          QueryClientProvider,
          { client: queries },
          createElement(
            ClockProvider,
            { value: () => new Date('2026-10-06T10:00:00Z') },
            createElement(QuoteRouter, {
              client: api.client,
              returnedFromPaying: false,
              firstVisit: false,
              onSeen: vi.fn(),
              storedGift: null,
              onGiftChange: vi.fn(),
              loadWallet: loadStripeWallet,
              live: { intro: false, gift: null },
            }),
          ),
        ),
      );
      await bookOnSheet();
      await waitFor(() => expect(stripe.listeners.has('confirm')).toBe(true));
      await act(async () => {
        stripe.listeners.get('ready')!({ availablePaymentMethods: { applePay: true } });
      });
      if (failure === 'slot') api.refuse = 'slot_unavailable';
      if (failure === 'amount') api.walletAmount = 5500;
      if (['unreachable', 'unexpected', 'thrown'].includes(failure)) {
        api.client.checkout = async () => {
          if (failure === 'thrown') throw new Error('Unknown checkout outcome');
          throw new QuoteFailure(0, failure);
        };
      }
      const viewsBefore = api.views;
      if (failure === 'decline')
        stripe.confirmPayment.mockResolvedValueOnce({ error: { message: 'Card declined.' } });
      await act(async () => {
        stripe.listeners.get('click')!({
          expressPaymentType: 'apple_pay',
          resolve: vi.fn(),
          reject: vi.fn(),
        });
      });
      const paymentFailed = vi.fn();
      await act(async () => {
        await stripe.listeners.get('confirm')!({ paymentFailed });
      });
      const message =
        failure === 'slot'
          ? 'That time was just taken'
          : failure === 'amount'
            ? 'The price changed while you were paying'
            : 'Nothing was taken. You can book again';
      expect(await screen.findByRole('alert')).toHaveTextContent(message);
      await waitFor(() => expect(api.cancels).toBe(failure === 'slot' ? 0 : 1));
      await waitFor(() => expect(api.views).toBeGreaterThan(viewsBefore));
      expect(paymentFailed).toHaveBeenCalledTimes(failure === 'decline' ? 0 : 1);
      expect(stripe.confirmPayment).toHaveBeenCalledTimes(failure === 'decline' ? 1 : 0);
      expect(screen.queryByRole('dialog', { name: /booked/i })).toBeNull();
    },
  );
});
