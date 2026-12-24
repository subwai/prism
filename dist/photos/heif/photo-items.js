import { parseBoxes, walkBoxes } from '#iso-bmff';
import { FieldReader } from '#photos/heif/field-reader';
import { isXmp, readItem, readReference, } from '#photos/heif/item-list';
import { readItemLocations } from '#photos/heif/item-locations';
import { refuse } from '#tags-error';
// The top-level `meta` box describes a HEIF photo: a few KB, near the start of the file. It holds a
// box for each thing it says of the photo's items: which there are, where they are, how they refer
// to each other, and which is the photo itself, the primary item.
/** The largest `meta` box read, far more than any real one takes. */
const MAX_META_BYTES = 16 * 1024 * 1024;
/** The version and flags, 0 in every photo, that a `meta` box's content starts with. */
const VERSION_BYTES = 4;
/** The photo's `meta` box. It reads no further than that, and refuses a file that isn't HEIF. */
async function findMeta(file) {
    for await (const box of walkBoxes(file, { end: file.size, start: 0 })) {
        if (box.start === 0 && box.type !== 'ftyp') {
            break;
        }
        if (box.type === 'meta') {
            return box;
        }
    }
    return refuse('It isn’t a HEIF photo.');
}
/** The boxes in `content`, which starts at `position` in the file and holds nothing but boxes. */
function boxesIn(content, position) {
    const boxes = parseBoxes(content, position);
    if ((boxes.at(-1)?.end ?? position) !== position + content.length) {
        refuse('A box of the photo holds more than its boxes.');
    }
    return boxes.map((box) => Object.assign(box, {
        content: content.subarray(box.contentStart - position, box.end - position),
    }));
}
/** The one box of `type` in `boxes`, or `null` if there is none. */
export function boxOf(boxes, type) {
    const [box, second] = boxes.filter((each) => each.type === type);
    if (second) {
        refuse(`The photo holds more than one \`${type}\` box.`);
    }
    return box ?? null;
}
/** The one box of `type` in `boxes`, refused if there is none. */
export function requiredBoxOf(boxes, type) {
    return boxOf(boxes, type) ?? refuse(`The photo has no \`${type}\` box.`);
}
/** The items the `iinf` box `box` lists. */
function readItems(box) {
    const reader = new FieldReader(box.content);
    const version = reader.number(1);
    reader.bytes(3);
    const count = reader.number(version === 0 ? 2 : 4);
    const entries = boxesIn(reader.rest(), 0);
    if (entries.length !== count || entries.some(({ type }) => type !== 'infe')) {
        refuse('The photo doesn’t list as many items as it says.');
    }
    return entries.map(({ content }) => readItem(content));
}
/** The references the `iref` box `box` holds. */
function readReferences(box) {
    const reader = new FieldReader(box.content);
    const version = reader.number(1);
    if (version > 1) {
        refuse('The photo’s item references are of an unknown version.');
    }
    reader.bytes(3);
    return boxesIn(reader.rest(), 0).map(({ content, type }) => readReference(type, content, version));
}
/** The number of the primary item, which the `pitm` box `box` holds. */
function readPrimaryId(box) {
    const reader = new FieldReader(box.content);
    const version = reader.number(1);
    reader.bytes(3);
    return reader.number(version === 0 ? 2 : 4);
}
/** Refuses items of which two have the same number, as nothing says which is meant. */
function refuseSameIds(items) {
    if (new Set(items.map(({ id }) => id)).size !== items.length) {
        refuse('Two items of the photo have the same number.');
    }
}
/** What the photo says of its items. A `meta` box near the start of the file takes one read. */
export async function readPhotoItems(file) {
    const meta = await findMeta(file);
    const length = meta.end - meta.contentStart;
    if (length > MAX_META_BYTES || length < VERSION_BYTES) {
        refuse('The photo’s `meta` box is too large or too small.');
    }
    const content = await file.read(meta.contentStart, length);
    if (content.length < length) {
        refuse('The photo is cut short.');
    }
    const boxes = boxesIn(content.subarray(VERSION_BYTES), meta.contentStart + VERSION_BYTES);
    const itemList = requiredBoxOf(boxes, 'iinf');
    const itemLocations = requiredBoxOf(boxes, 'iloc');
    const itemReferences = boxOf(boxes, 'iref');
    const items = readItems(itemList);
    const { locations, version } = readItemLocations(itemLocations.content);
    refuseSameIds(items);
    refuseSameIds(locations);
    return {
        boxes,
        itemList,
        itemLocations,
        itemReferences,
        items,
        locations,
        locationsVersion: version,
        meta,
        primaryId: readPrimaryId(requiredBoxOf(boxes, 'pitm')),
        references: itemReferences ? readReferences(itemReferences) : [],
    };
}
/** The numbers of the items that item `id` describes, as metadata does an image. */
function describedBy({ references }, id) {
    return references
        .filter(({ from, type }) => type === 'cdsc' && from === id)
        .flatMap(({ to }) => to);
}
/** Whether `item` describes the photo itself, and not, say, only its depth map or gain map. */
function describesPhoto(photo, { id }) {
    return describedBy(photo, id).includes(photo.primaryId);
}
/** The item that is the photo's own XMP, or `null` if it has none. */
export function findXmpItem(photo) {
    const xmp = photo.items.filter((item) => isXmp(item));
    // ExifTool shows such XMP as the photo's, but doesn't write it, and adds another beside it.
    if (xmp.some(({ id }) => describedBy(photo, id).length === 0)) {
        refuse('The photo doesn’t say which image its XMP describes.');
    }
    const [own, second] = xmp.filter((item) => describesPhoto(photo, item));
    if (second) {
        refuse('The photo holds more than one XMP packet.');
    }
    if (own && (own.isEncrypted || own.contentEncoding !== '')) {
        refuse('The photo’s XMP is encrypted or compressed.');
    }
    return own ?? null;
}
/** The items that are the photo's own EXIF. */
export function findExifItems(photo) {
    const exif = photo.items.filter((item) => item.type === 'Exif' && describesPhoto(photo, item));
    if (exif.some(({ isEncrypted }) => isEncrypted)) {
        refuse('The photo’s EXIF is encrypted.');
    }
    return exif;
}
/** What puts `bytes` in the place of the whole of `box`. */
export function replacementOf({ end, start }, bytes) {
    return { bytes, length: end - start, position: start };
}
/** The numbers of the photo's groups of items, which count with the items' own. */
export function groupIdsOf({ boxes }) {
    const groups = boxOf(boxes, 'grpl');
    return groups === null
        ? []
        : boxesIn(groups.content, 0).map(({ content }) => {
            const reader = new FieldReader(content);
            // Its version and flags.
            reader.bytes(4);
            return reader.number(4);
        });
}
