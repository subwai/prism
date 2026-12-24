import { createHash } from 'node:crypto';

/**
 * The name of the hash that names an upload. It is the SHA-256 of the SHA-256s of the file's 4 MiB
 * pieces. A plain SHA-256 would do as well, but added files waiting in a Mac's outbox are already
 * named by this one, in notes the Mac has signed.
 */
export const CONTENT_HASH_ALGORITHM = 'sha256-4mib-blocks';

const PIECE_BYTES = 4 * 1024 * 1024;

/** Works out a file's content hash from its bytes as they stream past, in chunks of any size. */
export class ContentHasher {
  readonly #pieceHashes = createHash('sha256');
  #piece = createHash('sha256');
  #bytesInPiece = 0;

  /** Adds the file's next bytes. */
  update(chunk: Uint8Array): void {
    let offset = 0;
    while (offset < chunk.length) {
      const part = chunk.subarray(offset, offset + PIECE_BYTES - this.#bytesInPiece);
      this.#piece.update(part);
      this.#bytesInPiece += part.length;
      offset += part.length;
      if (this.#bytesInPiece === PIECE_BYTES) {
        this.#endPiece();
      }
    }
  }

  /** The hash, `sha256-4mib-blocks:<hex>`, once every byte has been added. Call it only once. */
  finish(): string {
    if (this.#bytesInPiece > 0) {
      this.#endPiece();
    }
    return `${CONTENT_HASH_ALGORITHM}:${this.#pieceHashes.digest('hex')}`;
  }

  #endPiece(): void {
    this.#pieceHashes.update(this.#piece.digest());
    this.#piece = createHash('sha256');
    this.#bytesInPiece = 0;
  }
}
