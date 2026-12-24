import { buildHostAppMenuTemplate, buildUpdateMenuItem } from '#app-menu';
import { describe, expect, it, vi } from 'vitest';

describe('Prism Host macOS application menu', () => {
  it('shows the right label, enabled state, and macOS badge for each update state', () => {
    const onCheckForUpdates = vi.fn();
    const onInstallUpdate = vi.fn();

    const idle = buildUpdateMenuItem({
      onCheckForUpdates,
      onInstallUpdate,
      platform: 'darwin',
      updateState: 'idle',
    });
    expect(idle.label).toBe('Check for Updates');
    expect(idle.enabled).toBe(true);
    expect(idle.badge).toBeUndefined();

    const checking = buildUpdateMenuItem({
      onCheckForUpdates,
      onInstallUpdate,
      platform: 'darwin',
      updateState: 'checking',
    });
    expect(checking.label).toBe('Checking for Updates…');
    expect(checking.enabled).toBe(false);

    const downloading = buildUpdateMenuItem({
      onCheckForUpdates,
      onInstallUpdate,
      platform: 'darwin',
      updateState: 'downloading',
    });
    expect(downloading.label).toBe('Downloading Update…');
    expect(downloading.enabled).toBe(false);

    const ready = buildUpdateMenuItem({
      onCheckForUpdates,
      onInstallUpdate,
      platform: 'darwin',
      updateState: 'ready',
    });
    expect(ready.label).toBe('Restart to Update');
    expect(ready.badge).toEqual({ count: 1, type: 'updates' });
  });

  it('places the update item right after About in the app menu', () => {
    const template = buildHostAppMenuTemplate({
      appName: 'Prism Host',
      onCheckForUpdates: vi.fn(),
      onInstallUpdate: vi.fn(),
      updateState: 'ready',
    });
    const appSubmenu = template[0]?.submenu;
    expect(Array.isArray(appSubmenu)).toBe(true);
    if (Array.isArray(appSubmenu)) {
      expect(appSubmenu[0]).toEqual({ role: 'about' });
      expect(appSubmenu[1]?.label).toBe('Restart to Update');
    }
  });
});
