// Signs, checks and hashes JSON text with a device's paired key. Notes and primary-number records
// both travel as their exact text plus a signature, so the signature covers the very bytes signed;
// re-encoding an object could order or space it differently and break the signature.

import type { DeviceIdentity } from '#auth/x509';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  type KeyObject,
  sign,
  verify,
} from 'node:crypto';

/** What travels beside a signed text. */
interface TextSignature {
  /** The signature, in base64. */
  signature: string;
  /** The signer's public key (DER SubjectPublicKeyInfo, base64). */
  signerKey: string;
}

/**
 * Signs `text` with a device's private key. `context` is put in front of the text first, so a
 * signature made for one kind of record can never pass as another kind's, or as a TLS handshake's.
 */
export function signText(options: {
  context: string;
  identity: Pick<DeviceIdentity, 'privateKeyPem' | 'publicKeyDer'>;
  text: string;
}): TextSignature {
  const privateKey = createPrivateKey(options.identity.privateKeyPem);
  const signature = sign(
    digestFor(privateKey),
    signedBytes(options.context, options.text),
    privateKey,
  );
  return {
    signature: signature.toString('base64'),
    signerKey: Buffer.from(options.identity.publicKeyDer).toString('base64'),
  };
}

/** Whether `signature` (base64) is the given public key's signature over `context` + `text`. */
export function isTextSignatureValid(options: {
  context: string;
  signature: string;
  /** The signer's public key as DER SubjectPublicKeyInfo. */
  signerKeyDer: Uint8Array;
  text: string;
}): boolean {
  try {
    const publicKey = createPublicKey({
      format: 'der',
      key: Buffer.from(options.signerKeyDer),
      type: 'spki',
    });
    return verify(
      digestFor(publicKey),
      signedBytes(options.context, options.text),
      publicKey,
      Buffer.from(options.signature, 'base64'),
    );
  } catch {
    // A key that doesn't decode can't have made a valid signature.
    return false;
  }
}

/**
 * Returns the hash of `context` + `text`, as `sha256:<hex>`. `context` keeps the hash of one kind
 * of record from ever equalling another kind's with the same text.
 */
export function hashText(context: string, text: string): string {
  return `sha256:${createHash('sha256').update(signedBytes(context, text)).digest('hex')}`;
}

/** Ed25519 hashes internally and takes no digest name; ECDSA P-256 keys sign a SHA-256 hash. */
function digestFor(key: KeyObject): string | null {
  return key.asymmetricKeyType === 'ed25519' ? null : 'sha256';
}

/** `context` is put in front, so what is made for one kind of record never fits another. */
function signedBytes(context: string, text: string): Buffer {
  return Buffer.from(`${context}${text}`, 'utf8');
}
