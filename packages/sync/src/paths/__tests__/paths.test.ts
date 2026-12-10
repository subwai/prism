import {
  checkWindowsPath,
  checkWindowsSegment,
  detectPathCollision,
  findPathCollisions,
  isWindowsSafePath,
  LIBRARY_ROOT_PATH,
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

describe('collision detection', () => {
  it('detects case-only collisions', () => {
    const collisions = findPathCollisions(['Trips/Beach.jpg', 'Trips/beach.jpg', 'Trips/sun.jpg']);
    expect(collisions).toEqual([
      {
        kind: 'case',
        matchKey: 'trips/beach.jpg',
        paths: ['Trips/Beach.jpg', 'Trips/beach.jpg'],
      },
    ]);
    expect(detectPathCollision('Trips/Beach.jpg', 'Trips/beach.jpg')).toBe('case');
  });

  it('detects Unicode normalization collisions (NFC vs NFD)', () => {
    const nfc = 'Trips/Caf\u00E9.jpg';
    const nfd = 'Trips/Cafe\u0301.jpg';
    expect(nfc).not.toBe(nfd);

    const collisions = findPathCollisions([nfc, nfd]);
    expect(collisions).toEqual([
      {
        kind: 'unicode',
        matchKey: 'trips/caf\u00E9.jpg',
        paths: [nfc, nfd].toSorted(),
      },
    ]);
    expect(detectPathCollision(nfc, nfd)).toBe('unicode');
  });

  it('detects combined case and Unicode collisions', () => {
    const nfcUpper = 'Trips/CAF\u00C9.jpg';
    const nfdLower = 'Trips/cafe\u0301.jpg';
    expect(detectPathCollision(nfcUpper, nfdLower)).toBe('case-and-unicode');
  });

  it('detects colliding parent folder prefixes even when filenames differ', () => {
    const collisions = findPathCollisions(['Photos/a.jpg', 'photos/b.jpg']);
    expect(collisions).toEqual([
      {
        kind: 'case',
        matchKey: 'photos',
        paths: ['Photos', 'photos'],
      },
    ]);
    expect(detectPathCollision('Photos/a.jpg', 'photos/b.jpg')).toBe('case');
  });

  it('returns no collision for identical paths or distinct names', () => {
    expect(findPathCollisions(['Trips/a.jpg', 'Trips/a.jpg', 'Trips/b.jpg'])).toEqual([]);
    expect(detectPathCollision('Trips/a.jpg', 'Trips/a.jpg')).toBeNull();
    expect(detectPathCollision('Trips/a.jpg', 'Trips/b.jpg')).toBeNull();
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
    expect(checkWindowsPath('2025/photo:1.jpg')).toMatchObject([
      { kind: 'illegal-character', segment: 'photo:1.jpg' },
    ]);
    expect(checkWindowsPath('2025/what?.jpg')).toMatchObject([
      { kind: 'illegal-character', segment: 'what?.jpg' },
    ]);
    expect(checkWindowsPath('2025/a<b|c>d.jpg')).toMatchObject([
      { kind: 'illegal-character', segment: 'a<b|c>d.jpg' },
    ]);
    expect(checkWindowsPath(String.raw`2025/back\slash.jpg`)).toMatchObject([
      { kind: 'illegal-character', segment: String.raw`back\slash.jpg` },
    ]);
    expect(checkWindowsPath('2025/line\nbreak.jpg')).toMatchObject([
      { kind: 'control-character', segment: 'line\nbreak.jpg' },
    ]);
    expect(checkWindowsPath('2025/trailing./photo.jpg')).toMatchObject([
      { kind: 'trailing-dot-or-space', segment: 'trailing.' },
    ]);
    expect(checkWindowsPath('2025/trailing ')).toMatchObject([
      { kind: 'trailing-dot-or-space', segment: 'trailing ' },
    ]);
  });

  it('accepts normal cross-platform library paths', () => {
    expect(isWindowsSafePath('2025/Summer Trip/IMG_0412.jpg')).toBe(true);
    expect(isWindowsSafePath('.')).toBe(true);
    expect(isWindowsSafePath('2025/CON/photo.jpg')).toBe(false);
  });
});
