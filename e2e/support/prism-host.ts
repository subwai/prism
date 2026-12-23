import { environmentWithFfmpeg } from './ffmpeg-path.ts';
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);

const BUILT_HOST = path.resolve(import.meta.dirname, '../../out/host-service');
/** Path to the built standalone plain-Node Prism Host entry point. */
const HOST_ENTRY = path.join(BUILT_HOST, 'index.js');
/** Path to the built catalog worker thread spawned by Prism Host. */
const HOST_CATALOG_THREAD = path.join(BUILT_HOST, 'catalog-thread.js');

const DEFAULT_HOST_NAME = 'Smoke Test Host';
const DEFAULT_STARTUP_TIMEOUT_MS = 15_000;
const GRACEFUL_STOP_TIMEOUT_MS = 5000;
const KILL_STOP_TIMEOUT_MS = 3000;

const SETUP_CODE_PATTERN = /Prism Host setup code \(owner\):\s+(?<code>[A-Z0-9-]+)/u;
const LISTENING_PATTERN =
  /listening at (?<origin>https:\/\/[^:\s]+:(?<port>\d+)) \(fingerprint (?<fingerprint>[^)\s]+)\)/u;

/** Isolated temporary photo library on disk for host end-to-end tests. */
export interface TempHostLibrary {
  cleanup: () => Promise<void>;
  libraryDir: string;
  libraryName: string;
  parentDir: string;
  parentLabel: string;
}

/**
 * Builds an isolated temporary photo library with real photos, a real H.264 video, and a nested
 * subfolder so host tests never touch any real user library or catalog.
 */
export async function createTempHostLibrary(options: {
  libraryName: string;
  rootMedia: readonly string[];
  subfolderName: string;
  subfolderPhoto: string;
}): Promise<TempHostLibrary> {
  const rawParent = await mkdtemp(path.join(os.tmpdir(), 'e2e-host-library-'));
  const parentDir = await realpath(rawParent);
  const libraryDir = path.join(parentDir, options.libraryName);
  const subfolderDir = path.join(libraryDir, options.subfolderName);
  await mkdir(subfolderDir, { recursive: true });

  await Promise.all([
    ...options.rootMedia.map((name) =>
      copyFile(require.resolve(`@prism/test-media/${name}`), path.join(libraryDir, name)),
    ),
    copyFile(
      require.resolve('@prism/test-media/portrait.jpg'),
      path.join(subfolderDir, options.subfolderPhoto),
    ),
  ]);

  return {
    cleanup: async () => {
      await rm(parentDir, { force: true, maxRetries: 5, recursive: true });
    },
    libraryDir,
    libraryName: options.libraryName,
    parentDir,
    parentLabel: path.basename(parentDir),
  };
}

/** Options for spawning a real built `out/host-service/index.js` process in an end-to-end test. */
export interface SpawnedHostOptions {
  /** Allowed browse roots passed via `--browse-root` so the host never exposes real user disks. */
  allowedBrowseRoots: readonly string[];
  /** Friendly display name passed via `--name`. */
  name?: string;
  /** Maximum time to wait for the host to print its setup code and listening address. */
  startupTimeoutMs?: number;
}

/** Handle to a running `out/host-service/index.js` process and its isolated temporary data folder. */
export interface SpawnedPrismHost {
  /** Temporary SSD data folder holding `host.db`, catalog, thumbnails, and snapshots. */
  readonly dataDir: string;
  /** Host TLS public key fingerprint printed on startup. */
  readonly fingerprint: string;
  /** Bound loopback host (`127.0.0.1`). */
  readonly host: string;
  /** Display name passed to the host process. */
  readonly name: string;
  /** Bound HTTPS origin (`https://127.0.0.1:<port>`). */
  readonly origin: string;
  /** Ephemeral TCP port allocated by the OS (`--port 0`). */
  readonly port: number;
  /** One-time owner setup code printed on first boot. */
  readonly setupCode: string;
  /** Captured stdout and stderr output from the host process for diagnostics. */
  output: () => string;
  /** Stops the host process without deleting `dataDir` (useful for testing offline browsing). */
  stopProcess: () => Promise<void>;
  /** Stops the host process (if still running) and deletes `dataDir`. Safe to call more than once. */
  stop: () => Promise<void>;
}

interface ParsedStartupInfo {
  fingerprint: string;
  origin: string;
  port: number;
  setupCode: string;
}

