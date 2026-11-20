import { ringUsLineText } from './safety-lines';

/**
 * Where an emergency's reply goes and what it says: a web form or an SMS is answered by SMS, an email
 * by email (the founder's decision of 18 Nov 2026), anything else on WhatsApp; the advice first, then the push to ring us.
 */
export function emergencyDelivery(input: { channel: string; advice: string; number?: string | null }) {
  const channel =
    input.channel === 'form' || input.channel === 'sms'
      ? ('sms' as const)
      : input.channel === 'email'
        ? ('email' as const)
        : ('whatsapp' as const);
  return {
    channel,
    body: [input.advice, input.number ? ringUsLineText(input.number) : null].filter(Boolean).join('\n\n'),
  };
}
