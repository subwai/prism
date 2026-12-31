/**
 * Everything a photo's or video's file says about itself, as ExifTool reads it: its EXIF, XMP and
 * IPTC, the camera maker's own notes, a video's tracks, and what the file system says. The groups
 * and their fields are in the order the file holds them.
 */
export interface FileInfoGroup {
  /** Where in the file the fields come from, as ExifTool names it, such as "IFD0" or "XMP-dc". */
  name: string;
  fields: FileInfoField[];
}

/** One field of a file's info, written out to read. */
export interface FileInfoField {
  /** The field's name in words, such as "Exposure Time". */
  name: string;
  /** Its value as ExifTool writes it for people, such as "1/250"; a list is joined by commas. */
  value: string;
}

/** What the window gets back from reading a file's info: its groups, or why it failed. */
export type FileInfoResult =
  | { kind: 'read'; groups: FileInfoGroup[] }
  | { kind: 'failed'; error: string };

/** What the viewer's Info panel says of the edits made to a photo in Lightroom. */
export interface AdjustmentsSummary {
  /** The edits, in the order Lightroom lists them, such as "Exposure" with "+0.50". */
  fields: FileInfoField[];
  /** Features of Lightroom the photo uses that Prism can't show, in words, such as "AI masks". */
  unsupported: string[];
}