function assertHostBuildExists(): void {
  if (!existsSync(HOST_ENTRY) || !existsSync(HOST_CATALOG_THREAD)) {
    throw new Error(
      'Build Prism Host before running host end-to-end tests: pnpm turbo build -F @prism/host-service',
    );
  }
}

function parseStartupInfo(combinedOutput: string): ParsedStartupInfo | null {
  const codeGroups = SETUP_CODE_PATTERN.exec(combinedOutput)?.groups;
  const listenGroups = LISTENING_PATTERN.exec(combinedOutput)?.groups;
  const setupCode = codeGroups?.code;
  const origin = listenGroups?.origin;
  const rawPort = listenGroups?.port;
  const fingerprint = listenGroups?.fingerprint;
  if (!setupCode || !origin || !rawPort || !fingerprint) {
    return null;
  }
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port <= 0) {
    return null;
  }
  return { fingerprint, origin, port, setupCode };
}

function waitForProcessExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.off('close', onClose);
      resolve(false);
    }, timeoutMs);
    function onClose(): void {
      clearTimeout(timer);
      resolve(true);
    }
    child.once('close', onClose);
  });
}

async function terminateProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  child.kill('SIGTERM');
  if (await waitForProcessExit(child, GRACEFUL_STOP_TIMEOUT_MS)) {
    return;
  }
  child.kill('SIGKILL');
  await waitForProcessExit(child, KILL_STOP_TIMEOUT_MS);
}

function waitForHostStartup(
  child: ChildProcess,
  getOutput: () => string,
  timeoutMs: number,
): Promise<ParsedStartupInfo> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      fail(`Timed out after ${timeoutMs} ms waiting for Prism Host to start.`);
    }, timeoutMs);

    function cleanup(): void {
      clearTimeout(timer);
      child.stdout?.off('data', onData);
      child.stderr?.off('data', onData);
      child.off('error', onError);
      child.off('close', onClose);
    }

    function fail(message: string): void {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(new Error(`${message}\nHost output:\n${getOutput()}`));
    }

    function onData(): void {
      const parsed = parseStartupInfo(getOutput());
      if (parsed && !settled) {
        settled = true;
        cleanup();
        resolve(parsed);
      }
    }

    function onError(error: Error): void {
      fail(`Failed to spawn Prism Host: ${error.message}`);
    }

    function onClose(code: number | null, signal: NodeJS.Signals | null): void {
      fail(
        `Prism Host exited before printing its setup code and bound port (code=${String(code)}, signal=${String(signal)}).`,
      );
    }

    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('error', onError);
    child.once('close', onClose);
    onData();
  });
}

/**
 * Spawns the built standalone `out/host-service/index.js` process against a fresh temporary
 * `dataDir` on `127.0.0.1:0` with mDNS and router port mapping disabled. Call `stop()` in a `finally` block so
 * the process and temporary folder are always cleaned up.
 */
export async function startSpawnedHost(options: SpawnedHostOptions): Promise<SpawnedPrismHost> {
  assertHostBuildExists();
  const name = options.name ?? DEFAULT_HOST_NAME;
  const startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'e2e-host-data-'));

  const args = [
    HOST_ENTRY,
    '--data-dir',
    dataDir,
    '--host',
    '127.0.0.1',
    '--port',
    '0',
    '--name',
    name,
    '--no-mdns',
    '--no-remote-access',
    ...options.allowedBrowseRoots.flatMap((root) => ['--browse-root', path.resolve(root)]),
  ];

  const child = spawn(process.execPath, args, {
    env: {
      ...environmentWithFfmpeg(),
      DEBUG: process.env.DEBUG ?? 'prism:host:*',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const chunks: string[] = [];
  const collect = (chunk: Buffer) => {
    const text = chunk.toString('utf8');
    chunks.push(text);
    if (process.env.DEBUG) {
      process.stderr.write(text);
    }
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);

  const output = () => chunks.join('');
  let removedDataDir = false;

  const stopProcess = async () => {
    await terminateProcess(child);
  };

  const stop = async () => {
    await stopProcess();
    if (!removedDataDir) {
      removedDataDir = true;
      await rm(dataDir, { force: true, maxRetries: 5, recursive: true });
    }
  };

  try {
    const startup = await waitForHostStartup(child, output, startupTimeoutMs);
    return {
      dataDir,
      fingerprint: startup.fingerprint,
      host: '127.0.0.1',
      name,
      origin: startup.origin,
      output,
      port: startup.port,
      setupCode: startup.setupCode,
      stop,
      stopProcess,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
