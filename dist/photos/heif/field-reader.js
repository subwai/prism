import { refuse } from '#tags-error';
/**
 * Reads the fields of `bytes` one after another. A box of a HEIF photo is a row of numbers and
 * texts whose sizes and counts come from the fields before them, so a damaged one leads past its
 * end: every read there is refused.
 */
export class FieldReader {
    #bytes;
    #position = 0;
    constructor(bytes) {
        this.#bytes = bytes;
    }
    /** The next `length` bytes. */
    bytes(length) {
        const start = this.#position;
        if (start + length > this.#bytes.length) {
            refuse('A box of the photo is cut short.');
        }
        this.#position += length;
        return this.#bytes.subarray(start, this.#position);
    }
    /** The next number, of `size` bytes: 1 to 8, or 0 for a field that is left out, which is 0. */
    number(size) {
        let value = 0;
        for (const byte of this.bytes(size)) {
            value = value * 256 + byte;
        }
        if (!Number.isSafeInteger(value)) {
            refuse('A number in the photo is larger than any file can be.');
        }
        return value;
    }
    /** The next four letters, such as an item's type. */
    letters() {
        return this.bytes(4).toString('latin1');
    }
    /** The next text, up to the zero byte that ends it, or to the end of the box if none does. */
    text() {
        const rest = this.rest();
        const end = rest.indexOf(0);
        this.#position += end === -1 ? rest.length : end + 1;
        return rest.toString('utf8', 0, end === -1 ? rest.length : end);
    }
    /** Everything not read yet, without reading it. */
    rest() {
        return this.#bytes.subarray(this.#position);
    }
}
