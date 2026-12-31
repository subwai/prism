/** The files cameras write their sensor's own data to, each maker in formats of its own. */
const RAW_NAME = /\.(?:arw|cr2|cr3|dng|nef|nrw|orf|pef|raf|raw|rw2|srw)$/iu;

/**
 * Whether the photo `name` is a camera RAW file: the sensor's own data, which Chromium and sharp
 * can't decode, so `@prism/photo-engine` renders it. Prism never writes into one.
 */
export function isRaw(name: string): boolean {
  return RAW_NAME.test(name);
}
