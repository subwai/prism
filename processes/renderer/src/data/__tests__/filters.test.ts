import { filtersAnything, photoFilter } from '#data/filters';
import { needsExif } from '@prism/shared';
import { expect, test } from 'vitest';

const filterOf = (search: string) => photoFilter(new URLSearchParams(search));

test('filters come from the URL, each field from its repeated parameter', () => {
  // A rating or minimum it does not know, such as `3` or `7`, is left out.
  expect(
    filterOf('camera=Canon&tag=Beach&tag=Family&rating=min3&rating=3&views=10000&views=7'),
  ).toEqual({
    approval: [],
    camera: ['Canon'],
    format: [],
    lens: [],
    likes: [],
    likesPerView: [],
    rating: ['min3'],
    tag: ['Beach', 'Family'],
    views: ['10000'],
  });
  expect(filtersAnything(filterOf('sort=size'))).toBe(false);
  expect(filtersAnything(filterOf('lens=RF'))).toBe(true);
});

test('only filters by what EXIF says need photos’ details', () => {
  expect(needsExif(filterOf('camera=Canon'))).toBe(true);
  // A site's counts are read with the details.
  expect(needsExif(filterOf('likesPerView=0.05'))).toBe(true);
  // Whether an entry is a photo or a video needs no details read.
  expect(needsExif(filterOf('format=Video'))).toBe(false);
});
