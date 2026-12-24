import { resolveHostDataDir, resolveHostDirectories } from '#data-dir';
import { WINDOWS_SERVICE_EXE } from '#supervisor/service-control';
import { CONTROL_FILE_NAME } from '@prism/host-service/control';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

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

describe('resolveHostDirectories', () => {
  it('honors explicit --control-dir and PRISM_HOST_CONTROL_DIR over defaults and service dirs', () => {
    const programData = String.raw`C:\ProgramData`;
    const programFiles = String.raw`C:\Program Files`;
    const serviceExe = path.join(programFiles, 'Prism Host', WINDOWS_SERVICE_EXE);

    expect(
      resolveHostDirectories({
        argv: ['--control-dir', '/override/control'],
        env: {
          PRISM_HOST_CONTROL_DIR: '/env/control',
          PROGRAMDATA: programData,
          PROGRAMFILES: programFiles,
        },
        fileExists: (candidate) => candidate === serviceExe,
        platform: 'win32',
      }),
    ).toEqual({
      controlDir: path.resolve('/override/control'),
      dataDir: path.resolve(path.join(programData, 'Prism Host', 'data')),
      isExplicitDataDir: false,
    });

    expect(
      resolveHostDirectories({
        argv: ['--control-dir=/eq/control'],
        env: {},
        homedir: '/Users/alice',
        platform: 'darwin',
      }),
    ).toEqual({
      controlDir: path.resolve('/eq/control'),
      dataDir: path.resolve('/Users/alice/Library/Application Support/Prism Host'),
      isExplicitDataDir: false,
    });
  });

  it(
    String.raw`uses %ProgramData%\Prism Host\control when the Windows service or control folder exists`,
    () => {
      const programData = String.raw`C:\ProgramData`;
      const programFiles = String.raw`C:\Program Files`;
      const controlDir = path.join(programData, 'Prism Host', 'control');
      const dataDir = path.join(programData, 'Prism Host', 'data');

      expect(
        resolveHostDirectories({
          argv: [],
          env: { PROGRAMDATA: programData, PROGRAMFILES: programFiles },
          fileExists: (candidate) => candidate === path.join(controlDir, CONTROL_FILE_NAME),
          platform: 'win32',
        }),
      ).toEqual({
        controlDir: path.resolve(controlDir),
        dataDir: path.resolve(dataDir),
        isExplicitDataDir: false,
      });

      expect(
        resolveHostDirectories({
          argv: [],
          env: { PROGRAMDATA: programData, PROGRAMFILES: programFiles },
          execPath: path.join(String.raw`D:\PrismHost`, 'desktop', 'Prism Host.exe'),
          fileExists: (candidate) =>
            candidate === path.resolve(String.raw`D:\PrismHost`, WINDOWS_SERVICE_EXE),
          platform: 'win32',
        }),
      ).toEqual({
        controlDir: path.resolve(controlDir),
        dataDir: path.resolve(dataDir),
        isExplicitDataDir: false,
      });
    },
  );

  it('defaults controlDir to explicit --data-dir in standalone/dev mode even if a service is installed', () => {
    const programFiles = String.raw`C:\Program Files`;
    const serviceExe = path.join(programFiles, 'Prism Host', WINDOWS_SERVICE_EXE);

    expect(
      resolveHostDirectories({
        argv: ['--data-dir', '/tmp/dev-host'],
        env: { PROGRAMFILES: programFiles },
        fileExists: (candidate) => candidate === serviceExe,
        platform: 'win32',
      }),
    ).toEqual({
      controlDir: path.resolve('/tmp/dev-host'),
      dataDir: path.resolve('/tmp/dev-host'),
      isExplicitDataDir: true,
    });
  });
});
