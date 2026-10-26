import { ringUsLineText } from './safety-lines';

export function emergencyDelivery(input: {
  channel: string;
  advice: string;
  callOnly?: boolean;
  number?: string | null;
  pointer?: string | null;
}) {
  const channel =
    input.channel === 'form' || input.channel === 'sms' ? ('sms' as const) : ('whatsapp' as const);
  return {
    channel,
    body: [
      input.number && input.callOnly ? null : input.advice,
      input.number ? ringUsLineText(input.number) : null,
      input.pointer,
    ]
      .filter(Boolean)
      .join('\n\n'),
  };
}
