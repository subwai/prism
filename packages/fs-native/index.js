import { createRequire } from 'node:module';

/** The addon `scripts/build-rust-addon.ts` builds for this system. */
const FILES = {
  darwin: 'fs-native.darwin-universal.node',
  linux: `fs-native.linux-${process.arch}-gnu.node`,
  win32: `fs-native.win32-${process.arch}-msvc.node`,
};

let addon;
let loadError;
try {
  addon = createRequire(import.meta.url)(`./${FILES[process.platform]}`);
} catch (error) {
  loadError = error;
}

function unbuiltError() {
  return new Error('The fs-native addon is not built for this system.', { cause: loadError });
}

function unbuilt() {
  return Promise.reject(unbuiltError());
}

function systemError(failure) {
  const error = new Error(failure.message);
  error.code = failure.code;
  return error;
}

export async function moveWithoutReplacing(source, target) {
  if (!addon) {
    return unbuilt();
  }
  const failure = await addon.moveWithoutReplacing(source, target);
  if (failure) {
    throw systemError(failure);
  }
}

export async function copyFileMetadata(source, target) {
  if (!addon) {
    return unbuilt();
  }
  const failure = await addon.copyFileMetadata(source, target);
  if (failure) {
    throw systemError(failure);
  }
}

export async function flushFolder(folder) {
  if (!addon) {
    return unbuilt();
  }
  const failure = await addon.flushFolder(folder);
  if (failure) {
    throw systemError(failure);
  }
}

export async function listDirectory(dir) {
  if (!addon) {
    return unbuilt();
  }
  const result = await addon.listDirectory(dir);
  if (result.error) {
    throw systemError(result.error);
  }
  return result.entries;
}

export async function volumeIdentity(dir) {
  if (!addon) {
    return unbuilt();
  }
  const result = await addon.volumeIdentity(dir);
  if (result.error) {
    throw systemError(result.error);
  }
  return result.identity;
}

export async function readFileId(file) {
  if (!addon) {
    return unbuilt();
  }
  const result = await addon.readFileId(file);
  if (result.error) {
    throw systemError(result.error);
  }
  return result.fileId;
}

/** Thrown when a file can't be opened under the write lock because someone else is writing it. */
export class FileInUseError extends Error {
  code = 'EBUSY';

  constructor(message) {
    super(message);
    this.name = 'FileInUseError';
  }
}

/** Resolves with what the addon's call on a locked file gave, or throws its failure. */
async function outcomeOf(call) {
  const outcome = await call;
  if (outcome.error) {
    throw systemError(outcome.error);
  }
  return outcome;
}

/**
 * The JavaScript face of the addon's `LockedFile`, which turns its failures into thrown errors
 * and reads and writes as Node's `FileHandle` does, so code written for one takes the other.
 */
function lockedFileFrom(file) {
  return {
    close: async () => {
      await outcomeOf(file.close());
    },
    read: async (buffer, offset, length, position) => {
      const { bytes } = await outcomeOf(file.read(position, length));
      bytes.copy(buffer, offset);
      return { buffer, bytesRead: bytes.length };
    },
    setModifiedTime: async (mtimeMs) => {
      await outcomeOf(file.setModifiedTime(mtimeMs));
    },
    stat: async () => (await outcomeOf(file.stat())).stats,
    sync: async () => {
      await outcomeOf(file.flushToDisk());
    },
    write: async (buffer, offset, length, position) => {
      const bytes = Buffer.from(buffer.buffer, buffer.byteOffset + offset, length);
      await outcomeOf(file.write(position, bytes));
      return { buffer, bytesWritten: length };
    },
  };
}

export async function openWithWriteLock(file) {
  if (!addon) {
    return unbuilt();
  }
  const result = await addon.openWithWriteLock(file);
  if (result.error?.code === 'EBUSY') {
    throw new FileInUseError(result.error.message);
  }
  if (result.error) {
    throw systemError(result.error);
  }
  return lockedFileFrom(result.file);
}

/**
 * The JavaScript face of the addon's `SystemSleepGuard`, exposing `isActive` and a bound `release`
 * method while keeping the native handle alive until released or garbage-collected.
 */
function sleepGuardFrom(guard) {
  return {
    get isActive() {
      return guard.isActive;
    },
    release: () => {
      guard.release();
    },
  };
}

export function preventSystemSleep(reason) {
  if (!addon) {
    throw unbuiltError();
  }
  const result = addon.preventSystemSleep(reason);
  if (result.error) {
    throw systemError(result.error);
  }
  return sleepGuardFrom(result.guard);
}

export function canAuthenticateUser() {
  if (!addon) {
    return false;
  }
  return addon.canAuthenticateUser();
}

export async function authenticateUser(reason) {
  if (!addon) {
    return unbuilt();
  }
  return await addon.authenticateUser(reason);
}
