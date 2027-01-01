/**
 * @handy-os/comms
 *
 * The channel layer. What arrives (WhatsApp, SMS, email, the web form, calls) lands as a turn on
 * the event record through ./inbound; what leaves, leaves through THE ONE GATE (`sendMessage` in
 * ./gate) and nowhere else. Providers sit behind the adapters in ./providers; the in-memory fakes
 * and the webhook signers are under `@handy-os/comms/testing`.
 */
export { complaintAnswered } from './handyman-thread';
export { resolveApprovedTemplate } from './approved-templates';
export {
  beginInboundCall,
  bridgeUrls,
  noteBridgeRecording,
  onAssigneeAnswered,
  onAssigneeStatus,
  onBridgeAccepted,
  onVoicemailLeft,
  onBridgeNotice,
  onBridgeWhisper,
  onOfficeAnswered,
  onCustomerAnswered,
  onCustomerMachine,
  onOfficeMachine,
  onCustomerDialEnded,
  onInboundDialEnded,
  placeAssignedCall,
  checkMissedCall,
  raiseCardForMissedCall,
  benMissedMessage,
  placeBenCall,
  placeBenJobCall,
  ringWaitingCall,
  waitingForReady,
  beginOfficeDial,
  NOT_A_NUMBER_LINE,
  NOT_OFFICE_LINE,
  benBusy,
  benRetryRun,
  callbackFollowUpRun,
  callUnderWay,
  BEN_NO_PRESS,
  OFFICE_BUSY,
  HANDYMAN_BUSY,
  isCallNowRun,
  benCallSuperseded,
  callNowLive,
  WITHDRAWN,
  withdrawCallNow,
  type AssigneeAnswer,
  type BridgeDeps,
  type BridgeLegStatus,
  type CustomerDialEnd,
  type PlaceCallRefusal,
  type PlaceCallResult,
} from './call-bridge';
export {
  CALL_SETTING_KEYS,
  DEFAULT_CALL_SETTINGS,
  DEFAULT_CALL_VOICE,
  DEFAULT_CUSTOMER_MISSED_TEXT,
  DEFAULT_MISSED_CALL_TEXT,
  DEFAULT_RECORDING_NOTICE,
  DEFAULT_CALLBACK_TARGET_MINUTES,
  DEFAULT_CALL_KEYTERMS,
  DEFAULT_MASKED_GRACE_DAYS,
  DEFAULT_MIN_TALK_SECONDS,
  DEFAULT_RINGBACK_MINUTES,
  loadCallSettings,
  type CallSettings,
} from './call-settings';
export { checkReady, lineCheck, readyCall, type LineCheckResult, type ReadyCheckResult } from './call-ready';
export {
  callAlertWords,
  queueCallAlert,
  sendCallAlert,
  sendNightVisitAlert,
  type CallAlertDeps,
  type CallAlertResult,
} from './call-alert';
export { chatSoFar, CALL_THREAD_MESSAGES, type ThreadLine } from './call-thread';
export {
  createPushoverProvider,
  type PushMessage,
  type PushProvider,
  type PushoverConfig,
} from './providers/pushover';
export {
  CallSettingError,
  CommsSettingError,
  setApprovedTemplates,
  setCallSetting,
  setPublicOrigin,
  setSenderSwitch,
  knownSuppliersOf,
  setSupplierListed,
  supplierListedSince,
  type CallSettingName,
} from './settings';
export {
  assignedMaskedLine,
  businessLines,
  handymanOnLine,
  MaskedNumberError,
  maskedNumberOf,
  poolLineOf,
  setMaskedNumber,
  type MaskedNumberRefusal,
} from './masked-numbers';
export {
  HANDYMAN_MESSAGE_TEMPLATES,
  HANDYMAN_PHOTO_REQUEST,
  HANDYMAN_THREAD_BANNER,
  liveAssigneeOf,
  PHOTO_REQUEST_TEMPLATE,
  readHandymanThread,
  sendHandymanMessage,
  type HandymanSendInput,
  type HandymanSendResult,
} from './handyman-thread';
export {
  readDeskWriting,
  readPickDayMessage,
  sendDeskMessage,
  sendPickDayMessage,
  type DeskSendInput,
  type DeskWritingTarget,
  type PickDaySendInput,
  type PickDayTarget,
} from './desk-writing';
export {
  ENDED_JOB_STAGES,
  LIVE_JOB_STAGES,
  ACCEPTED_JOB_STAGES,
  attributeTurnToJob,
  closeHeldTurn,
  deskStartedJobsOf,
  heldForJob,
  holdBeforeJoins,
  holdForWhichJob,
  joinWhichJobHold,
  liveJobsOf,
  openFileOfUnendedJob,
  unendedJob,
  readHeldTurn,
  repeatJobIdOf,
  routeHeldTurn,
  unresolvedJobHolds,
  turnWords,
  whichJobHolds,
  type RouteHeldTurnResult,
} from './live-jobs';
export { handymanWhoDidTheWork, passComplaintToHandyman, type ComplaintHandover } from './complaint-handover';
export {
  conversationControl,
  conversationOf,
  deskEmailFor,
  deskMailboxKey,
  ensureConversation,
  linkConversationJob,
  setConversationControl,
  type Conversation,
  type EmailThread,
} from './conversations';
export { conversationThreadHolds } from './thread-hold';
export { sendDisposition, sendInSlots, slotKey, slotKeys } from './send-slots';
export {
  deliveryReported,
  deliveryUnknownDue,
  DELIVERY_UNKNOWN_WAIT_MS,
  reconcilePendingSends,
  PENDING_SEND_MAX_AGE_MS,
  sendStatuses,
  sendStatusesByKey,
  sendTurnsByKey,
  undeliveredOf,
  leadOwnsQuote,
  sendResultOf,
  nextTryKey,
  NOT_A_WHATSAPP_RECIPIENT_CODES,
  SENDER_MISCONFIGURED_CODES,
  sendMessage,
  smsBody,
  WHATSAPP_WINDOW_MS,
  customerWhatsappWindowOpen,
  customerWhatsappWindowEnds,
  whatsappFailureOf,
  WINDOW_SHUT_CODES,
  type DeliveryOutcome,
  type DeliveryReport,
  type GateDeps,
  type OutboundMessage,
  type PreparedThrough,
  type SendAttempt,
  type SendResult,
} from './gate';
export { showTyping, type TypingResult } from './typing';
export { notOnWhatsApp, refusedMobile, SMS_SLOT_MAX } from './sms-policy';
export {
  formMessageOf,
  receiveEmail,
  sentToOurMailbox,
  receiveForm,
  receiveMessage,
  readCallRecording,
  recordCallRecording,
  recordCallStatus,
  type CallOutcome,
  type CallRecordingReport,
  type RecordingNotStored,
  type RecordingStore,
  type CallStatusReport,
  type FormEnquiry,
  type InboundDeps,
  type InboundMedia,
  type InboundMessage,
  type InboundOutcome,
  type InboundRefusal,
} from './inbound';
export {
  escalateInboundReceiptInScope,
  keepInboundForRetry,
  retryInboundReceipt,
  unrecordedInboundSince,
  INBOUND_RETRY_DELAY_MS,
} from './inbound-receipts';
export {
  HANDYMAN_ASSIGNED_TEMPLATE,
  handymanAssignedWords,
  handymanChangedWords,
  notifyCustomerOfHandyman,
  type HandymanAssignedResult,
} from './handyman-assigned-notice';
export { picksAlertLine, sendPicksAlert, type PicksAlertResult } from './picks-alert';
export {
  CUSTOMER_SIGN_OFF,
  jobTopic,
  PICKS_CUSTOMER_WORDS,
  picksNoticeKey,
  sendPicksCustomerNotice,
  type PicksCustomerNoticeKind,
  type PicksCustomerNoticeResult,
} from './picks-notice';
export {
  dateChangeWords,
  dayMoveWords,
  sendDateChangeLink,
  sendDayMoveLink,
  type DateChangeLink,
  type DayMoveLink,
} from './day-move-notice';
export {
  handymanInvitationWords,
  sendHandymanInvitation,
  type HandymanInvitation,
  type InvitationSendResult,
} from './handyman-invitation';
export { sendLandlordInvitation } from './landlord-invitation';
export { alarmLowCredit } from './credit-alarm';
export { alarmServiceBalances, BALANCE_LEVELS, type ServiceBalanceDeps } from './service-balance';
export {
  BalanceReadError,
  readDeepgramBalance,
  readTwilioBalance,
  type ServiceBalance,
} from './providers/balances';
export {
  answerLandlordJoin,
  landlordFormUrl,
  sendLandlordLink,
  sendTenantWelcomes,
  tenantWelcomeReady,
} from './landlord-messages';
export {
  STAFF_NOTICE,
  WAITING_NOTICE_SETTING_KEYS,
  blocksCustomer,
  readWaitingNoticeSettings,
  scheduleWaitingNotices,
  sendWaitingNotice,
  setWaitingNoticeSetting,
  unreachableNotices,
  waitingNoticeKey,
  alertApprover,
  type WaitingNoticeResult,
  type WaitingNoticeSkipped,
} from './waiting-notice';
export {
  handymanFirstDue,
  handymanOf,
  holdForHandyman,
  nudgeHandyman,
  HANDYMAN_FIRST_MINUTES,
} from './handyman-first';
export {
  dayWords,
  completionWords,
  HANDYMAN_NOTICE_TEMPLATE,
  isHandymanCompletionFailure,
  isSafeHandymanNotice,
  notifyHandyman,
  payChangeWords,
  noticeFailureOf,
  type NoticeFailure,
  payNoticeAwaitsRecord,
  payChangeState,
  recordedPayChange,
  originOf,
  type HandymanNotice,
  type HandymanNoticeKind,
  type NoticeResult,
} from './handyman-notice';
export { gatherHandymanNoticeCards } from './handyman-whatsapp-card';
export {
  detectOptOut,
  isBareReminderRefusal,
  isStandaloneReminderRefusal,
  isBareAcknowledgement,
  isBareYes,
  isClearYes,
  qualifiedStop,
  type OptOutMatch,
} from './opt-out-detect';
export {
  createDeepgramCallTranscriber,
  createDeepgramVoiceNoteTranscriber,
  DEEPGRAM_LANGUAGE,
  DEEPGRAM_MODEL,
  deepgramQuery,
  deepgramVoiceNoteQuery,
  transcriptFromDeepgram,
  type CallTranscriptRequest,
  type CallTranscriber,
  type DeepgramConfig,
  type VoiceNoteAudio,
  type VoiceNoteTranscriber,
  type VoiceNoteTranscript,
} from './providers/deepgram';
export {
  DEFAULT_EMAIL_LOG_ADDRESSES,
  EMAIL_LOG_ACTOR,
  EMAIL_LOG_ADDRESSES_SETTING,
  EMAIL_LOG_IMPORTED_SETTING,
  failedSenderChecks,
  importStoredEmails,
  keepStaffEmail,
  loadEmailLogAddresses,
  recipientsOf,
  sentToListedAddress,
  setEmailLogAddresses,
  type EmailLogDeps,
  type EmailLogOutcome,
} from './email-log';
export { createResendProvider, type ResendConfig } from './providers/resend';
export { createTwilioProvider, lineTypeFromLookup, type TwilioConfig } from './providers/twilio';
export { createTwilioVoiceProvider, type VoiceCallRequest, type VoiceProvider } from './providers/voice';
export { stagingPhoneAllowed, stagingProviders, stagingVoice } from './providers/staging';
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
  HANGUP_TWIML,
  MISSED_AND_TEXTED_LINE,
  MISSED_LINE,
  handymanBusyLine,
  handymanMissedLine,
  NO_ANSWER_LINE,
  REFUSED_LINE,
} from './call-twiml';
export {
  SVIX_TOLERANCE_SECONDS,
  verifySvixSignature,
  verifyTwilioSignature,
  type SvixSigned,
  type TwilioSigned,
} from './webhook-signatures';
export * from './recording-copy';

