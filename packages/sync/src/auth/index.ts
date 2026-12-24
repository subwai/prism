export {
  closePairingWindow,
  consumePairingWindow,
  DEFAULT_MAX_PAIRING_ATTEMPTS,
  DEFAULT_PAIRING_TTL_MS,
  generatePairingCode,
  getPairingWindowStatus,
  MAX_PAIRING_TTL_MS,
  MIN_PAIRING_TTL_MS,
  normalizePairingCode,
  openPairingWindow,
  recordPairingFailure,
  type OpenPairingWindowOptions,
  type PairingWindowState,
  type PairingWindowStatus,
} from '#auth/pairing';
export { mapToCurve25519 } from '#auth/curve25519';
export {
  finishClientPake,
  respondHostPake,
  startClientPake,
  verifyHostPake,
  type ClientPakeState,
  type HostPakeState,
  type HostPakeVerifyResult,
  type PakeIdentityBinding,
  type PakeVerificationResult,
} from '#auth/pake';
export {
  FINGERPRINT_PREFIX,
  fingerprintCertificate,
  fingerprintPublicKey,
  fingerprintsEqual,
  fingerprintSpkiDer,
  verifyPinnedCertificate,
  type PinVerificationResult,
} from '#auth/pinning';
export {
  authorizePairedDevice,
  canRevokeDevice,
  hasRequiredRole,
  type AuthorizedDeviceRecord,
  type DeviceAuthorizationResult,
  type RevocationPermission,
} from '#auth/revocation';
export {
  createSelfSignedCertificatePem,
  generateDeviceIdentity,
  type DeviceIdentity,
  type GenerateIdentityOptions,
  type SelfSignedCertOptions,
} from '#auth/x509';
