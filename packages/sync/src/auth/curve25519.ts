/* oxlint-disable no-bitwise -- Curve25519 field arithmetic and little-endian byte encoding use bit operations. */

// Curve25519 prime p = 2^255 - 19 and Montgomery curve constant A = 486662 (RFC 9380 §6.7.1).
const FIELD_PRIME = (1n << 255n) - 19n;
const MONTGOMERY_A = 486_662n;
const LEGENDRE_EXPONENT = (FIELD_PRIME - 1n) >> 1n;
const INVERSE_EXPONENT = FIELD_PRIME - 2n;

/** Byte length of an X25519 scalar or Montgomery u-coordinate. */
export const X25519_KEY_BYTES = 32;

function modPrime(value: bigint): bigint {
  const remainder = value % FIELD_PRIME;
  return remainder >= 0n ? remainder : remainder + FIELD_PRIME;
}

function modPow(base: bigint, exponent: bigint): bigint {
  let result = 1n;
  let currentBase = modPrime(base);
  let remaining = exponent;
  while (remaining > 0n) {
    if ((remaining & 1n) === 1n) {
      result = (result * currentBase) % FIELD_PRIME;
    }
    currentBase = (currentBase * currentBase) % FIELD_PRIME;
    remaining >>= 1n;
  }
  return result;
}

function decodeLittleEndian255(bytes: Uint8Array): bigint {
  let value = 0n;
  for (let index = 0; index < X25519_KEY_BYTES; index += 1) {
    let byte = bytes[index] ?? 0;
    if (index === X25519_KEY_BYTES - 1) {
      // Clear bit 255 per RFC 7748 / RFC 9380 so the decoded integer is in [0, 2^255 - 1].
      byte &= 0x7f;
    }
    value |= BigInt(byte) << BigInt(index * 8);
  }
  return modPrime(value);
}

function encodeLittleEndian255(value: bigint): Buffer {
  const output = Buffer.alloc(X25519_KEY_BYTES);
  let remaining = modPrime(value);
  for (let index = 0; index < X25519_KEY_BYTES; index += 1) {
    output[index] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  return output;
}

/**
 * Maps a 32-byte hash to a Curve25519 Montgomery u-coordinate via Elligator 2 (RFC 9380 §6.7.1,
 * with non-square Z = 2).
 */
export function mapToCurve25519(seed: Uint8Array): Uint8Array {
  const element = decodeLittleEndian255(seed);
  // With Z = 2 (non-square mod 2^255 - 19), 1 + 2*r^2 is never 0 mod p.
  const denom = modPrime(1n + 2n * element * element);
  const invDenom = modPow(denom, INVERSE_EXPONENT);
  const candidate = modPrime(-MONTGOMERY_A * invDenom);
  const rhs = modPrime(
    candidate * candidate * candidate + MONTGOMERY_A * candidate * candidate + candidate,
  );
  const legendre = modPow(rhs, LEGENDRE_EXPONENT);
  const coordinate =
    rhs === 0n || legendre === 1n ? candidate : modPrime(-candidate - MONTGOMERY_A);
  return encodeLittleEndian255(coordinate);
}

/** Constant-time check for whether every byte in `bytes` is zero. */
export function isAllZeroBytes(bytes: Uint8Array): boolean {
  let accumulator = 0;
  for (const byte of bytes) {
    accumulator |= byte;
  }
  return accumulator === 0;
}
