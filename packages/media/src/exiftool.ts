import { ExifTool, exiftoolPath } from 'exiftool-vendored';

// ExifTool, a Perl program, reads every field of the photo or video on screen for the info panel,
// and takes over the rating of a photo `@prism/file-tags` refuses.

/**
 * At most two processes for the background reads of photos' details, which would otherwise start
 * one for every core.
 */
const MAX_DETAILS_PROCESSES = 2;

let program: Promise<string> | null = null;
let detailsTool: ExifTool | null = null;
let windowTool: ExifTool | null = null;

/**
 * Where ExifTool is, for `@prism/file-tags` to run when it refuses to write a photo. If it can't be found,
 * this is only its name, so nothing fails until a photo needs it.
 */
export function exifToolProgram(): Promise<string> {
  program ??= exiftoolPath().catch(() => 'exiftool');
  return program;
}

/** The ExifTool that reads details in the background. Its processes run until it is closed. */
export function detailsExifTool(): ExifTool {
  detailsTool ??= new ExifTool({ maxProcs: MAX_DETAILS_PROCESSES });
  return detailsTool;
}

/**
 * The ExifTool for what the window asks to see: every field of the photo on screen. Its one
 * process keeps running until it is closed, so the panel doesn't wait for Perl to start, nor
 * for the background reads, which can keep theirs busy for seconds on a network share.
 */
export function windowExifTool(): ExifTool {
  windowTool ??= new ExifTool({ maxProcs: 1 });
  return windowTool;
}

/** Stops ExifTool's processes, as the folder closes; the next call starts them again. */
export async function closeExifTool(): Promise<void> {
  const closing = [detailsTool, windowTool];
  detailsTool = null;
  windowTool = null;
  await Promise.all(closing.map((tool) => tool?.end()));
}
