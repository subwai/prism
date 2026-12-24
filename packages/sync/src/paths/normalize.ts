/** The canonical representation of the library's own root folder. */
export const LIBRARY_ROOT_PATH = '.';

/** Why a candidate library-relative path could not be normalized. */
export type PathValidationReason =
  | 'empty'
  | 'nul-byte'
  | 'absolute'
  | 'trailing-slash'
  | 'empty-segment'
  | 'dot-segment'
  | 'parent-traversal';

/**
 * A validated library-relative path.
 *
 * Normalized paths and match keys are only for cross-platform matching and collision checks; notes
 * and file operations keep `exact` so the host addresses the file's original bytes on disk.
 */
export interface NormalizedLibraryPath {
  /** Original input string, preserved verbatim for notes and file operations. */
  exact: string;
  /** NFC-normalized path using POSIX `/` separators. */
  normalized: string;
  /** Case-folded NFC path used to detect case and Unicode collisions. */
  matchKey: string;
  /** Normalized path segments, empty for the library root `.`. */
  segments: readonly string[];
}

export type NormalizePathResult =
  | { kind: 'valid'; value: NormalizedLibraryPath }
  | { kind: 'invalid'; message: string; reason: PathValidationReason };

export interface NormalizePathOptions {
  /** Whether `.` is accepted as the library root itself. Defaults to `false`. */
  allowRoot?: boolean;
}

const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:/u;

function invalid(reason: PathValidationReason, message: string): NormalizePathResult {
  return { kind: 'invalid', message, reason };
}

/**
 * Validates and normalizes a library-relative path once: NFC Unicode normalization and POSIX `/`
 * separators, rejecting absolute paths, leading/trailing slashes, empty segments, `.` / `..`, and
 * NUL bytes.
 */
export function normalizeLibraryPath(
  rawPath: string,
  options: NormalizePathOptions = {},
): NormalizePathResult {
  if (rawPath.length === 0) {
    return invalid('empty', 'Library path must not be empty.');
  }
  if (rawPath.includes('\0')) {
    return invalid('nul-byte', 'Library path must not contain NUL bytes.');
  }
  if (rawPath === LIBRARY_ROOT_PATH) {
    if (options.allowRoot) {
      return {
        kind: 'valid',
        value: {
          exact: rawPath,
          matchKey: LIBRARY_ROOT_PATH,
          normalized: LIBRARY_ROOT_PATH,
          segments: [],
        },
      };
    }
    return invalid('dot-segment', 'Library path must not be "." unless root is allowed.');
  }
  if (rawPath.startsWith('/') || rawPath.startsWith('\\') || WINDOWS_DRIVE_PREFIX.test(rawPath)) {
    return invalid('absolute', 'Library path must be relative, with no leading slash or drive.');
  }
  if (rawPath.endsWith('/') || rawPath.endsWith('\\')) {
    return invalid('trailing-slash', 'Library path must not end with a slash.');
  }

  const rawSegments = rawPath.split(/[\\/]/u);
  const normalizedSegments: string[] = [];
  for (const segment of rawSegments) {
    if (segment.length === 0) {
      return invalid('empty-segment', 'Library path must not contain empty segments.');
    }
    if (segment === '.') {
      return invalid('dot-segment', 'Library path must not contain "." segments.');
    }
    if (segment === '..') {
      return invalid('parent-traversal', 'Library path must not contain ".." segments.');
    }
    normalizedSegments.push(segment.normalize('NFC'));
  }

  const normalized = normalizedSegments.join('/');
  return {
    kind: 'valid',
    value: {
      exact: rawPath,
      // Locale-independent lowercase matches NTFS and case-insensitive APFS folding without
      // locale quirks such as Turkish dotted/dotless I.
      matchKey: normalized.toLowerCase(),
      normalized,
      segments: normalizedSegments,
    },
  };
}

/**
 * Validates and normalizes a library-relative path, throwing an `Error` if it is invalid.
 */
export function requireLibraryPath(
  rawPath: string,
  options?: NormalizePathOptions,
): NormalizedLibraryPath {
  const result = normalizeLibraryPath(rawPath, options);
  switch (result.kind) {
    case 'valid': {
      return result.value;
    }
    case 'invalid': {
      throw new Error(result.message);
    }
    // No default
  }
}

/** The form two names are compared in, as disks do: one Unicode form, and case set aside. */
export function matchKeyOf(name: string): string {
  const parsed = normalizeLibraryPath(name);
  return parsed.kind === 'valid' ? parsed.value.matchKey : name.toLowerCase();
}
