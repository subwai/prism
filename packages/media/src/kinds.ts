import type { Dirent } from 'node:fs';
import path from 'node:path';

/**
 * A file type the library shows: as what, served as which media type, and from whose still images.
 */
interface Format {
  kind: 'image' | 'video';
  type: string;
  /** A video Quick Look and the Windows shell render still images of; for the rest they return a
      generic file icon, which would pass for a thumbnail. */
  systemStill?: boolean;
}

const image = (type: string): Format => ({ kind: 'image', type });
const video = (type: string, systemStill = false): Format => ({ kind: 'video', systemStill, type });
// Videos are the formats Chromium plays, so the viewer can show every one the library lists.
// Ogg video is left out: it is almost always Theora, which Chromium no longer decodes.
const FORMATS = new Map<string, Format>([
  ['.avif', image('image/avif')],
  ['.gif', image('image/gif')],
  // HEIF and TIFF are shown converted, as Chromium decodes neither; see `needsConversion`.
  ['.heic', image('image/heic')],
  ['.heif', image('image/heif')],
  ['.jpeg', image('image/jpeg')],
  ['.jpg', image('image/jpeg')],
  ['.png', image('image/png')],
  ['.tif', image('image/tiff')],
  ['.tiff', image('image/tiff')],
  ['.webp', image('image/webp')],
  // RAW photos, one or two formats for each camera maker, are shown as Prism renders them. Most
  // have no registered media type, so these are the names other programs use.
  ['.arw', image('image/x-sony-arw')],
  ['.cr2', image('image/x-canon-cr2')],
  ['.cr3', image('image/x-canon-cr3')],
  ['.dng', image('image/x-adobe-dng')],
  ['.nef', image('image/x-nikon-nef')],
  ['.nrw', image('image/x-nikon-nrw')],
  ['.orf', image('image/x-olympus-orf')],
  ['.pef', image('image/x-pentax-pef')],
  ['.raf', image('image/x-fuji-raf')],
  ['.raw', image('image/x-panasonic-raw')],
  ['.rw2', image('image/x-panasonic-rw2')],
  ['.srw', image('image/x-samsung-srw')],
  ['.m4v', video('video/mp4', true)],
  ['.mov', video('video/quicktime', true)],
  ['.mp4', video('video/mp4', true)],
  ['.webm', video('video/webm')],
]);
/** Prism's own Trash, at the top of a network share with none of its own. */
export const PRISM_TRASH = '.prism-trash';

/**
 * Prism's library identity file at the root of a host-managed library. Ignored like OS metadata so
 * it never appears as a gallery item or triggers watcher updates.
 */
export const LIBRARY_ID_FILE = '.prism-library.json';

/**
 * The folder at a library's root where Prism Host keeps the photos and videos devices are still
 * uploading, until each is filed. It is on the library's own disk, so filing one is a rename, not
 * a copy, and every connection ignores it, as it ignores the Trash.
 */
export const PRISM_UPLOADS = '.prism-uploads';

/**
 * The folder at the root of a mirror's copy of a library where Prism Host keeps what is its own:
 * the file that says the copy is this mirror's, the file it is downloading, and the files it
 * replaced or deleted. It is on the copy's own disk, so putting a file in or out is a rename.
 */
export const PRISM_MIRROR = '.prism-mirror';

/**
 * The file Prism Host leaves at the root of a folder that is only a copy of a library: a mirror's,
 * or an old primary's. Prism opens a folder that holds it read-only.
 */
export const LIBRARY_COPY_NOTE = '.prism-library-copy.txt';

// Folder metadata the system writes, often just from browsing in Finder or Explorer, Prism's
// Trash, whose contents are gone as far as any view goes, Prism's library identity file, the
// folder of uploads not yet filed, a mirror's own folder, and the note that a folder is a copy.
const IGNORED_NAMES = new Set([
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
  LIBRARY_COPY_NOTE,
  LIBRARY_ID_FILE,
  PRISM_MIRROR,
  PRISM_TRASH,
  PRISM_UPLOADS,
]);

export function isIgnored(name: string): boolean {
  return IGNORED_NAMES.has(name);
}

/**
 * What a folder's `contents` show, without symlinks or metadata files. A network share can list
 * a name more than once after its connection drops and comes back, as Finder then shows too, so
 * each name counts only the first time.
 */
export function listable(contents: Dirent[]): Dirent[] {
  const names = new Set<string>();
  return contents.filter((dirent) => {
    const repeated = names.has(dirent.name);
    names.add(dirent.name);
    return !repeated && !dirent.isSymbolicLink() && !isIgnored(dirent.name);
  });
}

function formatOf(file: string) {
  return FORMATS.get(path.extname(file).toLowerCase());
}

/** What a file shows as, by its extension; `null` for anything the viewer cannot show. */
export function mediaKind(file: string): 'image' | 'video' | null {
  return formatOf(file)?.kind ?? null;
}

/** Whether the system's thumbnailer can render a still image of the video `file`. */
export function systemRendersVideo(file: string): boolean {
  return formatOf(file)?.systemStill === true;
}

/** The media type `file` is served as, by its extension, such as `image/jpeg`. */
export function mediaType(file: string): string {
  return formatOf(file)?.type ?? 'application/octet-stream';
}
