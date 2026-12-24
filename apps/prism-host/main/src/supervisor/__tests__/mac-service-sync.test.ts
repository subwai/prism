import { syncMacLaunchAgentAfterUpdate } from '#supervisor/mac-service-sync';
import { MACOS_LAUNCH_AGENT_LABEL } from '#supervisor/service-control';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

describe('syncMacLaunchAgentAfterUpdate', () => {
  const homedir = '/Users/alice';
  const installedPlist = path.join(
    homedir,
    'Library',
    'LaunchAgents',
    `${MACOS_LAUNCH_AGENT_LABEL}.plist`,
  );
  const resourcesPath = '/Applications/Prism Host.app/Contents/Resources';
  const bundledPlist = path.join(resourcesPath, 'host', `${MACOS_LAUNCH_AGENT_LABEL}.plist`);

  it('skips when not a packaged macOS external LaunchAgent or when versions already match', async () => {
    const restartService = vi.fn(() => Promise.resolve());
    const base = {
      appVersion: '0.22.0',
      fileExists: () => true,
      homedir,
      isPackaged: true,
      platform: 'darwin' as const,
      readFile: () => '<plist/>',
      resourcesPath,
      restartService,
      runningHostVersion: '0.21.0',
      startedByApp: false,
    };

    expect(await syncMacLaunchAgentAfterUpdate({ ...base, runningHostVersion: '0.22.0' })).toBe(
      false,
    );
    expect(await syncMacLaunchAgentAfterUpdate({ ...base, isPackaged: false })).toBe(false);
    expect(await syncMacLaunchAgentAfterUpdate({ ...base, startedByApp: true })).toBe(false);
    expect(await syncMacLaunchAgentAfterUpdate({ ...base, platform: 'win32' })).toBe(false);
    expect(restartService).not.toHaveBeenCalled();
  });

  it('restarts the LaunchAgent when the plist is unchanged and versions differ', async () => {
    const restartService = vi.fn(() => Promise.resolve());
    const copyFile = vi.fn();
    const runLaunchctl = vi.fn(() => Promise.resolve(0));

    const synced = await syncMacLaunchAgentAfterUpdate({
      appVersion: '0.22.0',
      copyFile,
      fileExists: (candidate) => candidate === installedPlist || candidate === bundledPlist,
      getUid: () => 501,
      homedir,
      isPackaged: true,
      platform: 'darwin',
      readFile: () => '<plist>same</plist>',
      resourcesPath,
      restartService,
      runLaunchctl,
      runningHostVersion: '0.21.0',
      startedByApp: false,
    });

    expect(synced).toBe(true);
    expect(restartService).toHaveBeenCalledOnce();
    expect(copyFile).not.toHaveBeenCalled();
    expect(runLaunchctl).not.toHaveBeenCalled();
  });

  it('updates and reloads the LaunchAgent plist when the bundled plist changed', async () => {
    const restartService = vi.fn(() => Promise.resolve());
    const copyFile = vi.fn();
    const runLaunchctl = vi.fn(() => Promise.resolve(0));

    const synced = await syncMacLaunchAgentAfterUpdate({
      appVersion: '0.22.0',
      copyFile,
      fileExists: (candidate) => candidate === installedPlist || candidate === bundledPlist,
      getUid: () => 501,
      homedir,
      isPackaged: true,
      platform: 'darwin',
      readFile: (candidate) =>
        candidate === bundledPlist ? '<plist>new</plist>' : '<plist>old</plist>',
      resourcesPath,
      restartService,
      runLaunchctl,
      runningHostVersion: '0.21.0',
      startedByApp: false,
    });

    expect(synced).toBe(true);
    expect(copyFile).toHaveBeenCalledWith(bundledPlist, installedPlist);
    expect(runLaunchctl.mock.calls).toEqual([
      [['bootout', `gui/501/${MACOS_LAUNCH_AGENT_LABEL}`]],
      [['bootstrap', 'gui/501', installedPlist]],
    ]);
    expect(restartService).not.toHaveBeenCalled();
  });
});
