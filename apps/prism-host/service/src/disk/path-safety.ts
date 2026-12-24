import { isNotAllowed, isNotFoundOrNotAFolder } from '@prism/shared/fs-errors';
import type { DiskSpace } from '@prism/sync';
import { constants as fsConstants } from 'node:fs';
import { access, realpath, stat, statfs } from 'node:fs/promises';
import path from 'node:path';

export interface BrowseHostFoldersOptions {
  /** Optional sandbox roots (for Docker volumes or deterministic tests). */
  allowedRoots?: readonly string[];
}

export type HostFolderResult =
  | { kind: 'ok'; path: string }
  | { kind: 'error'; message: string; status: number };

/**
 * Validates that a host-disk path is absolute and contains no NUL bytes or `.` / `..` traversal
 * segments before touching the file system.
 */
export function validateHostDiskPath(
  rawPath: string,
): { kind: 'ok'; normalizedPath: string } | { kind: 'invalid'; reason: string } {
  if (rawPath.length === 0) {
    return { kind: 'invalid', reason: 'Folder path must not be empty.' };
  }
  if (rawPath.includes('\0')) {
    return { kind: 'invalid', reason: 'Folder path must not contain NUL bytes.' };
  }
  if (!path.isAbsolute(rawPath)) {
    return { kind: 'invalid', reason: 'Folder path must be an absolute path.' };
  }
  const segments = rawPath.split(/[\\/]+/u);
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    return { kind: 'invalid', reason: 'Folder path must not contain traversal segments.' };
  }
  return { kind: 'ok', normalizedPath: path.resolve(rawPath) };
}

function isWithinRoot(candidate: string, root: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function resolveAllowedRoots(roots: readonly string[]): Promise<string[]> {
  const resolved: string[] = [];
  for (const root of roots) {
    const normalized = path.resolve(root);
    try {
      resolved.push(await realpath(normalized));
    } catch {
      resolved.push(normalized);
    }
  }
  return resolved;
}

/** Verifies `candidatePath` (and its resolved symlink target) stays inside `allowedRoots`. */
async function isWithinAllowedRoots(
  candidatePath: string,
  allowedRoots: readonly string[] | undefined,
): Promise<boolean> {
  if (!allowedRoots || allowedRoots.length === 0) {
    return true;
  }
  const normalizedRoots = allowedRoots.map((root) => path.resolve(root));
  if (!normalizedRoots.some((root) => isWithinRoot(candidatePath, root))) {
    return false;
  }
  const canonicalRoots = await resolveAllowedRoots(normalizedRoots);
  try {
    const candidateReal = await realpath(candidatePath);
    return canonicalRoots.some((root) => isWithinRoot(candidateReal, root));
  } catch {
    return true;
  }
}

/** What to answer for each way a path isn't a folder the host may use. */
interface FolderRefusals {
  missing: string;
  notAFolder: string;
  /** The system doesn't let the host look at the folder. */
  notAllowed: string;
  outsideRoots: string;
  /** Looking at the folder failed in any other way. */
  unreadable: string;
}

/**
 * Finds the folder an owner named by `rawPath` on the host's own disk: a safe path, inside
 * `allowedRoots` if there are any, that leads to a folder. Otherwise answers why not, in the words
 * of `refusals`, with the HTTP status that fits.
 */
export async function findAllowedFolder(
  rawPath: string,
  allowedRoots: readonly string[] | undefined,
  refusals: FolderRefusals,
): Promise<HostFolderResult> {
  const validated = validateHostDiskPath(rawPath);
  if (validated.kind !== 'ok') {
    return { kind: 'error', message: validated.reason, status: 400 };
  }
  const { normalizedPath } = validated;
  if (!(await isWithinAllowedRoots(normalizedPath, allowedRoots))) {
    return { kind: 'error', message: refusals.outsideRoots, status: 403 };
  }
  try {
    if (!(await stat(normalizedPath)).isDirectory()) {
      return { kind: 'error', message: refusals.notAFolder, status: 400 };
    }
  } catch (error) {
    if (isNotFoundOrNotAFolder(error)) {
      return { kind: 'error', message: refusals.missing, status: 404 };
    }
    if (isNotAllowed(error)) {
      return { kind: 'error', message: refusals.notAllowed, status: 403 };
    }
    return { kind: 'error', message: refusals.unreadable, status: 500 };
  }
  return { kind: 'ok', path: normalizedPath };
}

/** Validates that a candidate library root path is safe, exists, and is a readable folder. */
export async function validateLibraryRootPath(
  rawPath: string,
  options: BrowseHostFoldersOptions = {},
): Promise<HostFolderResult> {
  const found = await findAllowedFolder(rawPath, options.allowedRoots, {
    missing: 'Library folder does not exist on the host.',
    notAFolder: 'Library root path must be a folder.',
    notAllowed: 'Permission denied reading library folder.',
    outsideRoots: 'Library root must be inside the allowed host roots.',
    unreadable: 'Could not inspect library folder.',
  });
  if (found.kind !== 'ok') {
    return found;
  }
  const normalizedPath = found.path;

  try {
    await access(normalizedPath, fsConstants.R_OK);
  } catch {
    return {
      kind: 'error',
      message: 'Host does not have read access to that folder.',
      status: 403,
    };
  }

  return { kind: 'ok', path: normalizedPath };
}

/** Checks whether a configured library root path is currently reachable as a readable folder. */
export async function isLibraryFolderOnline(folderPath: string | null): Promise<boolean> {
  if (folderPath === null) {
    return false;
  }
  try {
    const info = await stat(folderPath);
    if (!info.isDirectory()) {
      return false;
    }
    await access(folderPath, fsConstants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/** Reads available and total disk space for `targetPath`, or returns `null` if unavailable. */
export async function readHostDiskSpace(targetPath: string): Promise<DiskSpace | null> {
  try {
    const stats = await statfs(targetPath);
    const totalBytes = Number(stats.blocks) * Number(stats.bsize);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    return {
      freeBytes: Math.max(0, Math.floor(freeBytes)),
      totalBytes: Math.max(0, Math.floor(totalBytes)),
    };
  } catch {
    return null;
  }
}
