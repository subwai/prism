import { formatShortFingerprint } from '#hosts';
import { describe, expect, test } from 'vitest';

describe('formatShortFingerprint', () => {
  test('keeps the first and last 8 hex digits of a long key fingerprint', () => {
    expect(formatShortFingerprint('sha256:0123456789abcdef0123456789abcdef')).toBe(
      '01234567…89abcdef',
    );
  });

  test('leaves a short fingerprint whole', () => {
    expect(formatShortFingerprint('sha256:0123abcd')).toBe('sha256:0123abcd');
  });
});
