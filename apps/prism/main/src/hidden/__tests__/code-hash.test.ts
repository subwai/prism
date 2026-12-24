import {
  CodeAttemptLimiter,
  hashPresetCode,
  validatePresetCode,
  verifyPresetCode,
} from '#hidden/code-hash';
import { describe, expect, test } from 'vitest';

describe('preset code hashing and validation', () => {
  test('validates code length bounds', () => {
    expect(validatePresetCode('')).not.toBeNull();
    expect(validatePresetCode('123')).not.toBeNull();
    expect(validatePresetCode('1234')).toBeNull();
    expect(validatePresetCode('a'.repeat(129))).not.toBeNull();
  });

  test('hashes with unique salts and verifies matching codes only', async () => {
    const first = await hashPresetCode('2468');
    const second = await hashPresetCode('2468');
    expect(first.salt).not.toBe(second.salt);
    expect(first.hash).not.toBe(second.hash);
    expect(await verifyPresetCode('2468', first)).toBe(true);
    expect(await verifyPresetCode('2469', first)).toBe(false);
    expect(await verifyPresetCode('', first)).toBe(false);
  });

  test('rate limits repeated failures and resets on success', () => {
    const limiter = new CodeAttemptLimiter();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(limiter.recordFailure(1000)).toBe(0);
    }
    expect(limiter.recordFailure(1000)).toBe(1000);
    expect(limiter.retryAfterMs(1500)).toBe(500);
    expect(limiter.retryAfterMs(2000)).toBe(0);
    expect(limiter.recordFailure(2000)).toBe(2000);
    limiter.reset();
    expect(limiter.retryAfterMs(2000)).toBe(0);
    expect(limiter.recordFailure(2000)).toBe(0);
  });
});
