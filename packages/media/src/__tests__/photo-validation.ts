import { ratingsExifTool } from '#exiftool';

/** What ExifTool finds wrong with how the photo is laid out: `OK`, or how many warnings. */
export async function validationOf(file: string) {
  const { Validate } = (await ratingsExifTool().readRaw(file, {
    readArgs: ['-validate', '-warning', '-a'],
  })) as { Validate?: unknown };
  return Validate;
}
