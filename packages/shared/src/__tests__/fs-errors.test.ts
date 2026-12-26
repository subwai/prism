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
import { expect, test } from 'vitest';

const errno = (code: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`failed with ${code}`), { code });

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

const OFFLINE_CODES = [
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
];

test('errorCodeOf reads string codes and returns undefined for non-errno inputs', () => {
  expect(errorCodeOf(errno('ENOENT'))).toBe('ENOENT');
  expect(errorCodeOf({ code: 'EBUSY' })).toBe('EBUSY');
  for (const value of NON_ERROR_VALUES) {
    expect(errorCodeOf(value)).toBeUndefined();
  }
});

test.each([
  ['isNotFound', isNotFound, ['ENOENT'], 'ENOTDIR'],
  ['isNotFoundOrNotAFolder', isNotFoundOrNotAFolder, ['ENOENT', 'ENOTDIR'], 'EACCES'],
  ['isOfflineError', isOfflineError, OFFLINE_CODES, 'ENOENT'],
  ['isNameTaken', isNameTaken, ['EEXIST', 'ENOTEMPTY'], 'ENOENT'],
  ['isReadOnly', isReadOnly, ['EROFS'], 'EACCES'],
  ['isNotAllowed', isNotAllowed, ['EACCES', 'EPERM'], 'EROFS'],
  ['isBusy', isBusy, ['EBUSY'], 'EAGAIN'],
] as const)('%s matches its codes and ignores non-errno inputs', (_name, fn, matching, other) => {
  for (const value of NON_ERROR_VALUES) {
    expect(fn(value)).toBe(false);
  }
  for (const code of matching) {
    expect(fn(errno(code))).toBe(true);
  }
  expect(fn(errno(other))).toBe(false);
});
