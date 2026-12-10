import { isAllZeroBytes, mapToCurve25519, X25519_KEY_BYTES } from '#auth/curve25519';
import { normalizePairingCode } from '#auth/pairing';
import {
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/**
 * Password-authenticated key exchange (CPace-X25519-SHA512) bound to both the host's and client's
 * public-key fingerprints.
 *
 * Because the Curve25519 generator point is derived from the pairing code together with the host's
 * TLS public-key fingerprint, an impostor host on mDNS cannot relay a pairing attempt to the real
 * host, and an eavesdropper cannot test candidate pairing codes offline.
 */

const CPACE_DSI = 'Prism-CPace-X25519-SHA512-v1';
const CONFIRM_HKDF_INFO = 'prism-pake-key-confirm-v1';

// DER wrappers around raw 32-byte X25519 keys for `node:crypto`'s native constant-time DH.
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');

export interface PakeIdentityBinding {
  clientFingerprint: string;
  /** Pairing or setup code typed by the user; normalized before hashing. */
  code: string;
  hostFingerprint: string;
}

export interface ClientPakeState {
  clientFingerprint: string;
  clientMessage: Uint8Array;
  hostFingerprint: string;
  scalar: Uint8Array;
}

export interface HostPakeState {
  clientConfirmMac: Uint8Array;
  clientFingerprint: string;
  hostFingerprint: string;
}

export type PakeVerificationResult =
  | { clientConfirmMac: Uint8Array; kind: 'verified' }
  | { kind: 'failed'; reason: string };

export type HostPakeVerifyResult = { kind: 'verified' } | { kind: 'failed'; reason: string };

function encodeLengthPrefixed(parts: readonly (string | Uint8Array)[]): Buffer {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    const bytes = typeof part === 'string' ? Buffer.from(part, 'utf8') : Buffer.from(part);
    const header = Buffer.alloc(4);
    header.writeUInt32BE(bytes.length, 0);
    chunks.push(header, bytes);
  }
  return Buffer.concat(chunks);
}

function deriveGeneratorPoint(binding: PakeIdentityBinding): Uint8Array {
  const normalizedCode = normalizePairingCode(binding.code);
  const hash = createHash('sha512')
    .update(
      encodeLengthPrefixed([
        CPACE_DSI,
        normalizedCode,
        binding.hostFingerprint,
        binding.clientFingerprint,
      ]),
    )
    .digest();
  return mapToCurve25519(hash.subarray(0, X25519_KEY_BYTES));
}

function x25519ScalarMultiply(scalar: Uint8Array, pointU: Uint8Array): Buffer {
  if (scalar.length !== X25519_KEY_BYTES || pointU.length !== X25519_KEY_BYTES) {
    throw new Error('X25519 inputs must be 32 bytes.');
  }
  const privateKey = createPrivateKey({
    format: 'der',
    key: Buffer.concat([X25519_PKCS8_PREFIX, scalar]),
    type: 'pkcs8',
  });
  const publicKey = createPublicKey({
    format: 'der',
    key: Buffer.concat([X25519_SPKI_PREFIX, pointU]),
    type: 'spki',
  });
  return diffieHellman({ privateKey, publicKey });
}

function deriveConfirmationMacs(options: {
  clientFingerprint: string;
  clientMessage: Uint8Array;
  hostFingerprint: string;
  hostMessage: Uint8Array;
  sharedSecret: Uint8Array;
}): { clientConfirmMac: Buffer; hostConfirmMac: Buffer } {
  const transcriptHash = createHash('sha512')
    .update(
      encodeLengthPrefixed([
        CPACE_DSI,
        options.hostFingerprint,
        options.clientFingerprint,
        options.clientMessage,
        options.hostMessage,
      ]),
    )
    .digest();

  const keyMaterial = Buffer.from(
    hkdfSync('sha256', options.sharedSecret, transcriptHash, CONFIRM_HKDF_INFO, 64),
  );
  const hostKey = keyMaterial.subarray(0, 32);
  const clientKey = keyMaterial.subarray(32, 64);

  return {
    clientConfirmMac: createHmac('sha256', clientKey).update(transcriptHash).digest(),
    hostConfirmMac: createHmac('sha256', hostKey).update(transcriptHash).digest(),
  };
}

function macsEqual(first: Uint8Array, second: Uint8Array): boolean {
  if (first.length !== second.length) {
    return false;
  }
  return timingSafeEqual(first, second);
}

