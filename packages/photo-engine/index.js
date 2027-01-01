import { createRequire } from 'node:module';

/** The addon `scripts/build-rust-addon.ts` builds for this system. */
const FILES = {
  darwin: 'photo-engine.darwin-universal.node',
  linux: `photo-engine.linux-${process.arch}-gnu.node`,
  win32: `photo-engine.win32-${process.arch}-msvc.node`,
};

let addon;
let loadError;
try {
  addon = createRequire(import.meta.url)(`./${FILES[process.platform]}`);
} catch (error) {
  loadError = error;
}

/** The loaded addon, or throws why it couldn't load. */
function loaded() {
  if (!addon) {
    throw new Error('The photo-engine addon is not built for this system.', { cause: loadError });
  }
  return addon;
}

export async function gpuStatus() {
  return await loaded().gpuStatus();
}

export async function extractRawPreview(rawBytes) {
  return await loaded().extractRawPreview(rawBytes);
}

export async function renderPhoto(inputBytes, options) {
  return await loaded().renderPhoto(inputBytes, options);
}
