/**
 * @handy-os/identity
 *
 * Who someone is in a business and what they may do: role assignments, the one permission check,
 * who may sign in (login identities, by invitation), and the seam the hosted login (Clerk) sits
 * behind; the one phone identity (`parsePhone`: E.164 or refused), the parties and addresses it
 * keys, and the opt-out ledger kept on those addresses; and the address lookup a customer's typing is
 * answered by.
 */
export {
  isDramaNumber,
  isUkNonMobile,
  parseAddress,
  parseEmail,
  parsePhone,
  type Address,
} from './addresses';
export {
  addressOfComponents,
  AddressLookupError,
  createGooglePlacesLookup,
  type AddressLookup,
  type AddressSuggestion,
  type FoundAddress,
} from './address-lookup';
export {
  authenticate,
  createStubAuthProvider,
  type AuthIdentity,
  type AuthProvider,
  type AuthRequest,
} from './auth';
export {
  applyClerkWebhook,
  CLERK_METADATA_KEY,
  ClerkConfigError,
  ClerkWebhookNotConfiguredError,
  ClerkWebhookVerificationError,
  clerkInvitationMetadata,
  createClerkAuthProvider,
  loadClerkConfig,
  verifyClerkWebhook,
  type ClerkAuthOptions,
  type ClerkConfig,
  type ClerkWebhookDelivery,
  type ClerkWebhookEvent,
  type ClerkWebhookOutcome,
} from './clerk';
export {
  businessOfInvitationToken,
  claimInvitation,
  claimLogin,
  hashLinkToken,
  INVITE_LIFETIME_DAYS,
  inviteLogin,
  linkLogin,
  loginStates,
  newInvitationToken,
  resolveLogin,
  revokeLogin,
  revokeLoginsOf,
  type ClaimOutcome,
  type InvitationClaim,
  type LoginClaim,
  type LoginInvitation,
  type LoginLink,
} from './logins';
export { can, PermissionDeniedError, requireCapability, type Principal } from './permissions';
export { assignRole, loadPrincipal, revokeRole, type RoleChange } from './roles';
export {
  hasMarketingConsent,
  liftOptOut,
  MARKETING_CONSENT_SETTING,
  marketingNeedsConsent,
  optOutBarring,
  optOutCovers,
  optOutsOfParty,
  recordMarketingConsent,
  recordOptOut,
  recordCallConsent,
  newerCallPreference,
  withdrawMarketingConsent,
  type NewMarketingConsent,
  type NewOptOut,
  type OptOut,
} from './consent';
export {
  addIdentifier,
  addressesOfParties,
  addressesOfParty,
  phonesOfParties,
  createParty,
  confirmPartyName,
  findPartyByAddress,
  partyArrivedFrom,
  partyForTypedPhone,
  proveIdentifier,
  recordFirstTouch,
  replaceIdentifier,
  tagJobWithFirstTouch,
  type ArrivedFrom,
  type NewIdentifier,
  type NewParty,
  type PartyIdentifier,
} from './parties';
export {
  payerNameLockOf,
  payerNameOfJob,
  setPayerName,
  type PayerName,
  type PayerNameResult,
} from './payer-name';
export {
  addHome,
  addLandlord,
  addressLine,
  addTenant,
  businessOfLandlordLink,
  endTenancy,
  handRepairToLandlord,
  landlordOwnJobOf,
  accessTenantOf,
  letHomesOf,
  noteAccessTenant,
  recordTenantAtJobHome,
  repairLandlordStands,
  homesOf,
  issueLandlordLink,
  issueLandlordLinkUnlessRecent,
  landlordLinkPrincipal,
  landlordWithPhone,
  LANDLORD_LINK_DAYS,
  keepLandlordTag,
  landlordById,
  landlordForPhone,
  knownLandlordOf,
  LandlordNotFoundError,
  landlordOfLink,
  LandlordRefusedError,
  liveTenanciesOf,
  noteLandlord,
  repairsAtHomes,
  revokeLandlordLink,
  type HomeRepair,
  type LiveTenancy,
} from './homes';
export {
  closeLandlordConfirmation,
  confirmLandlordCode,
  landlordAwaiting,
  landlordConfirmationState,
  refuseTeamNumber,
  startLandlordConfirmation,
} from './landlord-confirm';
export {
  addNote,
  notesAbout,
  NoteSubjectNotFoundError,
  setAccessNotes,
  customerDoorNotes,
  setCustomerDoorNotes,
  DoorNotesNotTheirsError,
  type DoorNotes,
  type Note,
  type NoteSubject,
} from './notes';
export { canonicalHash, lockProperties, serviceDedupeKey } from './property-key';

export {
  keepJobInPortal,
  issuePortalLink,
  issuePortalLinkUnlessRecent,
  leavePortal,
  PORTAL_LINK_DAYS,
  portalAccountOfParty,
  portalAccountWithPhone,
  portalLinkPrincipal,
  portalOfLink,
  portalStandingOfJob,
  PortalRefusedError,
  revokePortalLink,
  type PortalAccount,
  type PortalRefusal,
} from './portal';
