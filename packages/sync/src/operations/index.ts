export {
  type ByteSlice,
  ByteSliceSchema,
  MAX_CHANGED_RANGES,
  rangesFitSizes,
} from '#operations/changed-ranges';
export {
  type FileState,
  type OperationChange,
  type OperationEntry,
  OPERATION_FORMAT_VERSION,
  type OperationTarget,
} from '#operations/operation-schema';
export {
  encodeOperation,
  hashOperation,
  MAX_OPERATION_TEXT_LENGTH,
  readOperation,
  type ReadOperationResult,
} from '#operations/operation-text';
