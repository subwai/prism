import { renamedSidecarName } from '#sidecars/renamed-sidecar-name';
import { expect, test } from 'vitest';

test.each([
  ['IMG_0001.CR3', 'IMG_0001.xmp', 'Sunset.CR3', 'Sunset.xmp'],
  ['IMG_0001.CR3', 'IMG_0001.CR3.xmp', 'Sunset.CR3', 'Sunset.CR3.xmp'],
  ['IMG_0001.CR3', 'img_0001.cr3.XMP', 'Sunset.CR3', 'Sunset.CR3.XMP'],
  ['a.b.jpg', 'a.b.xmp', 'c.d.jpg', 'c.d.xmp'],
])('beside %s, %s becomes, for %s, %s', (photoName, sidecarName, newPhotoName, expected) => {
  expect(renamedSidecarName({ newPhotoName, photoName, sidecarName })).toBe(expected);
});
