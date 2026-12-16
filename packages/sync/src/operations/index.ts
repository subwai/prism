export {
  type FileState,
  FileStateSchema,
  type HashedFileState,
  type OperationChange,
  type OperationEntry,
  OperationEntrySchema,
  OPERATION_FORMAT_VERSION,
  OperationHashSchema,
  type OperationTarget,
  READABLE_OPERATION_FORMATS,
} from '#operations/operation-schema';
export {
  encodeOperation,
  hashOperation,
  MAX_OPERATION_TEXT_LENGTH,
  readOperation,
  type ReadOperationResult,
} from '#operations/operation-text';
