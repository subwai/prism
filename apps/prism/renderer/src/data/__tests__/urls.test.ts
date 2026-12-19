import { folderURL, viewDepth, viewSpec } from '#data/urls';
import { MAX_SEARCH_LENGTH } from '@prism/shared';
import { describe, expect, test } from 'vitest';

/** What a view of `Trips` in `mode` shows, with `query` as the URL's search. */
function shown(mode: 'grid' | 'filmstrip' | 'reader', query = '') {
  const { recursive, show } = viewSpec(new URLSearchParams(query), mode, 'Trips');
  return { recursive, show };
}

describe('a view', () => {
  test("shows the folder's own entries unless the URL says to look deep", () => {
    expect(viewDepth(new URLSearchParams(''))).toBe('direct');
    expect(viewDepth(new URLSearchParams('depth=deep'))).toBe('deep');
    expect(viewDepth(new URLSearchParams('depth=sideways'))).toBe('direct');
  });

  test("cuts a search longer than the main process takes, so the view doesn't fail", () => {
    const pasted = 'x'.repeat(MAX_SEARCH_LENGTH + 500);
    const params = new URLSearchParams([['q', pasted]]);
    expect(viewSpec(params, 'grid', 'Trips').search).toBe(pasted.slice(0, MAX_SEARCH_LENGTH));
    expect(viewSpec(new URLSearchParams('q=Beach'), 'grid', 'Trips').search).toBe('Beach');
  });

  test('looks only at its folder, whatever its mode, until made deep', () => {
    expect(shown('grid')).toEqual({ recursive: false, show: 'all' });
    expect(shown('filmstrip')).toEqual({ recursive: false, show: 'media' });
    expect(shown('reader')).toEqual({ recursive: false, show: 'images' });
  });

  test('made deep, takes in everything inside, and the grid shows no folders', () => {
    expect(shown('grid', 'depth=deep')).toEqual({ recursive: true, show: 'media' });
    expect(shown('filmstrip', 'depth=deep')).toEqual({ recursive: true, show: 'media' });
    expect(shown('reader', 'depth=deep')).toEqual({ recursive: true, show: 'images' });
  });

  test('keeps its depth, as it keeps its sort, going to another folder or view', () => {
    const next = new URL(
      folderURL('reader', 'Trips/Beach', 'folder=Trips&depth=deep&sort=taken&q=sea&preview=a.jpg'),
      'app://app',
    );
    expect(next.pathname).toBe('/library/reader');
    expect(Object.fromEntries(next.searchParams)).toEqual({
      depth: 'deep',
      folder: 'Trips/Beach',
      sort: 'taken',
    });
  });
});
