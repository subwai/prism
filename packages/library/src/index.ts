export type { DetailsReader } from '#details/details-reader';
export {
  checkLibraryIdentity,
  type ExpectedLibraryIdentity,
  LIBRARY_ID_FILE,
  LIBRARY_ID_VERSION,
  type LibraryIdentityResult,
  type LibraryIdRecord,
  parseLibraryIdRecord,
  readLibraryIdFile,
  readVolumeIdentity,
  type VolumeIdentity,
  writeLibraryIdFile,
} from '#disk/library-identity';
export { isNameTaken, isNotFound, isNotFoundOrNotAFolder } from '#disk/fs-errors';
export {
  type DirectoryReaderOption,
  type FolderReader,
  type FolderReadPart,
  readFolder,
  readFolderNative,
  type ReadFolderOptions,
} from '#disk/read-folder';
export { ApplyJournal, type JournalOpening } from '#disk/safe-write/journal/apply-journal';
export {
  openExistingJournalForLibrary,
  openJournalForLibrary,
} from '#disk/safe-write/journal/journal-for-library';
export { readFreeBytes } from '#disk/safe-write/free-space';
export type { RecoveryOutcome } from '#disk/safe-write/recovery';
export { MINIMUM_FREE_BYTES } from '#disk/safe-write/safe-writer';
export { folderLocation } from '#disk/share/folder-location';
export { Share, type ShareState } from '#disk/share/share';
export { ShareOfflineError } from '#disk/share/share-offline-error';
export { type PathChanges, watchFolder } from '#disk/watcher';
export { type CarryThumbnail, rateEntry } from '#edits/rating';
export { recoverUnfinishedWrites } from '#edits/unfinished-writes';
export { renameEntry, requireName } from '#edits/rename';
export type { IndexRun } from '#indexer/index-run';
export type { Indexer } from '#indexer/indexer';
export { fileInfoOf } from '#info/file-info';
export { activityOf } from '#library/activity';
export { isString, MAX_ID_LENGTH, requireEntryId, requireString } from '#library/input-checks';
export { PhotoLibrary } from '#library/library';
export type { LibraryOptions } from '#library/library-options';
export { LIMITS, type Priority } from '#scheduler/limits';
export { NoLongerWantedError } from '#scheduler/no-longer-wanted-error';
export { ALWAYS_VISIBLE, type CurrentPriority } from '#scheduler/scheduler';
export { moveShareTrashIntoLibrary, type ShareTrashMove } from '#trash/share-trash-move';
export type { TrashRun } from '#trash/run';
export { type TrashService, trashService } from '#trash/trash-service';
