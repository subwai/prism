import { writeNewPhotoFile } from '#photos/new-photo-file';
import { xmpTextOf } from '#photos/photo-format';
import {
  type NewPhoto,
  readPhotoTags,
  refuseOtherExtensions,
  writeNewPhotoWithTags,
} from '#photos/photo-tags';
import { type ProgramRun, runProgram } from '#run-program';
import { checkWrittenTags, type FileTags, refuseInvalidChanges, type TagChanges } from '#tags';
import { TagsError } from '#tags-error';
import { emptyPacket, SITE_NAMESPACE } from '#xmp-packet';
import { readXmpTags, withXmpTags } from '#xmp-tags';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// ExifTool, a program that knows far more of the odd files cameras and other programs have made,
// takes over for a photo this package refuses. The caller says where it is, so nothing has to be
// installed by those who don't use it.
//
// It is given the photo as its standard input, so it tells what kind of photo it is from its
// contents, as this package does: given a name, it would go by the extension. It then holds the
// whole photo in memory, unlike this package. It is run directly and not through the
// `exiftool-vendored` package, which has ExifTool decode `&lt;` and the like in what it writes, and
// so breaks keywords that hold them.

/** Where ExifTool is: its path, or its name if the system knows where it is. */
export interface ExifToolFallback {
  exifTool: string;
}

/** Tells ExifTool of the namespace site counts are in, which it would otherwise leave out. */
const CONFIG = `%Image::ExifTool::UserDefined = (
  'Image::ExifTool::XMP::Main' => {
    prismSite => { SubDirectory => { TagTable => 'Image::ExifTool::UserDefined::prismSite' } },
  },
);
%Image::ExifTool::UserDefined::prismSite = (
  GROUPS => { 0 => 'XMP', 1 => 'XMP-prismSite', 2 => 'Image' },
  NAMESPACE => { 'prismSite' => '${SITE_NAMESPACE}' },
  WRITABLE => 'string',
  LikeCount => {},
  DislikeCount => {},
  ViewCount => {},
  ApprovalPercent => {},
  CountedAt => {},
);
1;
`;

/** What ExifTool calls the places of each tag. */
interface TagPlaces {
  /** Where this package keeps it. */
  xmp: string[];
  /** Where else a photo may keep an old one, which some apps would show before the new one. */
  others: string[];
}
const RATING_PLACES: TagPlaces = {
  others: ['EXIF:Rating', 'EXIF:RatingPercent'],
  xmp: ['XMP-xmp:Rating', 'XMP-microsoft:RatingPercent'],
};
const KEYWORD_PLACES: TagPlaces = {
  others: ['EXIF:XPKeywords', 'IPTC:Keywords'],
  xmp: ['XMP-dc:Subject'],
};
const SITE_COUNT_PLACES: TagPlaces = { others: [], xmp: ['XMP-prismSite:all'] };

/** The places of the tags `changes` replaces. */
function placesChangedBy({ keywords, rating, siteCounts }: TagChanges): TagPlaces[] {
  return [
    ...(rating === undefined ? [] : [RATING_PLACES]),
    ...(keywords === undefined ? [] : [KEYWORD_PLACES]),
    ...(siteCounts === undefined ? [] : [SITE_COUNT_PLACES]),
  ];
}

/** The files that tell ExifTool what to write. */
interface ExifToolFiles {
  /** Holds `CONFIG`. */
  config: string;
  /** An XMP file that holds the new tags and nothing else. */
  newTags: string;
}

/**
 * What tells ExifTool to take the old tags out and copy the new ones in. It merges them into the
 * photo's own XMP, and keeps the rest of that, such as a depth map. Handed a whole new packet
 * instead, it would throw away what a JPEG keeps of its XMP in further segments.
 */
function writeArguments(changes: TagChanges, { config, newTags }: ExifToolFiles): string[] {
  const places = placesChangedBy(changes);
  const removed = places.flatMap(({ others, xmp }) => [...xmp, ...others]);
  const copied = places.flatMap(({ xmp }) => xmp);
  return [
    // ExifTool only takes this one first.
    '-config',
    config,
    // Minor problems, such as notes of a camera it can't read whole, don't stop it.
    '-m',
    ...removed.map((tag) => `-${tag}=`),
    '-tagsFromFile',
    newTags,
    ...copied.map((tag) => `-${tag}`),
    '-',
  ];
}

