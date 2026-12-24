import { MAX_HIDDEN_CODE_LENGTH, MIN_HIDDEN_CODE_LENGTH } from '@prism/shared';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const SALT_BYTES = 16;
const KEY_BYTES = 32;
const SCRYPT_COST = 16_384;
const SCRYPT_BLOCK_SIZE = 8;
const SCRYPT_PARALLELIZATION = 1;

/** Number of wrong attempts allowed before rate-limiting kicks in. */
const FREE_ATTEMPTS = 5;
/** Escalating cooldowns (in ms) after `FREE_ATTEMPTS` consecutive wrong codes. */
const COOLDOWN_STEPS_MS = [1000, 2000, 5000, 10_000, 30_000] as const;

/** Salted scrypt hash of a preset unlock code, stored in `hidden-lock-config.json`. */
export interface StoredCodeHash {
  blockSize: number;
  cost: number;
  hash: string;
  parallelization: number;
  salt: string;
}

/** Validates a preset code before hashing, returning an error message or `null` when valid. */
export function validatePresetCode(code: string): string | null {
  if (code.length < MIN_HIDDEN_CODE_LENGTH) {
    return `Enter a code of at least ${MIN_HIDDEN_CODE_LENGTH} characters.`;
  }
  if (code.length > MAX_HIDDEN_CODE_LENGTH) {
    return `Enter a code of at most ${MAX_HIDDEN_CODE_LENGTH} characters.`;
  }
  return null;
}

function deriveKey(
  code: string,
  salt: Buffer,
  params: { blockSize: number; cost: number; parallelization: number },
) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(code, salt, KEY_BYTES, params, (error, derivedKey) => {
      if (error) {
        reject(error);
      } else {
        resolve(derivedKey);
      }
    });
  });
}

/** Hashes `code` with a fresh random salt using Node's built-in `scrypt`. */
export async function hashPresetCode(code: string): Promise<StoredCodeHash> {
  const salt = randomBytes(SALT_BYTES);
  const derived = await deriveKey(code, salt, {
    blockSize: SCRYPT_BLOCK_SIZE,
    cost: SCRYPT_COST,
    parallelization: SCRYPT_PARALLELIZATION,
  });
  return {
    blockSize: SCRYPT_BLOCK_SIZE,
    cost: SCRYPT_COST,
    hash: derived.toString('hex'),
    parallelization: SCRYPT_PARALLELIZATION,
    salt: salt.toString('hex'),
  };
}

/** Verifies `code` against `stored` using constant-time comparison. */
export async function verifyPresetCode(code: string, stored: StoredCodeHash): Promise<boolean> {
  const salt = Buffer.from(stored.salt, 'hex');
  const expected = Buffer.from(stored.hash, 'hex');
  const derived = await deriveKey(code, salt, {
    blockSize: stored.blockSize,
    cost: stored.cost,
    parallelization: stored.parallelization,
  });
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

/**
 * In-memory backoff for wrong preset-code attempts so brute-forcing a short PIN is slowed down.
 * Resets immediately once a valid code is entered.
 */
export class CodeAttemptLimiter {
  #failures = 0;
  #blockedUntilMs = 0;

  /** Milliseconds remaining before the next attempt is allowed, or `0` if allowed now. */
  retryAfterMs(nowMs: number): number {
    return Math.max(0, this.#blockedUntilMs - nowMs);
  }

  /** Records a failed code attempt and returns any cooldown now in effect. */
  recordFailure(nowMs: number): number {
    this.#failures += 1;
    if (this.#failures <= FREE_ATTEMPTS) {
      return 0;
    }
    const stepIndex = Math.min(this.#failures - FREE_ATTEMPTS - 1, COOLDOWN_STEPS_MS.length - 1);
    const delayMs = COOLDOWN_STEPS_MS[stepIndex] ?? 30_000;
    this.#blockedUntilMs = nowMs + delayMs;
    return delayMs;
  }

  /** Clears failure history after a successful verification. */
  reset(): void {
    this.#failures = 0;
    this.#blockedUntilMs = 0;
  }
}
