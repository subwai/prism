import {
  isViewPreferences,
  requireEntryId,
  requireEntryMenuOptions,
  requireFolderIds,
  requireScreenContents,
  requireString,
  requireViewRange,
  requireViewSpec,
} from '#photos/validate';
import { emptyFilter, type ViewSpec } from '@prism/shared';
import { expect, test } from 'vitest';

const SPEC: ViewSpec = {
  descending: false,
  directoryId: '.',
  filter: emptyFilter(),
  recursive: false,
  search: '',
  show: 'all',
  sort: 'name',
  suggesting: false,
};

test('takes a view the window may open', () => {
  expect(() => requireViewSpec(SPEC)).not.toThrow();
  expect(() =>
    requireViewSpec({ ...SPEC, filter: { ...emptyFilter(), camera: ['Canon EOS R5'] } }),
  ).not.toThrow();
  expect(() =>
    requireViewSpec({ ...SPEC, filter: { ...emptyFilter(), views: ['10000'] }, sort: 'likes' }),
  ).not.toThrow();
});

test.each([
  ['nothing', null],
  ['a sort it does not know', { ...SPEC, sort: 'colour' }],
  ['a missing filter field', { ...SPEC, filter: { camera: [], format: [], lens: [] } }],
  ['a minimum its filter does not offer', { ...SPEC, filter: { ...emptyFilter(), views: ['7'] } }],
  ['a search past its length', { ...SPEC, search: 'x'.repeat(1025) }],
  ['a flag that is not one', { ...SPEC, recursive: 'yes' }],
])('refuses a view with %s', (_problem, spec) => {
  expect(() => requireViewSpec(spec)).toThrow('Invalid view.');
});

test('refuses too many values of one field to filter by', () => {
  const camera = Array.from({ length: 257 }, (_value, index) => `Camera ${index}`);
  expect(() => requireViewSpec({ ...SPEC, filter: { ...emptyFilter(), camera } })).toThrow(
    'Choose at most 256 values to filter by.',
  );
});

test('takes ranges of rows up to the most a call returns', () => {
  expect(() => requireViewRange(3, 0, 1024)).not.toThrow();
  expect(() => requireViewRange(3, 0, 1025)).toThrow('Ask for at most 1024 rows at a time.');
  expect(() => requireViewRange(3, -1, 10)).toThrow('Invalid view.');
  expect(() => requireViewRange(3, 0.5, 10)).toThrow('Invalid view.');
});

test('takes only a nonempty string as an ID', () => {
  expect(() => requireString('Trips/beach.jpg')).not.toThrow();
  for (const value of ['', 5, null, 'x'.repeat(32_769)]) {
    expect(() => requireString(value)).toThrow('Expected a nonempty string.');
  }
});

test('the folders the tree asks about are IDs', () => {
  // Every folder is another call.
  expect(() => Reflect.apply(requireFolderIds, null, [])).toThrow();
  expect(() => requireFolderIds(['.', 'Trips'])).not.toThrow();
  expect(() => requireFolderIds([''])).toThrow('Expected a nonempty string.');
  expect(() => requireFolderIds('Trips')).toThrow();
});

test('what the window has on show is IDs and the rows of its views', () => {
  expect(() =>
    requireScreenContents({
      foldersToRead: ['Trips'],
      shown: ['a.jpg'],
      views: [{ end: 9, start: 0, viewId: 'v' }],
    }),
  ).not.toThrow();
  expect(() => requireScreenContents({ foldersToRead: [], shown: [''], views: [] })).toThrow();
  expect(() =>
    requireScreenContents({
      foldersToRead: [],
      shown: [],
      views: [{ end: 1, start: -1, viewId: 'v' }],
    }),
  ).toThrow('Invalid view.');
  expect(() => requireScreenContents({ shown: [], views: [] })).toThrow('Invalid screen contents.');
});

test('takes IDs of entries inside the library, written as the worker writes them', () => {
  for (const id of ['.', 'photo.jpg', 'Trips/Beach/photo.jpg', 'name..with dots', '..hidden']) {
    expect(() => requireEntryId(id)).not.toThrow();
  }
});

test.each([
  ['the folder above', '..'],
  ['a folder beside the library', '../other'],
  ['a way out partway through', 'Trips/../../other'],
  ['a way round', './photo.jpg'],
  ['an absolute path', '/etc'],
  ['a doubled separator', 'Trips//photo.jpg'],
  ['nothing', ''],
  ['a number', 7],
])('refuses an entry ID that is %s', (_name, id) => {
  expect(() => requireEntryId(id)).toThrow();
});

test('how folders are viewed has a depth', () => {
  const view = { descending: false, mode: 'filmstrip', sort: 'taken' };
  expect(isViewPreferences({ ...view, depth: 'deep' })).toBe(true);
  expect(isViewPreferences(view)).toBe(false);
  expect(isViewPreferences({ ...view, depth: 'sideways' })).toBe(false);
});

test('takes valid options for an entry menu', () => {
  expect(() => requireEntryMenuOptions({ isReadOnly: false })).not.toThrow();
  expect(() =>
    requireEntryMenuOptions({
      isReadOnly: true,
      kind: 'directory',
      position: { left: 12.5, top: 24.75 },
    }),
  ).not.toThrow();
  expect(() =>
    requireEntryMenuOptions({ isReadOnly: false, kind: 'image', position: undefined }),
  ).not.toThrow();
});

test.each([
  ['null', null],
  ['undefined', undefined],
  ['a string', 'options'],
  ['an array', []],
  ['missing isReadOnly', {}],
  ['non-boolean isReadOnly', { isReadOnly: 'no' }],
  ['unknown kind', { isReadOnly: false, kind: 'album' }],
  ['non-string kind', { isReadOnly: false, kind: 42 }],
  ['null position', { isReadOnly: false, position: null }],
  ['non-object position', { isReadOnly: false, position: '10,20' }],
  ['missing top', { isReadOnly: false, position: { left: 10 } }],
  ['non-number coordinate', { isReadOnly: false, position: { left: '10', top: 20 } }],
  ['NaN coordinate', { isReadOnly: false, position: { left: Number.NaN, top: 20 } }],
  [
    'Infinity coordinate',
    { isReadOnly: false, position: { left: 10, top: Number.POSITIVE_INFINITY } },
  ],
])('refuses entry menu options with %s', (_problem, options) => {
  expect(() => requireEntryMenuOptions(options)).toThrow('Invalid entry menu options.');
});
