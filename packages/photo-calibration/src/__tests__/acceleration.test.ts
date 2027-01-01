import { readCommandLine } from '#read-command-line';
import { writeContactSheet } from '#report/contact-sheet';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

test.each([
  { acceleration: 'auto', words: ['photos'] },
  { acceleration: 'cpu', words: ['photos', '--cpu'] },
  { acceleration: 'gpu', words: ['--gpu', 'photos'] },
])('runs the edits with $acceleration for $words', ({ acceleration, words }) => {
  expect(readCommandLine(words)).toEqual({ acceleration, folder: 'photos' });
});

test('refuses both at once', () => {
  expect(() => readCommandLine(['photos', '--cpu', '--gpu'])).toThrow('not both');
});

test('reads where the report goes, and falls back to the default folder', () => {
  expect(readCommandLine(['--out', 'report'], 'photos')).toEqual({
    acceleration: 'auto',
    folder: 'photos',
    out: 'report',
  });
  expect(() => readCommandLine([])).toThrow('Usage');
});

test('the page says what ran the edits', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'prism-calibration-'));
  try {
    const report = await writeContactSheet(folder, [], 'gpu');
    await expect(readFile(report, 'utf8')).resolves.toContain('on the graphics card (--gpu)');
  } finally {
    await rm(folder, { recursive: true });
  }
});
