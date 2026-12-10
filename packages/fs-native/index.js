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

export async function moveWithoutReplacing(source, target) {
  if (!addon) {
    return unbuilt();
  }
  const failure = await addon.moveWithoutReplacing(source, target);
  if (failure) {
    const error = new Error(failure.message);
    error.code = failure.code;
    throw error;
  }
}
