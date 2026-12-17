/**
 * What a `WindowedFile` reads and writes through: Node's `FileHandle`, or anything that reads,
 * writes and syncs by position the same way, such as a file opened under a lock by native code.
 */
export interface PositionedFile {
  read: (
    buffer: Buffer,
    offset: number,
    length: number,
    position: number,
  ) => Promise<{ bytesRead: number }>;
  write: (buffer: Buffer, offset: number, length: number, position: number) => Promise<unknown>;
  sync: () => Promise<void>;
}

/**
 * How much is read at once. A container's small boxes or elements usually sit next to each
 * other, so one read brings in many of their headers: on a network share each read is a trip
 * across the network, and the trips, not the bytes, are what take the time.
 */
const WINDOW_BYTES = 64 * 1024;

/**
 * A file read in windows of 64 KB, keeping the last one, so reading header after header of the
 * small parts of a file is one read of the disk rather than one each. Reads past the end of the
 * file come back short.
 */
/** A run of bytes in a file: where it starts, and how many bytes it takes. */
export interface WrittenByteRange {
  position: number;
  length: number;
}

export class WindowedFile {
  readonly #handle: PositionedFile;
  readonly #writtenRanges: WrittenByteRange[] = [];
  #window = Buffer.alloc(0);
  #windowStart = 0;
  #size: number;

  constructor(handle: PositionedFile, size: number) {
    this.#handle = handle;
    this.#size = size;
  }

  /** The file's length in bytes, which a write at its end adds to. */
  get size(): number {
    return this.#size;
  }

  /** Every byte range written through this file, in the order it was written. */
  get writtenRanges(): readonly WrittenByteRange[] {
    return this.#writtenRanges;
  }

  /** Up to `length` bytes from `position`, fewer where the file ends. */
  async read(position: number, length: number): Promise<Buffer> {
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
  async readFromDisk(position: number, length: number): Promise<Buffer> {
    const bytes = Buffer.alloc(Math.max(0, Math.min(length, this.size - position)));
    const { bytesRead } = await this.#handle.read(bytes, 0, bytes.length, position);
    return bytes.subarray(0, bytesRead);
  }

  async #readWindow(position: number, length: number) {
    const bytes = Buffer.alloc(Math.max(0, Math.min(length, this.size - position)));
    const { bytesRead } = await this.#handle.read(bytes, 0, bytes.length, position);
    this.#window = bytes.subarray(0, bytesRead);
    this.#windowStart = position;
  }

  /**
   * Writes `bytes` at `position` and waits until the disk has them, so a later write never lands
   * before an earlier one. Writing at the end makes the file longer.
   */
  async write(position: number, bytes: Buffer): Promise<void> {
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
