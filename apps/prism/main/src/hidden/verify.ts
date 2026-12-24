import { type CodeAttemptLimiter, verifyPresetCode } from '#hidden/code-hash';
import type { StoredHiddenConfig } from '#hidden/store';
import type { SystemAuthenticator } from '#hidden/system-auth';

/** Result of checking credentials against the currently active unlock method. */
export type VerificationResult =
  | { kind: 'verified' }
  | { kind: 'cancelled' }
  | { kind: 'failed'; error: string; retryAfterMs?: number };

/** Parameters for verifying against the active unlock method. */
export interface VerifyOptions {
  auth: SystemAuthenticator;
  code?: string;
  config: StoredHiddenConfig;
  limiter: CodeAttemptLimiter;
  now: () => number;
  reason: string;
}

/**
 * Verifies the user against the currently active unlock method: native OS authentication when
 * `config.method === 'system'`, or the rate-limited `scrypt` code hash when `'code'`.
 */
export async function verifyUnlockMethod({
  auth,
  code,
  config,
  limiter,
  now,
  reason,
}: VerifyOptions): Promise<VerificationResult> {
  if (config.method === 'system') {
    if (!auth.isAvailable()) {
      return {
        error: 'System authentication is not available on this computer.',
        kind: 'failed',
      };
    }
    const outcome = await auth.authenticate(reason);
    if (outcome.authenticated) {
      return { kind: 'verified' };
    }
    if (outcome.cancelled) {
      return { kind: 'cancelled' };
    }
    return { error: outcome.error ?? 'Authentication failed.', kind: 'failed' };
  }

  if (!config.codeHash) {
    return { error: 'No preset code is set yet.', kind: 'failed' };
  }
  const timestamp = now();
  const waitMs = limiter.retryAfterMs(timestamp);
  if (waitMs > 0) {
    const seconds = Math.ceil(waitMs / 1000);
    return {
      error: `Too many incorrect attempts. Try again in ${seconds}s.`,
      kind: 'failed',
      retryAfterMs: waitMs,
    };
  }
  if (!code || !(await verifyPresetCode(code, config.codeHash))) {
    const retryAfterMs = limiter.recordFailure(timestamp);
    return {
      error: 'Incorrect code.',
      kind: 'failed',
      ...(retryAfterMs > 0 ? { retryAfterMs } : {}),
    };
  }
  limiter.reset();
  return { kind: 'verified' };
}
