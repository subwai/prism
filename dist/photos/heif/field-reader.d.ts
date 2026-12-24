/**
 * Reads the fields of `bytes` one after another. A box of a HEIF photo is a row of numbers and
 * texts whose sizes and counts come from the fields before them, so a damaged one leads past its
 * end: every read there is refused.
 */
export declare class FieldReader {
    #private;
    constructor(bytes: Buffer);
    /** The next `length` bytes. */
    bytes(length: number): Buffer;
    /** The next number, of `size` bytes: 1 to 8, or 0 for a field that is left out, which is 0. */
    number(size: number): number;
    /** The next four letters, such as an item's type. */
    letters(): string;
    /** The next text, up to the zero byte that ends it, or to the end of the box if none does. */
    text(): string;
    /** Everything not read yet, without reading it. */
    rest(): Buffer;
}
