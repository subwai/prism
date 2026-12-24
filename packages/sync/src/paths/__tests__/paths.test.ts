import {
  checkWindowsSegment,
  LIBRARY_ROOT_PATH,
  matchKeyOf,
  normalizeLibraryPath,
  requireLibraryPath,
} from '#paths';
import { describe, expect, it } from 'vitest';

describe('normalizeLibraryPath', () => {
  it('normalizes Windows separators and NFD Unicode into NFC POSIX paths while keeping exact input', () => {
    const nfdInput = `${String.raw`2025\Cafe`}\u0301${String.raw`\IMG_0001.jpg`}`;
    const result = normalizeLibraryPath(nfdInput);

    expect(result.kind).toBe('valid');
    if (result.kind !== 'valid') {
      return;
    }
    expect(result.value.exact).toBe(nfdInput);
    expect(result.value.normalized).toBe('2025/Caf\u00E9/IMG_0001.jpg');
    expect(result.value.matchKey).toBe('2025/caf\u00E9/img_0001.jpg');
    expect(result.value.segments).toEqual(['2025', 'Caf\u00E9', 'IMG_0001.jpg']);
  });

  it('rejects absolute paths, drive letters, leading/trailing slashes, traversal, dot segments, empty segments, and NUL bytes', () => {
    expect(normalizeLibraryPath('')).toMatchObject({ kind: 'invalid', reason: 'empty' });
    expect(normalizeLibraryPath('a/b\0c.jpg')).toMatchObject({
      kind: 'invalid',
      reason: 'nul-byte',
    });
    expect(normalizeLibraryPath('/photos/a.jpg')).toMatchObject({
      kind: 'invalid',
      reason: 'absolute',
    });
    expect(normalizeLibraryPath(String.raw`\photos\a.jpg`)).toMatchObject({
      kind: 'invalid',
      reason: 'absolute',
    });
    expect(normalizeLibraryPath(String.raw`\\server\share\a.jpg`)).toMatchObject({
      kind: 'invalid',
      reason: 'absolute',
    });
    expect(normalizeLibraryPath('C:/photos/a.jpg')).toMatchObject({
      kind: 'invalid',
      reason: 'absolute',
    });
    expect(normalizeLibraryPath('photos/')).toMatchObject({
      kind: 'invalid',
      reason: 'trailing-slash',
    });
    expect(normalizeLibraryPath('photos\\')).toMatchObject({
      kind: 'invalid',
      reason: 'trailing-slash',
    });
    expect(normalizeLibraryPath('photos//a.jpg')).toMatchObject({
      kind: 'invalid',
      reason: 'empty-segment',
    });
    expect(normalizeLibraryPath('photos/./a.jpg')).toMatchObject({
      kind: 'invalid',
      reason: 'dot-segment',
    });
    expect(normalizeLibraryPath('photos/../secret.jpg')).toMatchObject({
      kind: 'invalid',
      reason: 'parent-traversal',
    });
    expect(normalizeLibraryPath('..')).toMatchObject({
      kind: 'invalid',
      reason: 'parent-traversal',
    });
    expect(normalizeLibraryPath('.')).toMatchObject({
      kind: 'invalid',
      reason: 'dot-segment',
    });
  });

  it('accepts "." only when allowRoot is enabled', () => {
    const root = requireLibraryPath(LIBRARY_ROOT_PATH, { allowRoot: true });
    expect(root).toEqual({
      exact: '.',
      matchKey: '.',
      normalized: '.',
      segments: [],
    });
    expect(() => requireLibraryPath('..')).toThrow(/must not contain "\.\."/u);
  });
});

describe('names compared as disks do', () => {
  it('sets the Unicode form and case aside', () => {
    expect(matchKeyOf('CAF\u00C9.jpg')).toBe(matchKeyOf('cafe\u0301.jpg'));
    expect(matchKeyOf('Beach.jpg')).not.toBe(matchKeyOf('Beach 2.jpg'));
  });
});

describe('Windows filename compatibility checks', () => {
  it('flags reserved device names with or without extensions or trailing spaces', () => {
    for (const name of [
      'CON',
      'prn.txt',
      'Aux.jpg',
      'nul.tar.gz',
      'COM1',
      'com9.png',
      'LPT1.heic',
      'lpt9',
      'CON .jpg',
    ]) {
      const issues = checkWindowsSegment(name);
      expect(issues.some((issue) => issue.kind === 'reserved-name')).toBe(true);
    }

    // Names that merely start with or extend a reserved prefix are fine on Windows.
    expect(checkWindowsSegment('CONSOLE.jpg')).toEqual([]);
    expect(checkWindowsSegment('COM10.jpg')).toEqual([]);
    expect(checkWindowsSegment('LPT0.jpg')).toEqual([]);
  });

  it('flags illegal characters, control characters, and trailing dots or spaces', () => {
    expect(checkWindowsSegment('photo:1.jpg')).toMatchObject([
      { kind: 'illegal-character', segment: 'photo:1.jpg' },
    ]);
    expect(checkWindowsSegment('what?.jpg')).toMatchObject([
      { kind: 'illegal-character', segment: 'what?.jpg' },
    ]);
    expect(checkWindowsSegment('a<b|c>d.jpg')).toMatchObject([
      { kind: 'illegal-character', segment: 'a<b|c>d.jpg' },
    ]);
    expect(checkWindowsSegment(String.raw`back\slash.jpg`)).toMatchObject([
      { kind: 'illegal-character', segment: String.raw`back\slash.jpg` },
    ]);
    expect(checkWindowsSegment('line\nbreak.jpg')).toMatchObject([
      { kind: 'control-character', segment: 'line\nbreak.jpg' },
    ]);
    expect(checkWindowsSegment('trailing.')).toMatchObject([
      { kind: 'trailing-dot-or-space', segment: 'trailing.' },
    ]);
    expect(checkWindowsSegment('trailing ')).toMatchObject([
      { kind: 'trailing-dot-or-space', segment: 'trailing ' },
    ]);
  });

  it('accepts a normal name', () => {
    expect(checkWindowsSegment('Summer Trip 0412.jpg')).toEqual([]);
  });
});
