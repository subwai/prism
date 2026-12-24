import { formatBytes } from '#format-bytes';
import { expect, test } from 'vitest';

test('writes a size in the largest unit it fills, with a decimal below 100', () => {
  expect(formatBytes(999)).toBe('999 B');
  expect(formatBytes(1000)).toBe('1.0 KB');
  expect(formatBytes(48_600_000)).toBe('48.6 MB');
  expect(formatBytes(512_400_000_000)).toBe('512 GB');
  expect(formatBytes(18_100_000_000_000)).toBe('18.1 TB');
});

test('writes nothing, and what isn’t a size, as 0 B', () => {
  expect(formatBytes(0)).toBe('0 B');
  expect(formatBytes(-1)).toBe('0 B');
  expect(formatBytes(Number.NaN)).toBe('0 B');
});
