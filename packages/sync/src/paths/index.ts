export {
  detectPathCollision,
  findPathCollisions,
  type PathCollision,
  type PathCollisionKind,
} from '#paths/collisions';
export {
  LIBRARY_ROOT_PATH,
  normalizeLibraryPath,
  requireLibraryPath,
  type NormalizedLibraryPath,
  type NormalizePathOptions,
  type NormalizePathResult,
  type PathValidationReason,
} from '#paths/normalize';
export { FolderPathSchema, LibraryPathSchema, NameSchema } from '#paths/path-schemas';
export {
  checkWindowsPath,
  checkWindowsSegment,
  isWindowsSafePath,
  type WindowsPathIssue,
  type WindowsPathIssueKind,
} from '#paths/windows';
