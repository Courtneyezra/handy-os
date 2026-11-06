/**
 * @handy-os/compliance
 *
 * Retention, erasure, the fixture pipeline and its gate, the processor register and the facts the
 * customer privacy notice prints (WP11; TECHNICAL-DECISIONS.md decision 22). What each rule is proved
 * by is in this package's README.
 * Marketing consent is kept with the opt-out ledger in @handy-os/identity; the recorded-call notice
 * is the `call.recording_notice` setting in @handy-os/comms.
 */
export {
  DEFAULT_RETENTION_DAYS,
  loadRetentionPolicy,
  RETENTION_ENABLED_SETTING,
  RETENTION_KINDS,
  retentionCutoff,
  retentionPolicyFrom,
  retentionSetting,
  RetentionSettingError,
  setRetentionDays,
  setRetentionEnabled,
  type RetentionKind,
  type RetentionPolicy,
} from './retention-policy';
export { RETENTION_ACTOR, sweepRetention, type RetentionReport } from './retention';
export {
  eraseParty,
  KEPT_DOCUMENT_KINDS,
  type ErasureAsk,
  type ErasureOutcome,
  type FileEraser,
} from './erasure';
export { ERASED_NAME, ERASED_WORDS, redactWords } from './redact';
export { findPersonalData, isDramaNumber, personalDataProblems, type PersonalFinding } from './personal-data';
export {
  fixtureDigest,
  PIPELINE_VERSION,
  pseudonymiseFixture,
  stampReviewed,
  type ComplianceStamp,
  type KnownPersonalData,
  type Pseudonymised,
} from './pseudonymise';
export { photoFormat, photoMetadata, stripPhotoMetadata, UnsupportedPhotoError } from './photo-metadata';
export { checkFixture, checkFixtureFile, checkFixtureTree, FIXTURE_SOURCES } from './fixture-gate';
export { PROCESSORS, type Processor } from './processors';
export {
  loadPrivacyContact,
  loadPrivacyNotice,
  PRIVACY_CONTACT_SETTING,
  setPrivacyContact,
} from './privacy-notice';
