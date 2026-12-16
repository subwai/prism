export {
  type CurrentFile,
  type FileMatch,
  isSameFileState,
  type LastPrismWrite,
  matchNoteToFile,
  MODIFIED_TIME_TOLERANCE_MS,
} from '#merge/file-match';
export {
  checkTrashPlan,
  chooseFreeName,
  decideEdit,
  type EditDecision,
  type PathDifference,
  type TrashPlanCheck,
} from '#merge/merge-rules';
export { checkNoteSequence, type NoteSequenceCheck } from '#merge/note-sequence';
