import { writeNewPhotoFile } from '#photos/new-photo-file';
import { xmpTextOf } from '#photos/photo-format';
import { readPhotoTags, refuseOtherExtensions, writeNewPhotoWithTags, } from '#photos/photo-tags';
import { runProgram } from '#run-program';
import { checkWrittenTags, refuseInvalidChanges } from '#tags';
import { TagsError } from '#tags-error';
import { emptyPacket, SITE_NAMESPACE } from '#xmp-packet';
import { readXmpTags, withXmpTags } from '#xmp-tags';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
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
const RATING_PLACES = {
    others: ['EXIF:Rating', 'EXIF:RatingPercent'],
    xmp: ['XMP-xmp:Rating', 'XMP-microsoft:RatingPercent'],
};
const KEYWORD_PLACES = {
    others: ['EXIF:XPKeywords', 'IPTC:Keywords'],
    xmp: ['XMP-dc:Subject'],
};
const SITE_COUNT_PLACES = { others: [], xmp: ['XMP-prismSite:all'] };
/** The places of the tags `changes` replaces. */
function placesChangedBy({ keywords, rating, siteCounts }) {
    return [
        ...(rating === undefined ? [] : [RATING_PLACES]),
        ...(keywords === undefined ? [] : [KEYWORD_PLACES]),
        ...(siteCounts === undefined ? [] : [SITE_COUNT_PLACES]),
    ];
}
/**
 * What tells ExifTool to take the old tags out and copy the new ones in. It merges them into the
 * photo's own XMP, and keeps the rest of that, such as a depth map. Handed a whole new packet
 * instead, it would throw away what a JPEG keeps of its XMP in further segments.
 */
function writeArguments(changes, { config, newTags }) {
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
async function withScratchFolder(use) {
    const folder = await mkdtemp(path.join(tmpdir(), 'file-tags-'));
    try {
        return await use(folder);
    }
    finally {
        await rm(folder, { force: true, recursive: true });
    }
}
/** Runs ExifTool, and rejects with a `TagsError` that gives its reason if it can't do it. */
async function runExifTool(run, { exifTool }) {
    try {
        return await runProgram({ ...run, program: exifTool });
    }
    catch (error) {
        throw new TagsError(error instanceof Error ? error.message : String(error), { cause: error });
    }
}
async function readTagsWithExifTool(photo, fallback) {
    const input = await open(photo, 'r');
    try {
        // Without `-fast`, which reads less, but then finds no XMP far into a photo given this way, and
        // says so only in a warning.
        const packet = await runExifTool({ args: ['-b', '-XMP', '-'], input }, fallback);
        return readXmpTags(packet.length === 0 ? null : xmpTextOf(packet));
    }
    finally {
        await input.close();
    }
}
/** Writes a new photo with ExifTool, whose new tags are those `packet` holds. */
function writeNewPhotoWithExifTool({ changes, newFile, photo }, packet, fallback) {
    return withScratchFolder(async (folder) => {
        const files = {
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
async function retryWithExifTool(refusal, withExifTool) {
    try {
        return await withExifTool();
    }
    catch (error) {
        if (!(error instanceof TagsError)) {
            throw error;
        }
        const message = `${refusal.message} ExifTool couldn’t do it either: ${error.message}`;
        throw new TagsError(message, { cause: error });
    }
}
/** Reads the photo's tags as `readPhotoTags` does, or with ExifTool if that refuses the photo. */
export async function readPhotoTagsWithFallback(photo, fallback) {
    refuseOtherExtensions(photo);
    try {
        return await readPhotoTags(photo);
    }
    catch (error) {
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
export async function writeNewPhotoWithFallback({ exifTool, ...newPhoto }) {
    // What no photo can take is refused here, as ExifTool couldn't write it either.
    refuseOtherExtensions(newPhoto.photo);
    refuseInvalidChanges(newPhoto.changes);
    const newTags = withXmpTags(emptyPacket(), newPhoto.changes);
    try {
        await writeNewPhotoWithTags(newPhoto);
    }
    catch (error) {
        if (!(error instanceof TagsError)) {
            throw error;
        }
        await retryWithExifTool(error, () => writeNewPhotoWithExifTool(newPhoto, newTags, { exifTool }));
    }
}
