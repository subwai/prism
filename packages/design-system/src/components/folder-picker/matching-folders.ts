import type { PickableFolder } from '#components/folder-picker/folder-listing';

/**
 * Text to compare names by, so typing finds a name whatever its case. macOS may store "å" as
 * an "a" and a ring, two characters, where a keyboard types one; `normalize` makes them alike.
 */
function toComparableText(text: string): string {
  return text.normalize('NFC').toLocaleLowerCase();
}

/**
 * The folders whose names contain what is typed, those that start with it first. Hidden
 * folders, whose names start with a dot, only show once a dot is typed.
 */
export function findMatchingFolders(
  folders: readonly PickableFolder[],
  typedName: string,
): PickableFolder[] {
  const typed = toComparableText(typedName);
  const showsHidden = typed.startsWith('.');
  const startsWithTyped: PickableFolder[] = [];
  const containsTyped: PickableFolder[] = [];
  for (const folder of folders) {
    const name = toComparableText(folder.name);
    if (name.startsWith('.') && !showsHidden) {
      continue;
    }
    if (name.startsWith(typed)) {
      startsWithTyped.push(folder);
    } else if (name.includes(typed)) {
      containsTyped.push(folder);
    }
  }
  return [...startsWithTyped, ...containsTyped];
}

/**
 * The folder that what is typed most likely means, out of those that match it: the one with
 * that whole name, or else the first.
 */
export function findBestMatch(
  matches: readonly PickableFolder[],
  typedName: string,
): PickableFolder | null {
  return findFolderNamed(matches, typedName) ?? matches[0] ?? null;
}

/**
 * The folder whose whole name is typed, if there is one. A disk that tells names apart by case
 * can hold both "Photos" and "photos", so a name typed exactly wins over one that differs in case.
 */
function findFolderNamed(
  folders: readonly PickableFolder[],
  typedName: string,
): PickableFolder | null {
  const typed = toComparableText(typedName);
  return (
    folders.find((folder) => folder.name === typedName) ??
    folders.find((folder) => toComparableText(folder.name) === typed) ??
    null
  );
}
