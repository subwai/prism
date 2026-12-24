import { refuse } from '#tags-error';
/** The most bytes a box's header takes: a size, a type, a 64-bit size and a 16-byte type. */
const MAX_HEADER_BYTES = 32;
/** The most boxes a list may hold before it counts as malformed, which keeps a read bounded. */
const MAX_BOXES = 100_000;
/**
 * The box whose header starts `bytes`, which start at `start` in the file, in a list that ends at
 * `end`. Refuses a header that doesn't fit the list.
 */
function boxAt(bytes, start, end) {
    if (bytes.length < 8) {
        refuse('A box’s header runs past the end of what holds it.');
    }
    const size = bytes.readUInt32BE(0);
    const type = bytes.toString('latin1', 4, 8);
    let headerBytes = 8;
    let boxEnd = start + size;
    if (size === 1) {
        if (bytes.length < 16) {
            refuse('A box’s 64-bit size runs past the end of what holds it.');
        }
        const longSize = bytes.readBigUInt64BE(8);
        if (longSize > BigInt(Number.MAX_SAFE_INTEGER)) {
            refuse('A box is larger than any file can be.');
        }
        headerBytes = 16;
        boxEnd = start + Number(longSize);
    }
    else if (size === 0) {
        boxEnd = end;
    }
    let userType;
    if (type === 'uuid') {
        if (bytes.length < headerBytes + 16) {
            refuse('A `uuid` box’s type runs past the end of what holds it.');
        }
        userType = bytes.toString('hex', headerBytes, headerBytes + 16).toUpperCase();
        headerBytes += 16;
    }
    if (boxEnd < start + headerBytes || boxEnd > end) {
        refuse(`The \`${type}\` box’s size doesn’t fit what holds it.`);
    }
    return {
        contentStart: start + headerBytes,
        end: boxEnd,
        runsToEnd: size === 0,
        start,
        type,
        ...(userType === undefined ? {} : { userType }),
    };
}
/**
 * Whether the bytes left at the end of a list are only padding: QuickTime ends some lists, such
 * as a `udta` box's, with four zero bytes, too few to be a box.
 */
function isPadding(left) {
    return left < 8;
}
/**
 * The boxes of `file` from `start` to `end`, such as the whole file's top-level boxes or a box's
 * content, reading only their headers.
 */
export async function readBoxes(file, { start, end }) {
    const boxes = [];
    let position = start;
    while (!isPadding(end - position)) {
        const header = await file.read(position, Math.min(MAX_HEADER_BYTES, end - position));
        const box = boxAt(header, position, end);
        boxes.push(box);
        if (boxes.length > MAX_BOXES) {
            refuse('The file has more boxes than a video would.');
        }
        position = box.end;
    }
    return boxes;
}
/**
 * The boxes of `bytes`, which are the content of a box already read, such as a `moov` box's.
 * Their positions are counted from `base`, where `bytes` start in the file.
 */
export function parseBoxes(bytes, base = 0) {
    const boxes = [];
    let offset = 0;
    while (!isPadding(bytes.length - offset)) {
        const box = boxAt(bytes.subarray(offset, offset + MAX_HEADER_BYTES), base + offset, base + bytes.length);
        boxes.push(box);
        offset = box.end - base;
    }
    return boxes;
}
/**
 * A box of `type` holding `content`, after the 16-byte `userType` of a `uuid` box. Its header
 * gives a 64-bit size only when a 32-bit one can't hold it.
 */
export function encodeBox(type, content, userType) {
    const typeBytes = userType === undefined ? Buffer.alloc(0) : Buffer.from(userType, 'hex');
    const shortSize = 8 + typeBytes.length + content.length;
    if (shortSize <= 0xff_ff_ff_ff) {
        const header = Buffer.alloc(8);
        header.writeUInt32BE(shortSize, 0);
        header.write(type, 4, 'latin1');
        return Buffer.concat([header, typeBytes, content]);
    }
    const header = Buffer.alloc(16);
    header.writeUInt32BE(1, 0);
    header.write(type, 4, 'latin1');
    header.writeBigUInt64BE(BigInt(shortSize + 8), 8);
    return Buffer.concat([header, typeBytes, content]);
}
/**
 * A `free` box `length` bytes long, which every reader skips, to fill the space a smaller box
 * left. A box takes at least 8 bytes, so a gap of 1 to 7 can't be filled.
 */
export function encodeFreeBox(length) {
    if (length < 8) {
        refuse('A gap of fewer than 8 bytes can’t hold a `free` box.');
    }
    return encodeBox('free', Buffer.alloc(length - 8));
}
/**
 * Where to write `free` over the type of the box at `start`, which turns it into a box every
 * reader skips, of the same size, without moving anything: the bytes and the position.
 */
export function freeTypeAt(box) {
    return { bytes: Buffer.from('free', 'latin1'), position: box.start + 4 };
}
