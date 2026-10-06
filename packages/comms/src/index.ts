/**
 * @handy-os/comms
 *
 * The channel layer. What arrives (WhatsApp, SMS, email, the web form, calls) lands as a turn on
 * the event record through ./inbound; what leaves, leaves through THE ONE GATE (`sendMessage` in
 * ./gate) and nowhere else. Providers sit behind the adapters in ./providers; the in-memory fakes
 * and the webhook signers are under `@handy-os/comms/testing`.
 */
export {
  conversationControl,
  conversationOf,
  ensureConversation,
  linkConversationJob,
  setConversationControl,
  type Conversation,
  type EmailThread,
} from './conversations';
export {
  deliveryReported,
  NOT_A_WHATSAPP_RECIPIENT_CODES,
  SENDER_MISCONFIGURED_CODES,
  sendMessage,
  smsBody,
  WHATSAPP_WINDOW_MS,
  whatsappFailureOf,
  WINDOW_SHUT_CODES,
  type DeliveryOutcome,
  type DeliveryReport,
  type GateDeps,
  type OutboundMessage,
  type SendAttempt,
  type SendResult,
} from './gate';
export {
  ignoredReason,
  parseMailbox,
  receiveEmail,
  receiveForm,
  receiveMessage,
  recordCallRecording,
  recordCallStatus,
  type CallOutcome,
  type CallRecordingReport,
  type CallStatusReport,
  type FormEnquiry,
  type InboundDeps,
  type InboundMedia,
  type InboundMessage,
  type InboundOutcome,
  type InboundRefusal,
} from './inbound';
export { detectOptOut, type OptOutMatch } from './opt-out-detect';
export { createResendProvider, type ResendConfig } from './providers/resend';
export { createTwilioProvider, type TwilioConfig } from './providers/twilio';
export {
  ProviderSendError,
  type EmailMessage,
  type EmailProvider,
  type MessagingProvider,
  type Providers,
  type ReceivedAttachment,
  type ReceivedEmail,
  type SmsMessage,
  type TemplateRef,
  type WhatsAppMessage,
} from './providers/types';
export {
  isOwnAddress,
  registerSenderIdentity,
  retireSenderIdentity,
  senderIdentityFor,
  type SenderIdentity,
} from './sender-identities';
export {
  isSwitchable,
  SENDER_KEYS,
  SENDER_REGISTRY,
  senderEntry,
  senderSwitchKey,
  type SenderActor,
  type SenderEntry,
  type SenderKey,
  type SenderKind,
} from './sender-registry';
export {
  SVIX_TOLERANCE_SECONDS,
  verifySvixSignature,
  verifyTwilioSignature,
  type SvixSigned,
  type TwilioSigned,
} from './webhook-signatures';
