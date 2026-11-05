/**
 * The device wallet through Stripe's Express Checkout Element (docs/handover/quote-express,
 * section 3.5). The script is loaded from Stripe only when a quote page offers a wallet, and never
 * in the main bundle.
 *
 * Card wallets only: Apple Pay and Google Pay, one button, of the kind "Book". Link, PayPal, Klarna
 * and Amazon Pay are switched off: the business takes cards and offers no pay-later. Nothing is
 * charged here. The element collects the wallet's approval; the API creates the payment for the
 * amount it holds; and Stripe refuses to confirm one whose amount is not the element's.
 */
import type { StripeExpressCheckoutElement } from '@stripe/stripe-js';
import type { WalletKind, WalletLoader } from './wallet';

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
  });
  let element: StripeExpressCheckoutElement | null = null;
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
        const submitted = await elements.submit();
        if (submitted.error) {
          event.paymentFailed({ reason: 'fail' });
          return handlers.onFailed(submitted.error.message ?? null);
        }
        const started = await handlers.onApprove(event.shippingRate?.id).catch(() => null);
        // The page has said why: the date had gone, or the price was not the one shown.
        if (!started) return event.paymentFailed({ reason: 'fail' });
        const { error } = await stripe.confirmPayment({
          elements,
          clientSecret: started.clientSecret,
          confirmParams: { return_url: started.returnUrl },
          redirect: 'if_required',
        });
        if (error) handlers.onFailed(error.message ?? null);
        else handlers.onPaid();
      });
      element.mount(node);
    },
    setAmount(next) {
      amountPence = next;
      void elements.update({ amount: next });
    },
    destroy() {
      element?.destroy();
      element = null;
    },
  };
};
