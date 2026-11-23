/**
 * Paying on the page through Stripe: the device wallet through its Express Checkout Element
 * (docs/handover/quote-express, section 3.5) and the card through its Payment Element beneath it,
 * one Elements group for the one amount. The script is loaded from Stripe only when a booking sheet
 * opens, and never in the main bundle.
 *
 * Cards only: Apple Pay and Google Pay, one button, of the kind "Book", and the card fields. Link,
 * PayPal, Klarna and Amazon Pay are switched off: the business takes cards and offers no pay-later.
 * Nothing is charged here. The element collects the wallet's approval or the card; the API creates
 * the payment for the amount it holds; and Stripe refuses to confirm one whose amount is not the
 * element's. The bank's check (3-D Secure) is Stripe's own, shown over the page.
 */
import type { StripeError, StripeExpressCheckoutElement, StripePaymentElement } from '@stripe/stripe-js';
import type { CardOutcome, WalletKind, WalletLoader } from './wallet';

/** A refusal she can do something about: the card, the bank, or what she typed. She may try again. */
const isDecline = (error: StripeError) => error.type === 'card_error' || error.type === 'validation_error';

const kindOf = (type: string): WalletKind | null =>
  type === 'apple_pay' ? 'apple' : type === 'google_pay' ? 'google' : null;

export const loadStripeWallet: WalletLoader = async (start) => {
  const { loadStripe } = await import('@stripe/stripe-js');
  const stripe = await loadStripe(start.publishableKey);
  if (!stripe) return null;
  const elements = stripe.elements({
    mode: 'payment',
    amount: start.amountPence,
    currency: 'gbp',
    allowedPaymentMethodTypes: ['card'],
    // The card fields sit on the sheet's dark ground.
    appearance: {
      theme: 'night',
      variables: { borderRadius: '12px', colorPrimary: '#ffe500', fontSizeBase: '16px' },
    },
  });
  let element: StripeExpressCheckoutElement | null = null;
  let card: StripePaymentElement | null = null;
  let amountPence = start.amountPence;
  return {
    mount(node, handlers) {
      const button = start.theme === 'dark' ? 'white' : 'black';
      element = elements.create('expressCheckout', {
        buttonType: { applePay: 'book', googlePay: 'book' },
        buttonTheme: { applePay: button, googlePay: button },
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
        // The service address is already on the job: the wallet is asked for one only when the
        // visit day is offered as its delivery options, and what it gives is never read.
        ...(start.visitDays ? { shippingAddressRequired: true, allowedShippingCountries: ['GB'] } : {}),
      });
      element.on('ready', (event) => {
        const available = event.availablePaymentMethods;
        handlers.onReady(available?.applePay ? 'apple' : available?.googlePay ? 'google' : null);
      });
      element.on('click', (event) => {
        const kind = kindOf(event.expressPaymentType);
        const sheet = kind ? handlers.onClick(kind) : null;
        if (!sheet) return event.reject();
        event.resolve({
          lineItems: sheet.lineItems,
          ...(start.visitDays && sheet.visitDays?.length
            ? {
                shippingRates: sheet.visitDays.map((day) => ({
                  id: day.id,
                  // No delivery charge: the day's price is in its name and in the sheet's total.
                  amount: 0,
                  displayName: day.displayName,
                  deliveryEstimate: day.detail,
                })),
              }
            : {}),
        });
      });
      element.on('shippingaddresschange', (event) => event.resolve());
      element.on('shippingratechange', (event) => {
        const next = handlers.onVisitDayChange(event.shippingRate.id);
        if (!next) return event.reject();
        void elements.update({ amount: next.amountPence });
        event.resolve({ lineItems: next.lineItems });
      });
      element.on('cancel', () => {
        void elements.update({ amount: amountPence });
        handlers.onCancel();
      });
      element.on('confirm', async (event) => {
        let confirmationReturned = false;
        let paid = false;
        let failure: string | null = null;
        let declined = false;
        try {
          const submitted = await elements.submit();
          if (submitted.error) failure = submitted.error.message ?? null;
          else {
            const started = await handlers.onApprove(event.shippingRate?.id);
            if (started.kind === 'refused-and-explained') return event.paymentFailed({ reason: 'fail' });
            if (started.kind === 'started') {
              const { error } = await stripe.confirmPayment({
                elements,
                clientSecret: started.clientSecret,
                confirmParams: { return_url: started.returnUrl },
                redirect: 'if_required',
              });
              confirmationReturned = true;
              if (error) {
                failure = error.message ?? null;
                declined = isDecline(error);
              } else paid = true;
            }
          }
        } catch (error) {
          failure = error instanceof Error ? error.message : null;
        }
        if (paid) return handlers.onPaid();
        try {
          if (!confirmationReturned) event.paymentFailed({ reason: 'fail' });
        } finally {
          handlers.onFailed(failure, declined);
        }
      });
      element.mount(node);
    },
    mountCard(node, handlers) {
      card = elements.create('payment', {
        layout: 'tabs',
        // The wallets are the button above; the fields are for a card typed in.
        wallets: { applePay: 'never', googlePay: 'never', link: 'never' },
        terms: { card: 'never' },
      });
      card.on('ready', () => handlers.onReady());
      card.on('change', (event) => handlers.onChange(event.complete));
      card.mount(node);
    },
    async payByCard(begin): Promise<CardOutcome> {
      if (!card) return { kind: 'unhandled' };
      // What she typed is checked before anything is held or started.
      const submitted = await elements.submit();
      if (submitted.error) return { kind: 'incomplete', message: submitted.error.message ?? null };
      let started;
      try {
        started = await begin();
      } catch {
        return { kind: 'unhandled' };
      }
      if (started.kind !== 'started') return started;
      try {
        const { error, paymentIntent } = await stripe.confirmPayment({
          elements,
          clientSecret: started.clientSecret,
          confirmParams: { return_url: started.returnUrl },
          redirect: 'if_required',
        });
        if (error)
          return isDecline(error)
            ? { kind: 'declined', message: error.message ?? null }
            : { kind: 'unhandled' };
        if (paymentIntent?.status === 'succeeded') return { kind: 'paid' };
        if (paymentIntent?.status === 'processing') return { kind: 'processing' };
        // Back from the bank's check without paying: the payment waits for another card.
        return { kind: 'declined', message: null };
      } catch {
        return { kind: 'unhandled' };
      }
    },
    setAmount(next) {
      amountPence = next;
      void elements.update({ amount: next });
    },
    destroy() {
      element?.destroy();
      element = null;
      card?.destroy();
      card = null;
    },
  };
};
