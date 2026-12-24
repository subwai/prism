import path from 'node:path';

/** What a system calls an app's folder: macOS and Windows by its name, Linux in lower case. */
export interface AppFolderNames {
  linux: string;
  macAndWindows: string;
}

/**
 * The folder a program run by this user keeps its files in unless told otherwise. The desktop app
 * looks for the host's files here, so both work it out the same way.
 */
export function defaultDataFolder(options: {
  env: NodeJS.ProcessEnv;
  homedir: string;
  names: AppFolderNames;
  platform: NodeJS.Platform;
}): string {
  const { env, homedir, names, platform } = options;
  switch (platform) {
    case 'darwin': {
      return path.join(homedir, 'Library', 'Application Support', names.macAndWindows);
    }
    case 'win32': {
      const localAppData = env.LOCALAPPDATA ?? path.join(homedir, 'AppData', 'Local');
      return path.join(localAppData, names.macAndWindows);
    }
    default: {
      const xdgDataHome = env.XDG_DATA_HOME ?? path.join(homedir, '.local', 'share');
      return path.join(xdgDataHome, names.linux);
    }
  }
}
