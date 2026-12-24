/**
 * How much is read at once. A container's small boxes or elements usually sit next to each
 * other, so one read brings in many of their headers: on a network share each read is a trip
 * across the network, and the trips, not the bytes, are what take the time.
 */
const WINDOW_BYTES = 64 * 1024;
export class WindowedFile {
    #handle;
    #writtenRanges = [];
    #window = Buffer.alloc(0);
    #windowStart = 0;
    #size;
    constructor(handle, size) {
        this.#handle = handle;
        this.#size = size;
    }
    /** The file's length in bytes, which a write at its end adds to. */
    get size() {
        return this.#size;
    }
    /** Every byte range written through this file, in the order it was written. */
    get writtenRanges() {
        return this.#writtenRanges;
    }
    /** Up to `length` bytes from `position`, fewer where the file ends. */
    async read(position, length) {
        const end = Math.min(position + length, this.size);
        if (position < this.#windowStart || end > this.#windowStart + this.#window.length) {
            await this.#readWindow(position, Math.max(end - position, WINDOW_BYTES));
        }
        return this.#window.subarray(position - this.#windowStart, end - this.#windowStart);
    }
    /**
     * Up to `length` bytes from `position` as the disk holds them now, read past the window, to see
     * whether another writer changed them since they were first read.
     */
    async readFromDisk(position, length) {
        const bytes = Buffer.alloc(Math.max(0, Math.min(length, this.size - position)));
        const { bytesRead } = await this.#handle.read(bytes, 0, bytes.length, position);
        return bytes.subarray(0, bytesRead);
    }
    async #readWindow(position, length) {
        const bytes = Buffer.alloc(Math.max(0, Math.min(length, this.size - position)));
        const { bytesRead } = await this.#handle.read(bytes, 0, bytes.length, position);
        this.#window = bytes.subarray(0, bytesRead);
        this.#windowStart = position;
    }
    /**
     * Writes `bytes` at `position` and waits until the disk has them, so a later write never lands
     * before an earlier one. Writing at the end makes the file longer.
     */
    async write(position, bytes) {
        if (bytes.length === 0) {
            return;
        }
        await this.#handle.write(bytes, 0, bytes.length, position);
        await this.#handle.sync();
        this.#writtenRanges.push({ length: bytes.length, position });
        // The window may hold what was just written over.
        this.#window = Buffer.alloc(0);
        this.#windowStart = 0;
        this.#size = Math.max(this.#size, position + bytes.length);
    }
}