/** Runs `use` with a folder for ExifTool's own files, away from the photo, deleted afterwards. */
async function withScratchFolder<Result>(
  use: (folder: string) => Promise<Result>,
): Promise<Result> {
  const folder = await mkdtemp(path.join(tmpdir(), 'file-tags-'));
  try {
    return await use(folder);
  } finally {
    await rm(folder, { force: true, recursive: true });
  }
}

/** Runs ExifTool, and rejects with a `TagsError` that gives its reason if it can't do it. */
async function runExifTool(
  run: Omit<ProgramRun, 'program'>,
  { exifTool }: ExifToolFallback,
): Promise<Buffer> {
  try {
    return await runProgram({ ...run, program: exifTool });
  } catch (error) {
    throw new TagsError(error instanceof Error ? error.message : String(error), { cause: error });
  }
}

async function readTagsWithExifTool(photo: string, fallback: ExifToolFallback): Promise<FileTags> {
  const input = await open(photo, 'r');
  try {
    // Without `-fast`, which reads less, but then finds no XMP far into a photo given this way, and
    // says so only in a warning.
    const packet = await runExifTool({ args: ['-b', '-XMP', '-'], input }, fallback);
    return readXmpTags(packet.length === 0 ? null : xmpTextOf(packet));
  } finally {
    await input.close();
  }
}

/** Writes a new photo with ExifTool, whose new tags are those `packet` holds. */
function writeNewPhotoWithExifTool(
  { changes, newFile, photo }: NewPhoto,
  packet: string,
  fallback: ExifToolFallback,
): Promise<void> {
  return withScratchFolder(async (folder) => {
    const files: ExifToolFiles = {
      config: path.join(folder, 'config'),
      newTags: path.join(folder, 'new-tags.xmp'),
    };
    await writeFile(files.config, CONFIG);
    await writeFile(files.newTags, packet);
    await writeNewPhotoFile({ newFile, photo }, async (input, output) => {
      await runExifTool({ args: writeArguments(changes, files), input, output }, fallback);
      checkWrittenTags(await readTagsWithExifTool(newFile, fallback), changes);
    });
  });
}

/**
 * Does `withExifTool` for a photo this package has refused. If ExifTool can't do it either, the
 * `TagsError` gives both reasons.
 */
async function retryWithExifTool<Result>(
  refusal: TagsError,
  withExifTool: () => Promise<Result>,
): Promise<Result> {
  try {
    return await withExifTool();
  } catch (error) {
    if (!(error instanceof TagsError)) {
      throw error;
    }
    const message = `${refusal.message} ExifTool couldn’t do it either: ${error.message}`;
    throw new TagsError(message, { cause: error });
  }
}

/** Reads the photo's tags as `readPhotoTags` does, or with ExifTool if that refuses the photo. */
export async function readPhotoTagsWithFallback(
  photo: string,
  fallback: ExifToolFallback,
): Promise<FileTags> {
  refuseOtherExtensions(photo);
  try {
    return await readPhotoTags(photo);
  } catch (error) {
    if (!(error instanceof TagsError)) {
      throw error;
    }
    return retryWithExifTool(error, () => readTagsWithExifTool(photo, fallback));
  }
}

/**
 * Writes a new photo as `writeNewPhotoWithTags` does, or with ExifTool if that refuses the photo.
 * Either way the new photo's tags are read back, and nothing is left at `newFile` if it fails.
 */
export async function writeNewPhotoWithFallback({
  exifTool,
  ...newPhoto
}: NewPhoto & ExifToolFallback): Promise<void> {
  // What no photo can take is refused here, as ExifTool couldn't write it either.
  refuseOtherExtensions(newPhoto.photo);
  refuseInvalidChanges(newPhoto.changes);
  const newTags = withXmpTags(emptyPacket(), newPhoto.changes);
  try {
    await writeNewPhotoWithTags(newPhoto);
  } catch (error) {
    if (!(error instanceof TagsError)) {
      throw error;
    }
    await retryWithExifTool(error, () =>
      writeNewPhotoWithExifTool(newPhoto, newTags, { exifTool }),
    );
  }
}
