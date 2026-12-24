import { byName, describeExif } from '#data/entries';
import type { PhotoEntry } from '@prism/shared';
import { expect, test } from 'vitest';

const entries: PhotoEntry[] = [
  { id: '10', kind: 'image', name: 'Photo 10.jpg', parentId: '.' },
  { id: '2', kind: 'image', name: 'Photo 2.jpg', parentId: '.' },
  { id: 'folder', kind: 'directory', name: 'Trips', parentId: '.' },
  { id: 'clip', kind: 'video', name: 'Photo 3.mp4', parentId: '.' },
];

test('lists sort naturally by name, folders first, leaving the source as it was', () => {
  expect(byName(entries).map((entry) => entry.id)).toEqual(['folder', '2', 'clip', '10']);
  expect(entries.map((entry) => entry.id)).toEqual(['10', '2', 'folder', 'clip']);
});

test('EXIF details read as a camera shows them, leaving out what is unknown', () => {
  expect(
    describeExif({
      aperture: 2.8,
      camera: 'Canon EOS R5',
      exposureSeconds: 0.004,
      focalLength: 50,
      iso: 400,
    }),
  ).toBe('Canon EOS R5 · 50 mm · ƒ/2.8 · 1/250 s · ISO 400');
  expect(describeExif({ exposureSeconds: 2 })).toBe('2 s');
  expect(describeExif({})).toBe('');
});
