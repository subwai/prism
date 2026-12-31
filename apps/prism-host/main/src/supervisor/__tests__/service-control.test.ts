import { buildManagedHostEnv, resolveHostLaunchTarget } from '#supervisor/host-launch';
import {
  createHostServiceController,
  detectInstalledHostService,
  type ServiceCommandRunner,
  WINDOWS_SERVICE_EXE,
  WINDOWS_SERVICE_NAME,
} from '#supervisor/service-control';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

describe('resolveHostLaunchTarget', () => {
  it('resolves packaged ../app/index.js and ../runtime/node.exe beside the Windows desktop app executable', () => {
    const installRoot = path.resolve('/install/Prism Host');
    const execPath = path.join(installRoot, 'desktop', 'Prism Host.exe');
    const expectedEntry = path.join(installRoot, 'app', 'index.js');
    const expectedNode = path.join(installRoot, 'runtime', 'node.exe');

    const target = resolveHostLaunchTarget({
      env: {},
      execPath,
      fileExists: (candidate) => candidate === expectedEntry || candidate === expectedNode,
      moduleDir: path.join(installRoot, 'desktop', 'resources'),
      platform: 'win32',
    });

    expect(target).toEqual({ entryPath: expectedEntry, nodeExecutable: expectedNode });
  });

  it('resolves macOS bundled Contents/Resources/host and dev out/host-service', () => {
    const bundledEntry = path.resolve(
      '/Applications/Prism Host.app/Contents/Resources/host',
      'app',
      'index.js',
    );
    const bundledNode = path.resolve(
      '/Applications/Prism Host.app/Contents/Resources/host',
      'runtime',
      'node',
    );
    expect(
      resolveHostLaunchTarget({
        env: {},
        execPath: '/Applications/Prism Host.app/Contents/MacOS/Prism Host',
        fileExists: (candidate) => candidate === bundledEntry || candidate === bundledNode,
        moduleDir: '/Applications/Prism Host.app/Contents/Resources/app/main',
        platform: 'darwin',
      }),
    ).toEqual({ entryPath: bundledEntry, nodeExecutable: bundledNode });

    const devModuleDir = path.resolve('/repo/out/host-desktop/main');
    const devEntry = path.resolve(devModuleDir, '../../host-service/index.js');
    expect(
      resolveHostLaunchTarget({
        env: {},
        execPath: '/usr/local/bin/electron',
        fileExists: (candidate) => candidate === devEntry,
        moduleDir: devModuleDir,
        platform: 'linux',
      }),
    ).toEqual({ entryPath: devEntry, nodeExecutable: null });
  });
});

describe('buildManagedHostEnv', () => {
  it('prepends the bundled runtime folder to PATH so ffmpeg is found alongside node', () => {
    const runtimeDir = '/Applications/Prism Host.app/Contents/Resources/host/runtime';
    const env = buildManagedHostEnv({
      baseEnv: { HOME: '/Users/alice', PATH: '/usr/bin:/bin' },
      nodeExecutable: `${runtimeDir}/node`,
      pathDelimiter: ':',
    });
    expect(env.PATH).toBe(`${runtimeDir}:/usr/bin:/bin`);
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });

  it('updates a case-insensitive Path key on Windows and sets ELECTRON_RUN_AS_NODE when needed', () => {
    const winEnv = buildManagedHostEnv({
      baseEnv: { Path: String.raw`C:\Windows\System32` },
      nodeExecutable: '/install/runtime/node.exe',
      pathDelimiter: ';',
    });
    expect(winEnv.Path).toBe(`/install/runtime;${String.raw`C:\Windows\System32`}`);
    expect(winEnv.PATH).toBeUndefined();

    const electronEnv = buildManagedHostEnv({
      baseEnv: { PATH: '/usr/bin' },
      nodeExecutable: null,
      useElectronAsNode: true,
    });
    expect(electronEnv.PATH).toBe('/usr/bin');
    expect(electronEnv.ELECTRON_RUN_AS_NODE).toBe('1');
  });
});

describe('service-control', () => {
  it('detects Windows Service and runs WinSW directly when elevated or via RunAs when standard user', async () => {
    const installRoot = path.resolve('/ProgramFiles/Prism Host');
    const serviceExe = path.join(installRoot, WINDOWS_SERVICE_EXE);
    const detected = detectInstalledHostService({
      env: {},
      execPath: path.join(installRoot, 'desktop', 'Prism Host.exe'),
      fileExists: (candidate) => candidate === serviceExe,
      platform: 'win32',
    });
    expect(detected).toEqual({
      kind: 'windows-service',
      serviceExePath: serviceExe,
      serviceName: WINDOWS_SERVICE_NAME,
    });

    const directRunner = vi
      .fn<ServiceCommandRunner>()
      .mockResolvedValue({ exitCode: 0, stderr: '', stdout: '' });
    const elevatedController = createHostServiceController({
      env: {},
      execPath: path.join(installRoot, 'desktop', 'Prism Host.exe'),
      fileExists: (candidate) => candidate === serviceExe,
      isElevated: () => Promise.resolve(true),
      platform: 'win32',
      runCommand: directRunner,
    });
    expect(elevatedController).not.toBeNull();
    await elevatedController?.startService();
    await elevatedController?.stopService();
    await elevatedController?.restartService();
    expect(directRunner.mock.calls).toEqual([
      [serviceExe, ['start']],
      [serviceExe, ['stop']],
      [serviceExe, ['restart']],
    ]);

    const uacRunner = vi
      .fn<ServiceCommandRunner>()
      .mockResolvedValue({ exitCode: 0, stderr: '', stdout: '' });
    const standardController = createHostServiceController({
      env: {},
      execPath: path.join(installRoot, 'desktop', 'Prism Host.exe'),
      fileExists: (candidate) => candidate === serviceExe,
      isElevated: () => Promise.resolve(false),
      platform: 'win32',
      runCommand: uacRunner,
    });
    await standardController?.restartService();
    expect(uacRunner).toHaveBeenCalledTimes(1);
    const [command, args] = uacRunner.mock.calls[0] ?? [];
    expect(command).toBe('powershell.exe');
    expect(args).toContain('-Command');
    expect(args?.at(-1)).toContain('-Verb RunAs');
    expect(args?.at(-1)).toContain(`-ArgumentList 'restart'`);
  });

  it('returns null on macOS and Linux so Prism Host manages its bundled host directly', () => {
    expect(
      createHostServiceController({
        env: {},
        fileExists: () => true,
        platform: 'darwin',
      }),
    ).toBeNull();
    expect(
      createHostServiceController({
        env: {},
        fileExists: () => true,
        platform: 'linux',
      }),
    ).toBeNull();
  });
});
