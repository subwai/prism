import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);

/**
 * Returns this process's environment with `ffmpeg-static`'s folder first on `PATH`. Prism Host
 * makes video stills with the ffmpeg on its path, which its installers bundle; this finds it the
 * same build. The package's types declare an ES default export, but it is a CommonJS module whose
 * export is the path itself.
 */
export function environmentWithFfmpeg(): NodeJS.ProcessEnv {
  const ffmpegPath = require('ffmpeg-static') as string | null;
  if (ffmpegPath === null) {
    throw new Error('ffmpeg-static has no ffmpeg for this computer.');
  }
  return {
    ...process.env,
    PATH: [path.dirname(ffmpegPath), process.env.PATH].join(path.delimiter),
  };
}
