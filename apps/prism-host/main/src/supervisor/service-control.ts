import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir as osHomedir } from 'node:os';
import path from 'node:path';

/** Windows Service identifier installed by `PrismHostService.xml`. */
export const WINDOWS_SERVICE_NAME = 'PrismHost';
/** WinSW service wrapper executable installed beside the Windows desktop app. */
export const WINDOWS_SERVICE_EXE = 'PrismHostService.exe';
/** macOS launchd LaunchAgent label installed by the `.pkg` installer. */
export const MACOS_LAUNCH_AGENT_LABEL = 'com.subwai.prism.host';

const LAUNCHCTL_NOT_LOADED_EXIT = 3;

/** Detected OS-managed Prism Host service installation. */
export type InstalledHostService =
  | { kind: 'none' }
  | { kind: 'windows-service'; serviceExePath: string; serviceName: string }
  | { kind: 'macos-launch-agent'; label: string; plistPath: string; uid: number };

/** Output of running a single OS service control command. */
interface ServiceCommandResult {
  exitCode: number;
  stderr: string;
  stdout: string;
}

/** Injectable command runner so tests never invoke real `launchctl` or Windows SCM commands. */
export type ServiceCommandRunner = (
  command: string,
  args: readonly string[],
) => Promise<ServiceCommandResult>;

/** Options for detecting whether Prism Host is installed as an OS service. */
export interface DetectInstalledServiceOptions {
  /** Environment variables (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv;
  /** Desktop app executable path (defaults to `process.execPath`). */
  execPath?: string;
  /** File existence probe injected for unit tests. */
  fileExists?: (filePath: string) => boolean;
  /** POSIX user ID lookup injected for macOS unit tests. */
  getUid?: () => number;
  /** Current user's home directory injected for unit tests. */
  homedir?: string;
  /** Target platform injected for unit tests. */
  platform?: NodeJS.Platform;
}

/** Options for creating an OS service controller. */
export interface CreateHostServiceControllerOptions extends DetectInstalledServiceOptions {
  /** Whether the desktop app already holds Windows administrator rights (injected for tests). */
  isElevated?: () => Promise<boolean>;
  /** Command runner used to invoke WinSW / PowerShell / `launchctl` (injected for tests). */
  runCommand?: ServiceCommandRunner;
}

/** Controls an installed OS-managed Prism Host service (Windows Service or macOS LaunchAgent). */
export interface HostServiceController {
  restartService: () => Promise<void>;
  readonly service: Exclude<InstalledHostService, { kind: 'none' }>;
  startService: () => Promise<void>;
  stopService: () => Promise<void>;
}

/** Default command runner backed by `node:child_process.execFile` with hidden console windows. */
function defaultRunCommand(
  command: string,
  args: readonly string[],
): Promise<ServiceCommandResult> {
  return new Promise((resolve) => {
    execFile(
      command,
      [...args],
      { encoding: 'utf8', windowsHide: true },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ exitCode: 0, stderr, stdout });
          return;
        }
        const exitCode = typeof error.code === 'number' ? error.code : 1;
        resolve({ exitCode, stderr: stderr || error.message, stdout });
      },
    );
  });
}

/** Returns true when the current Windows process holds an elevated Administrator token. */
export async function isWindowsProcessElevated(
  runCommand: ServiceCommandRunner = defaultRunCommand,
): Promise<boolean> {
  // `net session` succeeds (exit 0) only in an elevated Administrator token on Windows.
  const result = await runCommand('net.exe', ['session']);
  return result.exitCode === 0;
}

function formatCommandFailure(action: string, result: ServiceCommandResult): Error {
  const details = result.stderr.trim() || result.stdout.trim() || `exit code ${result.exitCode}`;
  return new Error(`Failed to ${action} Prism Host service: ${details}`);
}

