import type { PhotoFormat } from '#photos/photo-format';
import { WindowedFile } from '#windowed-file';
import { MemoryFile } from '../../__tests__/files.ts';

// On a network share each read is a trip across the network, so the tests count them.

/** A photo in memory that counts how many times it is read. */
class CountingFile extends MemoryFile {
  reads = 0;

  override read(buffer: Buffer, offset: number, length: number, position: number) {
    this.reads += 1;
    return super.read(buffer, offset, length, position);
  }
}

/** How many reads of the disk `format` takes to find the XMP in the photo `bytes`. */
export async function readsForXmp(format: PhotoFormat, bytes: Buffer): Promise<number> {
  const file = new CountingFile(bytes);
  await format.readXmp(new WindowedFile(file, bytes.length));
  return file.reads;
}
