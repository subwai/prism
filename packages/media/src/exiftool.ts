import { ExifTool, exiftoolPath } from 'exiftool-vendored';

// ExifTool, a Perl program, reads every field of the photo or video on screen for the info panel,
// and takes over the rating of a photo `@prism/file-tags` refuses.

let program: Promise<string> | null = null;
let windowTool: ExifTool | null = null;

/**
 * Where ExifTool is, for `@prism/file-tags` to run for a photo it refuses. If it can't be found,
 * this is only its name, so nothing fails until a photo needs it.
 */
export function exifToolProgram(): Promise<string> {
  program ??= exiftoolPath().catch(() => 'exiftool');
  return program;
}

/**
 * The ExifTool for what the window asks to see: every field of the photo on screen. Its one
 * process keeps running until it is closed, so the panel doesn't wait for Perl to start.
 */
export function windowExifTool(): ExifTool {
  windowTool ??= new ExifTool({ maxProcs: 1 });
  return windowTool;
}

/** Stops ExifTool's process, as the folder closes; the next call starts it again. */
export async function closeExifTool(): Promise<void> {
  const closing = windowTool;
  windowTool = null;
  await closing?.end();
}
