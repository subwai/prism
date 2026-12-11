import { createRequire } from 'node:module';

/** The addon `scripts/build.ts` builds for this system. */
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

function unbuilt() {
  return Promise.reject(
    new Error('The fs-native addon is not built for this system.', { cause: loadError }),
  );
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
