// What only Prism uses, which has its own ways to open files, put new photos in place and keep a
// journal. Other programs use `index.ts`: this isn't in what they install, and may change anytime.

export {
  type ByteChange,
  type ByteRange,
  type PhotoRatingPlan,
  type PhotoRatingWrite,
  type PhotoToRate,
  planPhotoRating,
  writePhotoRating,
} from '#photos/photo-rating';
export { type NewPhoto, writeNewPhoto } from '#photos/photo-tags';
export { readXmpSiteCounts } from '#site-counts';
export { type OpenVideo, readOpenVideoTags, writeOpenVideoTags } from '#video-tags';
export type { PositionedFile } from '#windowed-file';
