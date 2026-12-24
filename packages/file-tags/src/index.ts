export {
  type ExifToolFallback,
  readPhotoTagsWithFallback,
  writeNewPhotoWithFallback,
} from '#photos/exiftool-fallback';
export {
  type ByteChange,
  type ByteRange,
  type PhotoRatingPlan,
  type PhotoRatingWrite,
  type PhotoToRate,
  planPhotoRating,
  writePhotoRating,
} from '#photos/photo-rating';
export {
  canTagPhoto,
  type NewPhoto,
  readPhotoTags,
  writeNewPhotoWithTags,
} from '#photos/photo-tags';
export { readXmpSiteCounts, type SiteCounts } from '#site-counts';
export type { Stars } from '#stars';
export type { FileTags, RatingSource, TagChanges } from '#tags';
export { TagsError } from '#tags-error';
export {
  hasTagsInFile,
  type OpenTagFile,
  readFileTags,
  readFileTagsFromOpenFile,
  writeFileTags,
  writeFileTagsToOpenFile,
} from '#video-tags';
export type { PositionedFile } from '#windowed-file';
