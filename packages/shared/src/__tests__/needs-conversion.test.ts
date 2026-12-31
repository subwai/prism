import { needsConversion } from '#needs-conversion';
import { isRaw } from '#raw';
import { expect, test } from 'vitest';

test('knows RAW photos by their extension, whatever its case', () => {
  const extensions = 'cr3 cr2 nef nrw dng arw raf orf rw2 pef srw raw'.split(' ');
  for (const extension of extensions) {
    expect(isRaw(`IMG_1.${extension}`)).toBe(true);
    expect(isRaw(`IMG_1.${extension.toUpperCase()}`)).toBe(true);
  }
  expect(['IMG_1.jpg', 'IMG_1.CR3.xmp', 'cr3', 'raw.png'].filter((name) => isRaw(name))).toEqual(
    [],
  );
});

test('converts what the window can’t decode, and edited photos whose edits Prism can show', () => {
  expect(['a.heic', 'a.TIF', 'a.cr3'].every((name) => needsConversion(name))).toBe(true);
  expect(['a.jpg', 'a.png', 'a.webp'].some((name) => needsConversion(name, null))).toBe(false);
  expect(['a.jpg', 'a.JPEG', 'a.png'].every((name) => needsConversion(name, 'abc123'))).toBe(true);
  expect(['a.webp', 'a.gif', 'a.mp4'].some((name) => needsConversion(name, 'abc123'))).toBe(false);
});
