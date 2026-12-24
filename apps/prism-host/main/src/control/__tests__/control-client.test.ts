import {
  ControlEventStream,
  type HostControlApiError,
  HostControlClient,
} from '#control/control-client';
import { resolveHostDataDir } from '#data-dir';
import { startPrismHost } from '@prism/host-service';
import {
  CONTROL_FILE_NAME,
  type HostControlEvent,
  readControlFile,
} from '@prism/host-service/control';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for condition.');
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 25);
    });
  }
}

describe('resolveHostDataDir', () => {
  it('honors precedence: CLI flag > env var > Windows service control.json > OS default', () => {
    expect(
      resolveHostDataDir({
        argv: ['--data-dir', '/custom/cli-dir'],
        env: { PRISM_HOST_DATA_DIR: '/custom/env-dir' },
        platform: 'linux',
      }),
    ).toBe(path.resolve('/custom/cli-dir'));

    expect(
      resolveHostDataDir({
        argv: ['--data-dir=/custom/eq-dir'],
        env: {},
        platform: 'linux',
      }),
    ).toBe(path.resolve('/custom/eq-dir'));

    expect(
      resolveHostDataDir({
        argv: [],
        env: { PRISM_HOST_DATA_DIR: '/custom/env-dir' },
        platform: 'darwin',
      }),
    ).toBe(path.resolve('/custom/env-dir'));

    const programData = String.raw`C:\ProgramData`;
    const userHome = String.raw`C:\Users\test`;
    const localAppData = String.raw`C:\Users\test\AppData\Local`;
    const expectedServiceDataDir = path.join(programData, 'Prism Host', 'data');

    expect(
      resolveHostDataDir({
        argv: [],
        env: { LOCALAPPDATA: localAppData, PROGRAMDATA: programData },
        fileExists: (candidate) =>
          candidate === path.join(expectedServiceDataDir, CONTROL_FILE_NAME),
        homedir: userHome,
        platform: 'win32',
      }),
    ).toBe(path.resolve(expectedServiceDataDir));

    expect(
      resolveHostDataDir({
        argv: [],
        env: { LOCALAPPDATA: localAppData, PROGRAMDATA: programData },
        fileExists: () => false,
        homedir: userHome,
        platform: 'win32',
      }),
    ).toBe(path.resolve(path.join(localAppData, 'Prism Host')));

    expect(
      resolveHostDataDir({
        argv: [],
        env: {},
        homedir: '/Users/alice',
        platform: 'darwin',
      }),
    ).toBe(path.resolve('/Users/alice/Library/Application Support/Prism Host'));
  });

  it('keeps a dev:host run in a folder of its own, even where the service is installed', () => {
    const programData = String.raw`C:\ProgramData`;
    const localAppData = String.raw`C:\Users\test\AppData\Local`;
    const devRun = { ELECTRON_RENDERER_URL: 'http://localhost:5173/' };

    expect(
      resolveHostDataDir({
        argv: [],
        env: { ...devRun, LOCALAPPDATA: localAppData, PROGRAMDATA: programData },
        fileExists: () => true,
        homedir: String.raw`C:\Users\test`,
        platform: 'win32',
      }),
    ).toBe(path.resolve(path.join(localAppData, 'Prism Host (dev)')));
    expect(
      resolveHostDataDir({ argv: [], env: devRun, homedir: '/Users/alice', platform: 'darwin' }),
    ).toBe(path.resolve('/Users/alice/Library/Application Support/Prism Host (dev)'));
  });
});

