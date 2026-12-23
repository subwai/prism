/** A path as typed in the folder picker, taken apart into where to look and what for. */
interface TypedPath {
  /** The folder whose subfolders to list, or `null` for the places to start from. */
  folder: string | null;
  /** What is typed after that folder: the start of a subfolder's name, or empty. */
  name: string;
}

/**
 * Whether a path is written the way macOS and Linux write one. The host may run on another
 * system than this window was built for, so the path itself says which separators count: a
 * backslash is part of a name on macOS and Linux.
 */
function isUnixPath(path: string): boolean {
  return path.startsWith('/');
}

function lastSeparatorIndex(path: string): number {
  const slash = path.lastIndexOf('/');
  return isUnixPath(path) ? slash : Math.max(slash, path.lastIndexOf('\\'));
}

/**
 * Splits what is typed at its last separator: `/Photos/20` looks in `/Photos/` for `20`, and
 * `/Photos/2024/` looks in that folder for anything. With no separator yet, it looks among the
 * places to start from.
 */
export function splitTypedPath(typed: string): TypedPath {
  const end = lastSeparatorIndex(typed) + 1;
  return { folder: typed.slice(0, end) || null, name: typed.slice(end) };
}

/** The path as typed to look inside a folder: with a separator at its end. */
export function pathToLookInside(folderPath: string): string {
  if (lastSeparatorIndex(folderPath) === folderPath.length - 1) {
    return folderPath;
  }
  return `${folderPath}${isUnixPath(folderPath) ? '/' : '\\'}`;
}

/**
 * The folder above one that ends in a separator, or `null`, the places to start from, above
 * a drive or the root folder.
 */
export function folderAbove(folder: string): string | null {
  return splitTypedPath(folder.slice(0, -1)).folder;
}

/** One step on the way to a folder. */
interface PathStep {
  name: string;
  /** The full path up to this step. */
  path: string;
}

/** The start of a path that has no folder above it: `/`, `D:\`, or a share, `\\nas\photos`. */
const PATH_ROOT = /^(?:\/|[a-z]:[/\\]?|\\\\[^\\]+\\[^\\]+)/iu;

/**
 * The folders a path goes through, from its disk or share to the folder itself. The `/` that
 * every macOS and Linux path starts with is only a step of its own when it is the whole path.
 */
export function splitIntoSteps(folderPath: string): PathStep[] {
  const root = PATH_ROOT.exec(folderPath)?.[0] ?? '';
  const names = folderPath
    .slice(root.length)
    .split(isUnixPath(folderPath) ? '/' : /[/\\]/u)
    .filter((name) => name !== '');
  const steps: PathStep[] = [];
  if (root !== '' && (root !== '/' || names.length === 0)) {
    steps.push({ name: root, path: root });
  }
  let path = root;
  for (const name of names) {
    path = `${pathToLookInside(path)}${name}`;
    steps.push({ name, path });
  }
  return steps;
}