export {
  createTwilioCustomerMediaProvider,
  createResendCustomerMediaProvider,
  createCustomerMediaProvider,
  storeCustomerTurnMedia,
  transcribeCustomerVoiceNotes,
  inboundDocumentIds,
  inboundPdfs,
  inboundUnopened,
  inboundVoiceNotes,
  meterVoiceNotes,
  validCustomerMedia,
  MAX_CUSTOMER_MEDIA_BYTES,
  type CustomerMediaDeps,
  type TranscribedVoiceNote,
  type VoiceNoteDeps,
  type CustomerMediaProvider,
} from './inbound-media';
export * from './call-facts';
export {
  contactPrefilter,
  formBotReason,
  FORM_MAX_LINKS,
  FORM_MIN_FILL_MS,
  ignoredReason,
  KNOWN_SUPPLIERS_SETTING,
  knownSupplierAddresses,
  supplierAddress,
  parseMailbox,
  prefilter,
  systemSmsReason,
  type FormBotSignals,
  type Prefiltered,
  type PrefilterInput,
} from './prefilter';

export { customerContactHeld, lockContact } from './contact-lock';
export { proposedSendKey, sendProposedReply, type ProposedSendOutcome } from './proposed-send';
export {
  closeMaskedSession,
  endMaskedSession,
  maskedSessionForJob,
  maskedSessionsAt,
  openMaskedSession,
  renumberMaskedSessions,
  type MaskedSession,
} from './masked-sessions';
export {
  endJobMaskedSession,
  handoverLine,
  openJobMaskedSession,
  placeOnMaskedLine,
  maskedUnclearBackstop,
  relayMaskedTurn,
  tellCustomerOfNewHandyman,
  USE_THE_APP_CALL_LINE,
  USE_THE_APP_LINE,
  type MaskedLinePlace,
  type RelayOutcome,
} from './masked-relay';
export { recordClassifiedOptOut } from './classified-opt-out';

export { hasNewerInbound, customerInputSequence } from './inbound-currentness';
export { isOfficeSip, sipDialledNumber } from './sip-address';
export { closeCallCards } from './call-card-sweep';
export {
  checkSpamTags,
  isSpamAddress,
  isSpamParty,
  liveSpamTags,
  setSpamTagFloor,
  spamTagFloorOf,
  lowestSpamTagFloorOf,
  spamTagsOn,
  tagSpam,
  untagSpam,
  type SpamTag,
} from './spam-tags';
