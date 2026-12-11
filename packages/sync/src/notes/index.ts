export {
  type FileIdentity,
  FileIdentitySchema,
  type FolderIdentity,
  FolderIdentitySchema,
  MAX_TRASH_PLAN_ENTRIES,
  NamedHashSchema,
  type Note,
  NOTE_FORMAT_VERSION,
  type NoteEdit,
  NoteEditSchema,
  NoteSchema,
  OpIdSchema,
  READABLE_NOTE_FORMATS,
  type TrashScope,
} from '#notes/note-schema';
export { createOpId } from '#notes/op-id';
export { readNote, type ReadNoteResult } from '#notes/read-note';
export {
  type ExpectedSigner,
  readSignedNote,
  type ReadSignedNoteResult,
  type SignedNote,
  SignedNoteSchema,
  signNote,
} from '#notes/signed-note';
export { hashTrashPlan } from '#notes/trash-plan-hash';
