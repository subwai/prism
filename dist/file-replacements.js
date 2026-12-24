import { refuse } from '#tags-error';
/** Whether each of `replacements` is as long as what it replaces, so nothing in the file moves. */
export function keepsLength(replacements) {
    return replacements.every(({ bytes, length }) => bytes.length === length);
}
/** How much is copied at once. */
const COPY_BYTES = 1024 * 1024;
/** `replacements` in the order of the file, refused if two overlap or one is outside the file. */
function inFileOrder(replacements, size) {
    const ordered = replacements.toSorted((one, other) => one.position - other.position);
    let end = 0;
    for (const { length, position } of ordered) {
        if (position < end || length < 0 || position + length > size) {
            refuse('The changes to the file overlap or run past its end.');
        }
        end = position + length;
    }
    return ordered;
}
/**
 * Where a run of bytes of the old file starts in the new one. It keeps its length and its bytes,
 * unless a replacement as long as what it takes out changes some of them, so whatever points at the
 * run can point at it there. Refuses a run that a longer or shorter replacement cuts into.
 */
export function movedPositionOf({ length, position }, replacements) {
    let moved = position;
    for (const replacement of replacements) {
        const added = replacement.bytes.length - replacement.length;
        const replacedEnd = replacement.position + replacement.length;
        if (replacedEnd <= position) {
            moved += added;
        }
        else if (added !== 0 && replacement.position < position + length) {
            refuse('Something in the file runs across a part that has to change its length.');
        }
    }
    return moved;
}
/** Copies the bytes from `start` to `end` of `source` to `target` at `at`. */
async function copyRun({ at, end, source, start, target, }) {
    const buffer = Buffer.alloc(Math.min(COPY_BYTES, end - start));
    let position = start;
    while (position < end) {
        const wanted = Math.min(buffer.length, end - position);
        const { bytesRead } = await source.read(buffer, 0, wanted, position);
        if (bytesRead === 0) {
            refuse('The file became shorter while it was being copied.');
        }
        await target.write(buffer, 0, bytesRead, at + position - start);
        position += bytesRead;
    }
}
/** Writes `source`, which is `size` bytes long, to the empty file `target` with `replacements`. */
export async function copyWithReplacements({ replacements, size, source, target, }) {
    let copied = 0;
    let written = 0;
    const copyUpTo = async (end) => {
        await copyRun({ at: written, end, source, start: copied, target });
        written += end - copied;
        copied = end;
    };
    for (const { bytes, length, position } of inFileOrder(replacements, size)) {
        await copyUpTo(position);
        if (bytes.length > 0) {
            await target.write(bytes, 0, bytes.length, written);
        }
        written += bytes.length;
        copied += length;
    }
    await copyUpTo(size);
}