/** Detects a packaged Windows Service (`PrismHost`) or macOS LaunchAgent (`com.subwai.prism.host`). */
export function detectInstalledHostService(
  options: DetectInstalledServiceOptions = {},
): InstalledHostService {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const fileExists = options.fileExists ?? existsSync;
  const execPath = options.execPath ?? process.execPath;

  if (platform === 'win32') {
    const execDir = path.dirname(execPath);
    const programFiles = env.PROGRAMFILES ?? env.ProgramFiles ?? String.raw`C:\Program Files`;
    const candidates = [
      path.resolve(execDir, '..', WINDOWS_SERVICE_EXE),
      path.resolve(execDir, WINDOWS_SERVICE_EXE),
      path.join(programFiles, 'Prism Host', WINDOWS_SERVICE_EXE),
    ];
    const found = candidates.find((candidate) => fileExists(candidate));
    if (found) {
      return {
        kind: 'windows-service',
        serviceExePath: found,
        serviceName: WINDOWS_SERVICE_NAME,
      };
    }
    return { kind: 'none' };
  }

  if (platform === 'darwin') {
    const homedir = options.homedir ?? osHomedir();
    const plistPath = path.join(
      homedir,
      'Library',
      'LaunchAgents',
      `${MACOS_LAUNCH_AGENT_LABEL}.plist`,
    );
    if (fileExists(plistPath)) {
      const uid = options.getUid ? options.getUid() : (process.getuid?.() ?? 0);
      return {
        kind: 'macos-launch-agent',
        label: MACOS_LAUNCH_AGENT_LABEL,
        plistPath,
        uid,
      };
    }
    return { kind: 'none' };
  }

  return { kind: 'none' };
}

function escapePowerShellSingleQuoted(value: string): string {
  return value.replaceAll("'", "''");
}

function createWindowsServiceController(options: {
  isElevated: () => Promise<boolean>;
  runCommand: ServiceCommandRunner;
  service: Extract<InstalledHostService, { kind: 'windows-service' }>;
}): HostServiceController {
  const { isElevated, runCommand, service } = options;

  const runAction = async (action: 'restart' | 'start' | 'stop'): Promise<void> => {
    if (await isElevated()) {
      const direct = await runCommand(service.serviceExePath, [action]);
      if (direct.exitCode !== 0) {
        throw formatCommandFailure(action, direct);
      }
      return;
    }

    // Standard desktop users need a UAC elevation prompt to control the LocalService Windows Service.
    const escapedExe = escapePowerShellSingleQuoted(service.serviceExePath);
    const script = `$p = Start-Process -FilePath '${escapedExe}' -ArgumentList '${action}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode`;
    const elevated = await runCommand('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-WindowStyle',
      'Hidden',
      '-Command',
      script,
    ]);
    if (elevated.exitCode !== 0) {
      throw formatCommandFailure(action, elevated);
    }
  };

  return {
    restartService: () => runAction('restart'),
    service,
    startService: () => runAction('start'),
    stopService: () => runAction('stop'),
  };
}

function createMacosLaunchAgentController(options: {
  runCommand: ServiceCommandRunner;
  service: Extract<InstalledHostService, { kind: 'macos-launch-agent' }>;
}): HostServiceController {
  const { runCommand, service } = options;
  const domain = `gui/${service.uid}`;
  const target = `${domain}/${service.label}`;

  return {
    restartService: async () => {
      const kicked = await runCommand('launchctl', ['kickstart', '-k', target]);
      if (kicked.exitCode === 0) {
        return;
      }
      // If the agent was previously booted out, bootstrap reloads and starts it.
      const bootstrapped = await runCommand('launchctl', ['bootstrap', domain, service.plistPath]);
      if (bootstrapped.exitCode !== 0) {
        throw formatCommandFailure('restart', bootstrapped);
      }
    },
    service,
    startService: async () => {
      const bootstrapped = await runCommand('launchctl', ['bootstrap', domain, service.plistPath]);
      if (bootstrapped.exitCode === 0) {
        return;
      }
      // If the agent is already registered in the GUI domain, kickstart brings it up.
      const kicked = await runCommand('launchctl', ['kickstart', '-k', target]);
      if (kicked.exitCode !== 0) {
        throw formatCommandFailure('start', bootstrapped);
      }
    },
    stopService: async () => {
      const bootedOut = await runCommand('launchctl', ['bootout', target]);
      // Exit code 3 means launchd no longer has the job loaded, so the service is already stopped.
      if (bootedOut.exitCode !== 0 && bootedOut.exitCode !== LAUNCHCTL_NOT_LOADED_EXIT) {
        throw formatCommandFailure('stop', bootedOut);
      }
    },
  };
}

/**
 * Creates an OS service controller when Prism Host is installed as a Windows Service or macOS
 * LaunchAgent, or returns `null` for standalone/dev mode.
 */
export function createHostServiceController(
  options: CreateHostServiceControllerOptions = {},
): HostServiceController | null {
  const service = detectInstalledHostService(options);
  const runCommand = options.runCommand ?? defaultRunCommand;

  switch (service.kind) {
    case 'none': {
      return null;
    }
    case 'windows-service': {
      const isElevated = options.isElevated ?? (() => isWindowsProcessElevated(runCommand));
      return createWindowsServiceController({ isElevated, runCommand, service });
    }
    case 'macos-launch-agent': {
      return createMacosLaunchAgentController({ runCommand, service });
    }
    // No default
  }
}
