import type { DiskSpace } from '@prism/sync';
import { constants as fsConstants } from 'node:fs';
import { access, realpath, stat, statfs } from 'node:fs/promises';
import path from 'node:path';

export interface BrowseHostFoldersOptions {
  /** Optional sandbox roots (for Docker volumes or deterministic tests). */
  allowedRoots?: readonly string[];
}

export type ValidateLibraryRootResult =
  | { kind: 'ok'; path: string }
  | { kind: 'error'; message: string; status: number };

/** Extracts a Node `errno` code string from an unknown thrown value, or returns `null`. */
export function getFsErrorCode(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error as { code?: unknown };
    return typeof code === 'string' ? code : null;
  }
  return null;
}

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
export async function isWithinAllowedRoots(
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

/** Validates that a candidate library root path is safe, exists, and is a readable folder. */
export async function validateLibraryRootPath(
  rawPath: string,
  options: BrowseHostFoldersOptions = {},
): Promise<ValidateLibraryRootResult> {
  const validated = validateHostDiskPath(rawPath);
  if (validated.kind !== 'ok') {
    return { kind: 'error', message: validated.reason, status: 400 };
  }
  const { normalizedPath } = validated;

  if (!(await isWithinAllowedRoots(normalizedPath, options.allowedRoots))) {
    return {
      kind: 'error',
      message: 'Library root must be inside the allowed host roots.',
      status: 403,
    };
  }

  let info;
  try {
    info = await stat(normalizedPath);
  } catch (error) {
    const code = getFsErrorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { kind: 'error', message: 'Library folder does not exist on the host.', status: 404 };
    }
    if (code === 'EACCES' || code === 'EPERM') {
      return { kind: 'error', message: 'Permission denied reading library folder.', status: 403 };
    }
    return { kind: 'error', message: 'Could not inspect library folder.', status: 500 };
  }

  if (!info.isDirectory()) {
    return { kind: 'error', message: 'Library root path must be a folder.', status: 400 };
  }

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
