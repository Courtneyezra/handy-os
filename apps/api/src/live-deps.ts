/**
 * The live message channels and card payments a production process sends through: the API's, and the
 * operator program's money commands, so both reach the customer the same way. On staging the
 * channels reach only the allowlisted testers.
 */
import {
  createResendProvider,
  createTwilioProvider,
  stagingProviders,
  type Providers,
} from '@handy-os/comms';
import type { ProductionConfig } from '@handy-os/contracts';
import { createStripePaymentProvider, type PaymentProvider } from '@handy-os/money';

export function liveChannels(config: ProductionConfig, fetchImpl?: typeof fetch): Providers {
  const messaging = createTwilioProvider({
    accountSid: config.twilioAccountSid,
    authToken: config.twilioAuthToken,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
    statusCallbackUrl: `${config.publicBaseUrl}/webhooks/twilio/${config.businessId}/message-status`,
  });
  const email = createResendProvider({
    apiKey: config.resendApiKey,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
  const allow = config.stagingAllowlist;
  return allow ? stagingProviders({ messaging, email }, allow) : { messaging, email };
}

/** Stripe, once both its secret key and its webhook secret are set; null until then. */
export function livePayments(config: ProductionConfig): PaymentProvider | null {
  return config.stripeSecretKey && config.stripeWebhookSecret
    ? createStripePaymentProvider({
        secretKey: config.stripeSecretKey,
        businessId: config.businessId,
        returnUrl: config.webBaseUrl,
        ...(config.stripePublishableKey ? { publishableKey: config.stripePublishableKey } : {}),
      })
    : null;
}
