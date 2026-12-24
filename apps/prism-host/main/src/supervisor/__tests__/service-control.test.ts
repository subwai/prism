import { resolveHostLaunchTarget } from '#supervisor/host-process';
import {
  createHostServiceController,
  detectInstalledHostService,
  MACOS_LAUNCH_AGENT_LABEL,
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

  it('resolves macOS bundled Contents/Resources/host, legacy /Library/Application Support, and dev out/host-service', () => {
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

    const macEntry = path.resolve('/Library/Application Support/Prism Host', 'app', 'index.js');
    const macNode = path.resolve('/Library/Application Support/Prism Host', 'runtime', 'node');

    expect(
      resolveHostLaunchTarget({
        env: {},
        execPath: '/Applications/Prism Host.app/Contents/MacOS/Prism Host',
        fileExists: (candidate) => candidate === macEntry || candidate === macNode,
        moduleDir: '/Applications/Prism Host.app/Contents/Resources/app/main',
        platform: 'darwin',
      }),
    ).toEqual({ entryPath: macEntry, nodeExecutable: macNode });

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

  it('detects macOS LaunchAgent and runs launchctl bootstrap, bootout, and kickstart -k', async () => {
    const homedir = '/Users/alice';
    const plistPath = path.join(
      homedir,
      'Library',
      'LaunchAgents',
      `${MACOS_LAUNCH_AGENT_LABEL}.plist`,
    );

    const runCommand = vi
      .fn<ServiceCommandRunner>()
      .mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: '' })
      .mockResolvedValueOnce({ exitCode: 3, stderr: 'No such process', stdout: '' })
      .mockResolvedValueOnce({ exitCode: 113, stderr: 'Could not find service', stdout: '' })
      .mockResolvedValueOnce({ exitCode: 0, stderr: '', stdout: '' });

    const controller = createHostServiceController({
      fileExists: (candidate) => candidate === plistPath,
      getUid: () => 501,
      homedir,
      platform: 'darwin',
      runCommand,
    });
    expect(controller?.service).toEqual({
      kind: 'macos-launch-agent',
      label: MACOS_LAUNCH_AGENT_LABEL,
      plistPath,
      uid: 501,
    });

    await controller?.startService();
    await controller?.stopService();
    // Restart falls back to bootstrap when kickstart reports the agent is not loaded.
    await controller?.restartService();

    expect(runCommand.mock.calls).toEqual([
      ['launchctl', ['bootstrap', 'gui/501', plistPath]],
      ['launchctl', ['bootout', `gui/501/${MACOS_LAUNCH_AGENT_LABEL}`]],
      ['launchctl', ['kickstart', '-k', `gui/501/${MACOS_LAUNCH_AGENT_LABEL}`]],
      ['launchctl', ['bootstrap', 'gui/501', plistPath]],
    ]);
  });

  it('returns null when no OS service is installed', () => {
    expect(
      createHostServiceController({
        env: {},
        fileExists: () => false,
        homedir: '/Users/alice',
        platform: 'darwin',
      }),
    ).toBeNull();
    expect(
      createHostServiceController({
        env: {},
        fileExists: () => false,
        platform: 'linux',
      }),
    ).toBeNull();
  });
});
