import { developmentEnvironment } from './development-app.ts';
import { resolveConfig } from 'electron-vite';
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { promisify } from 'node:util';
import { build, createServer, type InlineConfig, mergeConfig } from 'vite';

/** Settings for running an Electron app in development with Vite watchers and HMR. */
export interface ElectronDevOptions {
  /** Path passed as Electron's app entry argument (for example `.` or `out/host-desktop/main/index.js`). */
  entry: string;
  /** Path to the Electron executable to launch. */
  executable: string;
  /** Path to the main process's `electron.vite.config.ts`. */
  mainConfigFile: string;
  /** Path to the preload script's `electron.vite.config.ts`. */
  preloadConfigFile: string;
  /** Path to the renderer's `vite.config.ts`. */
  rendererConfigFile: string;
  /** Extra plain-Vite configs to build and watch; a rebuild restarts Electron. */
  watchedBuilds?: readonly string[];
}

// `process.argv` starts with Node and the script path; the rest is passed on to Electron.
const ARGUMENT_OFFSET = 2;
const EXIT_ERROR = 1;
const EXIT_OK = 0;
const SHUTDOWN_TIMEOUT = 3000;
const run = promisify(execFile);

function reportError(error: unknown): void {
  process.stderr.write(`${String(error)}\n`);
}

/**
 * Stops `child` and waits for it to exit. On Windows, `child.kill()` terminates only the Electron
 * process and leaves spawned child processes (such as a managed Prism Host) alive, so `taskkill /t`
 * tears down the whole process tree. Elsewhere `SIGTERM` lets Electron run `before-quit` first.
 */
async function terminateChild(child: ChildProcess): Promise<void> {
  const exited = once(child, 'exit');
  const timeout = setTimeout(() => child.kill('SIGKILL'), SHUTDOWN_TIMEOUT);
  if (process.platform === 'win32' && child.pid !== undefined) {
    await run('taskkill', ['/pid', String(child.pid), '/t', '/f']).catch(() => {
      child.kill();
    });
  } else {
    child.kill();
  }
  await exited;
  clearTimeout(timeout);
}

async function resolveProcessConfig(
  configFile: string,
  section: 'main' | 'preload',
): Promise<InlineConfig> {
  const { config } = await resolveConfig(
    {
      build: { watch: {} },
      configFile: path.resolve(configFile),
      ignoreConfigWarning: true,
    },
    'serve',
  );
  const processConfig = config?.[section];
  if (!processConfig) {
    throw new Error(`Expected ${section} build configuration in ${configFile}`);
  }
  return processConfig;
}

/**
 * Serves the renderer with Vite, builds and watches the Electron main, preload, and any extra
 * companion bundles, and restarts Electron or reloads the window when they rebuild.
 */
export async function runElectronDev(options: ElectronDevOptions): Promise<void> {
  const server = await createServer({
    configFile: path.resolve(options.rendererConfigFile),
  });
  const watchers: { close: () => Promise<void> }[] = [];
  let electron: ChildProcess | false = false;
  let restarts = Promise.resolve();
  let stopping = false;

  async function stopElectron(): Promise<void> {
    const child = electron;
    electron = false;
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    await terminateChild(child);
  }

  async function shutdown(code: number): Promise<void> {
    if (stopping) {
      return;
    }
    stopping = true;
    await restarts.catch(reportError);
    await stopElectron();
    await Promise.all(watchers.map((watcher) => watcher.close()));
    await server.close();
    process.exitCode = code;
  }

  function launchElectron(): void {
    if (stopping) {
      return;
    }
    const rendererUrl = server.resolvedUrls?.local.at(0);
    if (!rendererUrl) {
      throw new Error('Renderer dev server has no local URL');
    }
    const child = spawn(
      options.executable,
      [options.entry, ...process.argv.slice(ARGUMENT_OFFSET)],
      {
        env: {
          ...developmentEnvironment(),
          ELECTRON_RENDERER_URL: rendererUrl,
        },
        stdio: 'inherit',
      },
    );
    electron = child;
    child.once('error', (error) => {
      reportError(error);
      shutdown(EXIT_ERROR);
    });
    child.once('exit', (code) => {
      if (electron === child) {
        shutdown(code ?? EXIT_ERROR);
      }
    });
  }

  function restartElectron(): Promise<void> {
    restarts = restarts.then(stopElectron).then(launchElectron);
    return restarts;
  }

  /** Builds `config` and keeps rebuilding it on changes; resolves once the first build is done. */
  async function buildAndWatch(config: InlineConfig, onRebuild: () => void): Promise<void> {
    let ready = false;
    let markReady: (() => void) | undefined;
    let failInitial: ((error: unknown) => void) | undefined;
    const initialBuild = new Promise<void>((resolve, reject) => {
      markReady = resolve;
      failInitial = reject;
    });
    const watcher = await build(
      mergeConfig(config, {
        plugins: [
          {
            closeBundle(error?: Error): void {
              if (error) {
                if (!ready) {
                  failInitial?.(error);
                }
                return;
              }
              if (ready) {
                onRebuild();
              } else {
                ready = true;
                markReady?.();
              }
            },
            name: 'electron-development-reload',
          },
        ],
      }),
    );
    if (!('close' in watcher)) {
      throw new Error('Expected a build watcher');
    }
    watchers.push(watcher);
    await initialBuild;
  }

  process.once('SIGINT', () => {
    shutdown(EXIT_OK);
  });
  process.once('SIGTERM', () => {
    shutdown(EXIT_OK);
  });

  try {
    await server.listen();
    server.printUrls();
    const [mainConfig, preloadConfig] = await Promise.all([
      resolveProcessConfig(options.mainConfigFile, 'main'),
      resolveProcessConfig(options.preloadConfigFile, 'preload'),
    ]);
    await buildAndWatch(mainConfig, () => {
      restartElectron();
    });
    await buildAndWatch(preloadConfig, () => {
      server.ws.send({ type: 'full-reload' });
    });
    await Promise.all(
      (options.watchedBuilds ?? []).map((configFile) =>
        buildAndWatch(
          {
            build: { watch: {} },
            configFile: path.resolve(configFile),
          },
          () => {
            restartElectron();
          },
        ),
      ),
    );
    await restartElectron();
  } catch (error) {
    reportError(error);
    await shutdown(EXIT_ERROR);
  }
}
