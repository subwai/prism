// Signs and checks JSON text with a device's paired key. Notes and primary-number records both
// travel as their exact text plus a signature, so the signature covers the very bytes signed;
// re-encoding an object could order or space it differently and break the signature.

import { createPrivateKey, createPublicKey, type KeyObject, sign, verify } from 'node:crypto';

/**
 * Signs `text` with a private key. `context` is put in front of the text first, so a signature
 * made for one kind of record can never pass as another kind's, or as a TLS handshake's.
 */
export function signText(options: {
  context: string;
  privateKeyPem: string;
  text: string;
}): string {
  const privateKey = createPrivateKey(options.privateKeyPem);
  const signature = sign(
    digestFor(privateKey),
    signedBytes(options.context, options.text),
    privateKey,
  );
  return signature.toString('base64');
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

/** Ed25519 hashes internally and takes no digest name; ECDSA P-256 keys sign a SHA-256 hash. */
function digestFor(key: KeyObject): string | null {
  return key.asymmetricKeyType === 'ed25519' ? null : 'sha256';
}

function signedBytes(context: string, text: string): Buffer {
  return Buffer.from(`${context}${text}`, 'utf8');
}
