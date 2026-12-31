import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

/** Windows Service identifier installed by `PrismHostService.xml`. */
export const WINDOWS_SERVICE_NAME = 'PrismHost';
/** WinSW service wrapper executable installed beside the Windows desktop app. */
export const WINDOWS_SERVICE_EXE = 'PrismHostService.exe';

/** Detected OS-managed Prism Host service installation. */
export type InstalledHostService =
  | { kind: 'none' }
  | { kind: 'windows-service'; serviceExePath: string; serviceName: string };

/** Output of running a single OS service control command. */
interface ServiceCommandResult {
  exitCode: number;
  stderr: string;
  stdout: string;
}

/** Injectable command runner so tests never invoke real Windows SCM commands. */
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
  /** Target platform injected for unit tests. */
  platform?: NodeJS.Platform;
}

/** Options for creating an OS service controller. */
export interface CreateHostServiceControllerOptions extends DetectInstalledServiceOptions {
  /** Whether the desktop app already holds Windows administrator rights (injected for tests). */
  isElevated?: () => Promise<boolean>;
  /** Command runner used to invoke WinSW / PowerShell (injected for tests). */
  runCommand?: ServiceCommandRunner;
}

/** Controls an installed OS-managed Prism Host service (Windows Service). */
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

/**
 * Detects a packaged Windows Service (`PrismHost`).
 * On macOS, Prism Host spawns and stops its bundled host directly from the menu-bar app, so no
 * separate OS service controller is used there.
 */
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

/**
 * Creates an OS service controller when Prism Host is installed as a Windows Service, or returns
 * `null` on macOS and in standalone/dev mode.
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
    // No default
  }
}
