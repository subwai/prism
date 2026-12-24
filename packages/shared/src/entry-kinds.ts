import type { PhotoEntry } from '#photos';

/** What an entry can be: a folder, a photo, a video, or another file. */
const ENTRY_KINDS: readonly PhotoEntry['kind'][] = ['directory', 'image', 'video', 'file'];

/** Whether `value` is the kind of an entry, as a form sends one. */
export function isEntryKind(value: unknown): value is PhotoEntry['kind'] {
  return ENTRY_KINDS.some((kind) => kind === value);
}

/** Whether `entry` is a photo or a video, which the viewer shows and a slideshow steps through. */
export function isPhotoOrVideo(entry: Pick<PhotoEntry, 'kind'>): boolean {
  return entry.kind === 'image' || entry.kind === 'video';
}