describe('HostControlClient and ControlEventStream against loopback PrismHost', () => {
  it('authenticates via control.json and calls status, logs, pairing, folders, settings, and shutdown', async () => {
    const dataDir = makeTempDir('prism-host-app-data-');
    const libraryDir = makeTempDir('prism-host-app-library-');
    mkdirSync(path.join(libraryDir, 'Trips'), { recursive: true });

    let shutdownRequested = false;
    const host = await startPrismHost({
      allowedBrowseRoots: [libraryDir],
      announce: false,
      controlServer: true,
      dataDir,
      host: '127.0.0.1',
      name: 'Test Host',
      onShutdownRequest: () => {
        shutdownRequested = true;
      },
      port: 0,
      remoteAccess: false,
    });

    try {
      const client = HostControlClient.fromDataDir(dataDir);
      expect(client).not.toBeNull();
      if (!client) {
        return;
      }

      const wrongTokenClient = new HostControlClient({
        ...client.connection,
        token: '0'.repeat(64),
      });
      await expect(wrongTokenClient.getStatus()).rejects.toMatchObject({
        name: 'HostControlApiError',
        status: 401,
      } satisfies Partial<HostControlApiError>);

      const status = await client.getStatus();
      expect(status.name).toBe('Test Host');
      expect(status.restartRequired).toBe(false);

      const initialLogs = await client.getLogs();
      expect(initialLogs.length).toBeGreaterThan(0);

      const opened = await client.openPairingWindow({ role: 'member' });
      expect(opened.role).toBe('member');
      expect(opened.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/u);
      const closed = await client.closePairingWindow();
      expect(closed.closed).toBe(true);

      const reset = await client.resetOwnership();
      expect(reset.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/u);

      const browsed = await client.browseFolders(libraryDir);
      expect(browsed.currentPath).toBe(libraryDir);
      expect(browsed.entries.some((entry) => entry.name === 'Trips')).toBe(true);

      const rootResult = await client.setLibraryRoot(libraryDir);
      expect(rootResult.libraryRootPath).toBe(libraryDir);

      expect(await client.clearThumbnails()).toEqual({ cleared: true });

      const liveUpdate = await client.updateSettings({
        announce: false,
        keepAwake: 'always',
        name: 'Renamed Test Host',
      });
      expect(liveUpdate.settings.name).toBe('Renamed Test Host');
      expect(liveUpdate.settings.keepAwake).toBe('always');
      expect(liveUpdate.restartRequired).toBe(false);

      const portUpdate = await client.updateSettings({ port: 9443 });
      expect(portUpdate.restartRequired).toBe(true);

      const shutdown = await client.requestShutdown();
      expect(shutdown.shuttingDown).toBe(true);
      await waitFor(() => shutdownRequested);
    } finally {
      await host.close();
    }
  });

  it('streams live NDJSON events and reconnects cleanly after the host restarts on a new port', async () => {
    const dataDir = makeTempDir('prism-host-app-stream-');
    let host = await startPrismHost({
      announce: false,
      controlHeartbeatIntervalMs: 50,
      controlServer: true,
      dataDir,
      host: '127.0.0.1',
      name: 'Stream One',
      port: 0,
      remoteAccess: false,
    });

    const events: HostControlEvent[] = [];
    let disconnectCount = 0;
    const stream = new ControlEventStream({
      getConnection: () => readControlFile(dataDir),
      initialRetryDelayMs: 30,
      maxRetryDelayMs: 100,
      onDisconnected: () => {
        disconnectCount += 1;
      },
      onEvent: (event) => {
        events.push(event);
      },
    });

    try {
      stream.start();
      await waitFor(() => events.some((event) => event.kind === 'status'));

      host.logBuffer.info('server', 'before restart log');
      await waitFor(() =>
        events.some(
          (event) => event.kind === 'log' && event.entry.message === 'before restart log',
        ),
      );

      await host.close();
      await waitFor(() => disconnectCount > 0);

      host = await startPrismHost({
        announce: false,
        controlHeartbeatIntervalMs: 50,
        controlServer: true,
        dataDir,
        host: '127.0.0.1',
        name: 'Stream Two',
        port: 0,
        remoteAccess: false,
      });

      await waitFor(() => events.filter((event) => event.kind === 'status').length >= 2);
      host.logBuffer.info('server', 'after restart log');
      await waitFor(() =>
        events.some((event) => event.kind === 'log' && event.entry.message === 'after restart log'),
      );
    } finally {
      stream.stop();
      await host.close();
    }
  });
});
