/** In-memory providers and webhook signers, for tests and local development. Nothing here reaches a network. */
export {
  createFakeEmailProvider,
  createFakeMessagingProvider,
  createFakeProviders,
  type FakeEmailProvider,
  type FakeMessagingProvider,
  type FakeProviders,
  triedThroughSuspension,
  withTwilioSuspended,
} from './providers/fakes';
export {
  createFakeTranscriber,
  createFakeVoiceNoteTranscriber,
  createFakeVoiceProvider,
  type FakeTranscriber,
  type FakeVoiceNoteTranscriber,
  type FakeVoiceProvider,
} from './providers/voice-fakes';
export { createFakePushProvider, type FakePushProvider } from './providers/pushover';
export { signSvix, signTwilio } from './webhook-signatures';
export { setTestSetting } from './test-settings';
export { officeRangUnanswered } from './test-calls';
// A call's turn as the bridge writes it, for a test that reads who may see its words.
export { recordInboundTurn } from './inbound';
