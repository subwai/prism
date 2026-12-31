import type { CalibrationCase } from './find-cases';
import { parseXmpAdjustments, type PhotoAdjustments } from '@prism/xmp-adjustments';
import { readFile } from 'node:fs/promises';

const PACKET_START = '<x:xmpmeta';
const PACKET_END = '</x:xmpmeta>';

/**
 * Finds the XMP inside a photo. It is plain text in every format, made to be found by searching the
 * file, so this needs no reader for each format.
 */
function findEmbeddedXmp(photo: Buffer): string | undefined {
  const start = photo.indexOf(PACKET_START);
  const end = photo.indexOf(PACKET_END, start);
  return start === -1 || end === -1
    ? undefined
    : photo.toString('utf8', start, end + PACKET_END.length);
}

/** Reads the Lightroom edits of a photo from its sidecar or, if it has none, from the photo. */
export async function readAdjustments(
  { sidecar }: CalibrationCase,
  photo: Buffer,
): Promise<PhotoAdjustments> {
  if (sidecar !== undefined) {
    const text = await readFile(sidecar, 'utf8');
    return parseXmpAdjustments(text, { source: 'sidecar' }).adjustments;
  }
  return parseXmpAdjustments(findEmbeddedXmp(photo) ?? '', { source: 'embedded' }).adjustments;
}
