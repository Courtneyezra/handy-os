/**
 * The device wallet through Stripe's Express Checkout Element (docs/handover/quote-express,
 * section 3.5), and the ready-to-pay sheet's card fields through its Payment Element. The script is
 * loaded from Stripe only when a quote page offers either, and never in the main bundle.
 *
 * Card wallets only: Apple Pay and Google Pay, one button, of the kind "Book". Link, PayPal, Klarna
 * and Amazon Pay are switched off: the business takes cards and offers no pay-later. Nothing is
 * charged here. The element collects the wallet's approval; the API creates the payment for the
 * amount it holds; and Stripe refuses to confirm one whose amount is not the element's.
 */
import type {
  StripeExpressCheckoutElement,
  StripeExpressCheckoutElementConfirmEvent,
  StripePaymentElement,
} from '@stripe/stripe-js';
import type { CardLoader, WalletBillingAddress, WalletKind, WalletLoader } from './wallet';

type BillingDetails = NonNullable<StripeExpressCheckoutElementConfirmEvent['billingDetails']>;

const kindOf = (type: string): WalletKind | null =>
  type === 'apple_pay' ? 'apple' : type === 'google_pay' ? 'google' : null;

/** Null unless the wallet gave a whole UK address: half of one suggests nothing. */
function billingOf(type: string, details: BillingDetails | undefined): WalletBillingAddress | null {
  const wallet = kindOf(type);
  const address = details?.address;
  if (!wallet || !address || address.country !== 'GB') return null;
  const line1 = address.line1?.trim();
  const line2 = address.line2?.trim();
  const town = address.city?.trim();
  const postcode = address.postal_code?.trim();
  if (!line1 || !town || !postcode) return null;
  return { wallet, line1, ...(line2 ? { line2 } : {}), town, postcode };
}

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
        // Offered back on the booked page as a suggestion for the job's address, never saved unasked.
        billingAddressRequired: true,
        layout: { maxColumns: 1, maxRows: 1, overflow: 'never' },
        paymentMethods: {
          applePay: 'auto',
          googlePay: 'auto',
          link: 'never',
          paypal: 'never',
          amazonPay: 'never',
          klarna: 'never',
        },
        // The job's address is not the wallet's to give: a shipping address is asked for only when
        // the visit day is offered as its delivery options, and what it gives is never read.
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
              if (error) failure = error.message ?? null;
              else paid = true;
            }
          }
        } catch (error) {
          failure = error instanceof Error ? error.message : null;
        }
        if (paid) return handlers.onPaid(billingOf(event.expressPaymentType, event.billingDetails));
        try {
          if (!confirmationReturned) event.paymentFailed({ reason: 'fail' });
        } finally {
          handlers.onFailed(failure);
        }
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

export const loadStripeCard: CardLoader = async (start) => {
  const { loadStripe } = await import('@stripe/stripe-js');
  const stripe = await loadStripe(start.publishableKey);
  if (!stripe) return null;
  // A group of its own: submitting the wallet's group must not ask for these fields to be filled.
  const elements = stripe.elements({
    mode: 'payment',
    amount: start.amountPence,
    currency: 'gbp',
    allowedPaymentMethodTypes: ['card'],
    // The sheet is dark under both bar themes.
    appearance: { theme: 'night' },
  });
  let element: StripePaymentElement | null = null;
  return {
    mount(node, handlers) {
      // The wallets are the footer's own button, and Link would put a sign-up in the sheet.
      element = elements.create('payment', {
        wallets: { applePay: 'never', googlePay: 'never', link: 'never' },
      });
      element.on('ready', () => handlers.onReady());
      element.on('loaderror', () => handlers.onUnavailable());
      element.mount(node);
    },
    setAmount(next) {
      void elements.update({ amount: next });
    },
    async check() {
      const { error } = await elements.submit();
      return error ? (error.message ?? '') : null;
    },
    focus() {
      element?.focus();
    },
    async confirm(clientSecret, returnUrl) {
      try {
        const { error } = await stripe.confirmPayment({
          elements,
          clientSecret,
          confirmParams: { return_url: returnUrl },
          redirect: 'if_required',
        });
        return error ? { paid: false, message: error.message ?? null } : { paid: true };
      } catch (error) {
        return { paid: false, message: error instanceof Error ? error.message : null };
      }
    },
    destroy() {
      element?.destroy();
      element = null;
    },
  };
};
