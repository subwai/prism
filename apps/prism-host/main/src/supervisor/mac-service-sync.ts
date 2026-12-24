import { MACOS_LAUNCH_AGENT_LABEL } from '#supervisor/service-control';
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { homedir as osHomedir } from 'node:os';
import path from 'node:path';

/** Minimal command runner used to reload a changed macOS LaunchAgent plist. */
type LaunchctlRunner = (args: readonly string[]) => Promise<number>;

function defaultRunLaunchctl(args: readonly string[]): Promise<number> {
  return new Promise((resolve) => {
    execFile('launchctl', [...args], { encoding: 'utf8' }, (error) => {
      if (!error) {
        resolve(0);
        return;
      }
      resolve(typeof error.code === 'number' ? error.code : 1);
    });
  });
}

/** Options for refreshing the macOS LaunchAgent after `Prism Host.app` auto-updates. */
export interface SyncMacLaunchAgentOptions {
  /** Version of the running `Prism Host.app` bundle (`app.getVersion()`). */
  appVersion: string;
  /** Copy helper injected for tests. */
  copyFile?: (source: string, destination: string) => void;
  /** File existence check injected for tests. */
  fileExists?: (filePath: string) => boolean;
  /** Current user's UID injected for tests. */
  getUid?: () => number;
  /** Current user's home directory injected for tests. */
  homedir?: string;
  /** Whether the desktop app is packaged. */
  isPackaged: boolean;
  /** Platform injected for tests. */
  platform?: NodeJS.Platform;
  /** File reader injected for tests. */
  readFile?: (filePath: string) => string;
  /** `process.resourcesPath` containing `host/com.subwai.prism.host.plist`. */
  resourcesPath: string;
  /** Restarts the connected external host service through the supervisor. */
  restartService: () => Promise<void>;
  /** Command runner for `launchctl` injected for tests. */
  runLaunchctl?: LaunchctlRunner;
  /** Version reported by the currently connected host service (`status.prismVersion`). */
  runningHostVersion: string;
  /** True when the desktop app spawned the host child itself rather than attaching to launchd. */
  startedByApp: boolean;
}

/**
 * After Squirrel.Mac swaps `/Applications/Prism Host.app`, the background LaunchAgent keeps
 * running the previous Node process in memory until restarted. When the connected LaunchAgent
 * reports a different `prismVersion` than the updated app bundle, this refreshes the user's
 * LaunchAgent plist if it changed and restarts the agent so both halves stay on the same version.
 * Returns `true` if a restart was triggered.
 */
export async function syncMacLaunchAgentAfterUpdate(
  options: SyncMacLaunchAgentOptions,
): Promise<boolean> {
  const platform = options.platform ?? process.platform;
  if (
    platform !== 'darwin' ||
    !options.isPackaged ||
    options.startedByApp ||
    options.runningHostVersion === options.appVersion
  ) {
    return false;
  }

  const fileExists = options.fileExists ?? existsSync;
  const readFile = options.readFile ?? ((filePath: string) => readFileSync(filePath, 'utf8'));
  const copyFile = options.copyFile ?? copyFileSync;
  const runLaunchctl = options.runLaunchctl ?? defaultRunLaunchctl;
  const homedir = options.homedir ?? osHomedir();
  const uid = options.getUid ? options.getUid() : (process.getuid?.() ?? 0);

  const installedPlist = path.join(
    homedir,
    'Library',
    'LaunchAgents',
    `${MACOS_LAUNCH_AGENT_LABEL}.plist`,
  );
  if (!fileExists(installedPlist)) {
    return false;
  }

  const bundledPlist = path.join(
    options.resourcesPath,
    'host',
    `${MACOS_LAUNCH_AGENT_LABEL}.plist`,
  );
  if (fileExists(bundledPlist) && readFile(bundledPlist) !== readFile(installedPlist)) {
    copyFile(bundledPlist, installedPlist);
    const domain = `gui/${uid}`;
    await runLaunchctl(['bootout', `${domain}/${MACOS_LAUNCH_AGENT_LABEL}`]);
    await runLaunchctl(['bootstrap', domain, installedPlist]);
    return true;
  }

  await options.restartService();
  return true;
}
