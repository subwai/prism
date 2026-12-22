/**
 * Prism Host is one app to the user, whatever part of it runs: the host itself, its Windows
 * service or this tray window. All of them keep their files in a folder named `Prism Host`. A
 * `dev:host-tray` run uses `Prism Host (dev)` instead, so trying out a change never touches the
 * host the user really uses. A `start:host-tray` run uses `Prism Host`, as the installed app does.
 */

const FOLDER_NAME = 'Prism Host';
const DEV_FOLDER_NAME = 'Prism Host (dev)';

/**
 * Whether this is a `dev:host-tray` run. Only that run serves the window from Vite's dev
 * server, and it passes the server's address in `ELECTRON_RENDERER_URL`.
 */
export function isDevelopmentRun(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.ELECTRON_RENDERER_URL);
}

/** Names the folder Prism Host keeps its files in on macOS and Windows. */
export function prismHostFolderName(env: NodeJS.ProcessEnv = process.env): string {
  return isDevelopmentRun(env) ? DEV_FOLDER_NAME : FOLDER_NAME;
}

/** Names the folder in `~/.local/share`, where Linux names folders in lower case. */
export function prismHostLinuxFolderName(env: NodeJS.ProcessEnv = process.env): string {
  return isDevelopmentRun(env) ? 'prism-host-dev' : 'prism-host';
}
