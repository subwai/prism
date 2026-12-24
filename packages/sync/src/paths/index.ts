export {
  LIBRARY_ROOT_PATH,
  matchKeyOf,
  normalizeLibraryPath,
  requireLibraryPath,
  type NormalizedLibraryPath,
  type NormalizePathOptions,
  type NormalizePathResult,
  type PathValidationReason,
} from '#paths/normalize';
export { FolderPathSchema, LibraryPathSchema, NameSchema } from '#paths/path-schemas';
export {
  checkWindowsSegment,
  type WindowsPathIssue,
  type WindowsPathIssueKind,
} from '#paths/windows';
