import { emptyFilter, type PhotoFilter, readsDetails } from '#views';
import { expect, test } from 'vitest';

/** A view's sort, filters and search: by name, unfiltered, with no search, unless overridden. */
function spec(
  overrides: {
    sort?: 'name' | 'modified' | 'taken';
    filter?: Partial<PhotoFilter>;
    search?: string;
  } = {},
) {
  return {
    filter: { ...emptyFilter(), ...overrides.filter },
    search: overrides.search ?? '',
    sort: overrides.sort ?? 'name',
  };
}

test("views read photos' details to sort by date taken, filter by them, or search their tags", () => {
  expect(readsDetails(spec())).toBe(false);
  expect(readsDetails(spec({ sort: 'modified' }))).toBe(false);
  expect(readsDetails(spec({ filter: { format: ['Photo'] } }))).toBe(false);
  expect(readsDetails(spec({ search: '  ' }))).toBe(false);

  expect(readsDetails(spec({ sort: 'taken' }))).toBe(true);
  expect(readsDetails(spec({ filter: { camera: ['Canon EOS R5'] } }))).toBe(true);
  expect(readsDetails(spec({ filter: { rating: ['min3'] } }))).toBe(true);
  expect(readsDetails(spec({ search: 'beach' }))).toBe(true);
});