/** Step 1 (client): generates an ephemeral PAKE message bound to the code and both fingerprints. */
export function startClientPake(binding: PakeIdentityBinding): {
  message: Uint8Array;
  state: ClientPakeState;
} {
  const generator = deriveGeneratorPoint(binding);
  const scalar = randomBytes(X25519_KEY_BYTES);
  const message = x25519ScalarMultiply(scalar, generator);
  return {
    message: new Uint8Array(message),
    state: {
      clientFingerprint: binding.clientFingerprint,
      clientMessage: new Uint8Array(message),
      hostFingerprint: binding.hostFingerprint,
      scalar: new Uint8Array(scalar),
    },
  };
}

/**
 * Step 2 (host): responds to the client's PAKE message with its own ephemeral message and
 * confirmation MAC, and holds the expected client confirmation MAC for step 4.
 */
export function respondHostPake(
  options: PakeIdentityBinding & { clientMessage: Uint8Array },
):
  | { hostConfirmMac: Uint8Array; kind: 'ok'; message: Uint8Array; state: HostPakeState }
  | { kind: 'invalid-message'; reason: string } {
  if (options.clientMessage.length !== X25519_KEY_BYTES || isAllZeroBytes(options.clientMessage)) {
    return { kind: 'invalid-message', reason: 'Client PAKE message is malformed.' };
  }
  const generator = deriveGeneratorPoint(options);
  const scalar = randomBytes(X25519_KEY_BYTES);
  const hostMessage = x25519ScalarMultiply(scalar, generator);
  const sharedSecret = x25519ScalarMultiply(scalar, options.clientMessage);
  if (isAllZeroBytes(sharedSecret)) {
    return {
      kind: 'invalid-message',
      reason: 'Client PAKE message produced a weak shared secret.',
    };
  }

  const { clientConfirmMac, hostConfirmMac } = deriveConfirmationMacs({
    clientFingerprint: options.clientFingerprint,
    clientMessage: options.clientMessage,
    hostFingerprint: options.hostFingerprint,
    hostMessage,
    sharedSecret,
  });

  return {
    hostConfirmMac: new Uint8Array(hostConfirmMac),
    kind: 'ok',
    message: new Uint8Array(hostMessage),
    state: {
      clientConfirmMac: new Uint8Array(clientConfirmMac),
      clientFingerprint: options.clientFingerprint,
      hostFingerprint: options.hostFingerprint,
    },
  };
}

/**
 * Step 3 (client): verifies the host's confirmation MAC before trusting the host's public key,
 * and returns the client confirmation MAC to send in `/pairing/finish`.
 */
export function finishClientPake(options: {
  hostConfirmMac: Uint8Array;
  hostMessage: Uint8Array;
  state: ClientPakeState;
}): PakeVerificationResult {
  if (options.hostMessage.length !== X25519_KEY_BYTES || isAllZeroBytes(options.hostMessage)) {
    return { kind: 'failed', reason: 'Host PAKE message is malformed.' };
  }
  const sharedSecret = x25519ScalarMultiply(options.state.scalar, options.hostMessage);
  if (isAllZeroBytes(sharedSecret)) {
    return { kind: 'failed', reason: 'Host PAKE message produced a weak shared secret.' };
  }

  const { clientConfirmMac, hostConfirmMac } = deriveConfirmationMacs({
    clientFingerprint: options.state.clientFingerprint,
    clientMessage: options.state.clientMessage,
    hostFingerprint: options.state.hostFingerprint,
    hostMessage: options.hostMessage,
    sharedSecret,
  });

  if (!macsEqual(hostConfirmMac, options.hostConfirmMac)) {
    return {
      kind: 'failed',
      reason: 'Pairing code or host key fingerprint did not match.',
    };
  }
  return { clientConfirmMac: new Uint8Array(clientConfirmMac), kind: 'verified' };
}

/** Step 4 (host): verifies the client's confirmation MAC before pinning the client's public key. */
export function verifyHostPake(options: {
  clientConfirmMac: Uint8Array;
  state: HostPakeState;
}): HostPakeVerifyResult {
  if (!macsEqual(options.state.clientConfirmMac, options.clientConfirmMac)) {
    return {
      kind: 'failed',
      reason: 'Client key confirmation failed.',
    };
  }
  return { kind: 'verified' };
}
