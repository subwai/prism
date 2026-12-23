// The edits that wait on a primary host for an owner's word, which an owner's Mac shows in Library
// Hosts, and Prism Host in its own window. They come from every device that edits the library, not only this Mac.

/** What an owner can say of a waiting edit: apply it, or set it aside unapplied. */
export type OwnerDecision = 'apply' | 'set-aside';

/** A device's edit that waits on the primary host for an owner's word. */
export interface EditForOwner {
  opId: string;
  /** The device that made it. */
  deviceId: string;
  /** What it does, as its note's kind, such as `trash` or `rename-folder`. */
  editKind: string;
  /** How many items it moves or renames. */
  itemCount: number;
  /**
   * Why it waits: it moves or renames more than about 500 items, or its device's clock was more
   * than a day ahead when it was made.
   */
  waiting: 'too-many-items' | 'clock-too-far-ahead';
  /** What the owner may say of it. One held for its clock can only be set aside. */
  decisions: OwnerDecision[];
}

/** What waits on a primary host for an owner. */
export interface EditsForOwner {
  edits: EditForOwner[];
  /** Devices whose next edit failed to apply in a way the host didn't expect, and why. */
  failedDevices: { deviceId: string; detail: string }[];
}

/** An owner's word on one waiting edit. */
export interface DecideEditInput {
  hostId: string;
  opId: string;
  decision: OwnerDecision;
}

/** What an edit does, in a word or two, from its note's kind. */
export function describeEditKind(editKind: string): string {
  const names: Record<string, string> = {
    'add-file': 'Added photo',
    'change-keyword': 'Keyword',
    'rate-file': 'Rating',
    'rate-folder': 'Folder rating',
    'rename-file': 'Rename',
    'rename-folder': 'Folder rename',
    trash: 'Move to Trash',
  };
  return names[editKind] ?? 'Edit';
}

/** Why an edit waits for an owner, in a sentence. */
export function describeWaitForOwner(edit: Pick<EditForOwner, 'itemCount' | 'waiting'>): string {
  return edit.waiting === 'too-many-items'
    ? `It moves or renames ${edit.itemCount.toLocaleString()} items, more than 500 at once.`
    : 'Its device’s clock was more than a day ahead when it was made.';
}
