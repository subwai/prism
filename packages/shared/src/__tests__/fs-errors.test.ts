import {
  errorCodeOf,
  isBusy,
  isNameTaken,
  isNotAllowed,
  isNotFound,
  isNotFoundOrNotAFolder,
  isOfflineError,
  isReadOnly,
} from '#fs-errors';
import { describe, expect, test } from 'vitest';

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`failed with ${code}`), { code });
}

const NON_ERROR_VALUES: unknown[] = [
  null,
  undefined,
  'ENOENT',
  0,
  404,
  false,
  true,
  Symbol('err'),
  {},
  { code: 123 },
  { code: null },
  new Error('no code'),
];

const ALL_PREDICATES = [
  ['isNotFoundOrNotAFolder', isNotFoundOrNotAFolder],
  ['isOfflineError', isOfflineError],
  ['isNotFound', isNotFound],
  ['isNameTaken', isNameTaken],
  ['isReadOnly', isReadOnly],
  ['isNotAllowed', isNotAllowed],
  ['isBusy', isBusy],
] as const;

describe('errorCodeOf', () => {
  test('returns the string error code from ErrnoException and plain objects', () => {
    expect(errorCodeOf(errno('ENOENT'))).toBe('ENOENT');
    expect(errorCodeOf({ code: 'EBUSY' })).toBe('EBUSY');
  });

  test('returns undefined for null, undefined, primitives, and objects without a string code', () => {
    for (const value of NON_ERROR_VALUES) {
      expect(errorCodeOf(value)).toBeUndefined();
    }
  });
});

describe('fs-errors predicates', () => {
  test.each(ALL_PREDICATES)(
    '%s returns false without throwing on non-errno inputs',
    (_name, fn) => {
      for (const value of NON_ERROR_VALUES) {
        expect(fn(value)).toBe(false);
      }
    },
  );

  test('matches expected POSIX and Node error codes', () => {
    expect(isNotFound(errno('ENOENT'))).toBe(true);
    expect(isNotFound(errno('ENOTDIR'))).toBe(false);

    expect(isNotFoundOrNotAFolder(errno('ENOENT'))).toBe(true);
    expect(isNotFoundOrNotAFolder(errno('ENOTDIR'))).toBe(true);
    expect(isNotFoundOrNotAFolder(errno('EACCES'))).toBe(false);

    for (const code of [
      'ECONNABORTED',
      'ECONNRESET',
      'EHOSTDOWN',
      'EHOSTUNREACH',
      'EIO',
      'ENETDOWN',
      'ENETUNREACH',
      'ENOTCONN',
      'ENXIO',
      'ESTALE',
      'ETIMEDOUT',
    ]) {
      expect(isOfflineError(errno(code))).toBe(true);
    }
    expect(isOfflineError(errno('ENOENT'))).toBe(false);

    expect(isNameTaken(errno('EEXIST'))).toBe(true);
    expect(isNameTaken(errno('ENOTEMPTY'))).toBe(true);
    expect(isNameTaken(errno('ENOENT'))).toBe(false);

    expect(isReadOnly(errno('EROFS'))).toBe(true);
    expect(isReadOnly(errno('EACCES'))).toBe(false);

    expect(isNotAllowed(errno('EACCES'))).toBe(true);
    expect(isNotAllowed(errno('EPERM'))).toBe(true);
    expect(isNotAllowed(errno('EROFS'))).toBe(false);

    expect(isBusy(errno('EBUSY'))).toBe(true);
    expect(isBusy(errno('EAGAIN'))).toBe(false);
  });
});
