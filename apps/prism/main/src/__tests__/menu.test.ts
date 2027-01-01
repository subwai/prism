import type * as MenuModule from '#menu';
import type * as SessionsModule from '#photos/main/sessions';
import { createKeymap, readKeybindings } from '@prism/keybindings';
import DEFAULTS from '@prism/keybindings/default-keybindings.jsonc?raw';
import { COMMAND_CHANNEL } from '@prism/shared';
import type { MenuItemConstructorOptions } from 'electron';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';

class FakeBrowserWindow {
  readonly webContents = {
    executeJavaScript: vi.fn(() => Promise.resolve()),
    getURL: vi.fn(() => 'app://prism/library/grid'),
    id: 1,
    loadURL: vi.fn(),
    send: vi.fn(),
  };
}

const buildFromTemplate = vi.fn((template: MenuItemConstructorOptions[]) => template);
const resetThumbnailCache = vi.fn(() => Promise.resolve());

let createMenu: typeof MenuModule.createMenu;
let closeAllSessions: typeof SessionsModule.closeAllSessions;
let isBackgroundWorkPaused: typeof SessionsModule.isBackgroundWorkPaused;
let onBackgroundWorkPaused: typeof SessionsModule.onBackgroundWorkPaused;
let openHostSession: typeof SessionsModule.openHostSession;
let pauseBackgroundWork: typeof SessionsModule.pauseBackgroundWork;

beforeAll(async () => {
  vi.resetModules();
  vi.doMock('electron', () => ({
    BrowserWindow: FakeBrowserWindow,
    Menu: { buildFromTemplate },
    MessageChannelMain: vi.fn(),
    app: { isPackaged: false, name: 'Prism' },
    nativeImage: {},
    utilityProcess: {},
    webContents: { fromId: vi.fn() },
  }));
  vi.doMock('#photos/main/thumbnail-directory', () => ({
    resetThumbnailCache,
    thumbnailDirectory: () => '/tmp/thumbnails',
  }));
  ({ createMenu } = await import('#menu'));
  ({
    closeAllSessions,
    isBackgroundWorkPaused,
    onBackgroundWorkPaused,
    openHostSession,
    pauseBackgroundWork,
  } = await import('#photos/main/sessions'));
});

afterAll(() => {
  vi.doUnmock('electron');
  vi.doUnmock('#photos/main/thumbnail-directory');
  vi.resetModules();
});

const defaultRules = readKeybindings(DEFAULTS).rules;
const keymap = createKeymap(process.platform, defaultRules, []);

function buildMenu({ isGraphicsCardUsed = true, paused = false } = {}) {
  const pause = vi.fn();
  const changeUse = vi.fn();
  const template = createMenu({
    backgroundWork: { pause, paused },
    graphicsCard: { changeUse, isUsed: isGraphicsCardUsed },
    keybindings: { openDefaults: vi.fn(), openOwn: vi.fn() },
    keymap,
    updates: { check: vi.fn(), install: vi.fn(), state: 'idle' },
  }) as unknown as MenuItemConstructorOptions[];
  return { changeUse, pause, template };
}

function findItem(
  items: MenuItemConstructorOptions[],
  id: string,
): MenuItemConstructorOptions | undefined {
  for (const item of items) {
    if (item.id === id) {
      return item;
    }
    if (Array.isArray(item.submenu)) {
      const found = findItem(item.submenu, id);
      if (found) {
        return found;
      }
    }
  }
  return undefined;
}

function clickItem(item: MenuItemConstructorOptions | undefined, window?: unknown) {
  if (!item?.click) {
    throw new Error('Expected menu item with a click handler.');
  }
  return (item.click as (menuItem: unknown, win: unknown) => unknown)(item, window);
}

afterEach(() => {
  vi.clearAllMocks();
  closeAllSessions();
  pauseBackgroundWork(false);
});

describe('createMenu', () => {
  const mod = process.platform === 'darwin' ? 'Cmd' : 'Ctrl';

  test('wires toggle-view and toggle-depth shortcuts and sends commands to the window', async () => {
    const { template } = buildMenu();
    const window = new FakeBrowserWindow();

    const toggleView = findItem(template, 'toggle-view');
    expect(toggleView?.accelerator).toBe(`${mod}+G`);
    expect(toggleView?.registerAccelerator).toBe(false);
    await clickItem(toggleView, window);

    const toggleDepth = findItem(template, 'toggle-depth');
    expect(toggleDepth?.accelerator).toBe(`${mod}+Shift+G`);
    expect(toggleDepth?.registerAccelerator).toBe(false);
    await clickItem(toggleDepth, window);

    expect(window.webContents.send).toHaveBeenNthCalledWith(1, COMMAND_CHANNEL, 'toggleView');
    expect(window.webContents.send).toHaveBeenNthCalledWith(2, COMMAND_CHANNEL, 'toggleDepth');
  });

  test('runs a user gesture before sending the full-screen command', async () => {
    const { template } = buildMenu();
    const window = new FakeBrowserWindow();
    const order: string[] = [];
    window.webContents.executeJavaScript.mockImplementation(() => {
      order.push('gesture');
      return Promise.resolve();
    });
    window.webContents.send.mockImplementation(() => {
      order.push('send');
    });

    const fullScreen = findItem(template, 'full-screen');
    expect(fullScreen?.accelerator).toBe(`${mod}+Shift+F`);
    await clickItem(fullScreen, window);

    expect(window.webContents.executeJavaScript).toHaveBeenCalledWith('', true);
    expect(window.webContents.send).toHaveBeenCalledWith(COMMAND_CHANNEL, 'fullScreen');
    expect(order).toEqual(['gesture', 'send']);
  });

  test('resets the thumbnail cache for the active window', () => {
    const { template } = buildMenu();
    const window = new FakeBrowserWindow();

    const reset = findItem(template, 'reset-thumbnail-cache');
    clickItem(reset, window);

    expect(resetThumbnailCache).toHaveBeenCalledWith(window);
  });

  test('toggles pause-background-work label and callback between paused states', () => {
    const first = buildMenu({ paused: false });
    const pauseItem = findItem(first.template, 'pause-background-work');
    expect(pauseItem?.accelerator).toBe(`${mod}+Shift+P`);
    expect(pauseItem?.label).toBe('Pause Background Work');
    clickItem(pauseItem);
    expect(first.pause).toHaveBeenCalledWith(true);

    const second = buildMenu({ paused: true });
    const resumeItem = findItem(second.template, 'pause-background-work');
    expect(resumeItem?.label).toBe('Resume Background Work');
    clickItem(resumeItem);
    expect(second.pause).toHaveBeenCalledWith(false);
  });

  test.each([true, false])('checks the graphics card item when its use is %s', (isUsed) => {
    const { changeUse, template } = buildMenu({ isGraphicsCardUsed: isUsed });
    const item = findItem(template, 'use-graphics-card');
    expect(item).toMatchObject({ checked: isUsed, type: 'checkbox' });
    // Electron moves the check mark before it calls `click`.
    clickItem({ ...item, checked: !isUsed });
    expect(changeUse).toHaveBeenCalledWith(!isUsed);
  });
});

describe('pauseBackgroundWork propagation', () => {
  test('broadcasts pause state to listeners, open sessions, and newly opened sessions', () => {
    const listener = vi.fn();
    const unsubscribe = onBackgroundWorkPaused(listener);
    const existingClient = {
      call: vi.fn(),
      connect: vi.fn(),
      pauseBackgroundWork: vi.fn(),
      setRenderAcceleration: vi.fn(),
      stop: vi.fn(),
    };
    openHostSession(1, {
      client: existingClient as never,
      hostId: 'host-1',
      libraryId: 'lib-1',
      locateOriginal: () => Promise.resolve(null),
    });

    pauseBackgroundWork(true);
    expect(isBackgroundWorkPaused()).toBe(true);
    expect(existingClient.pauseBackgroundWork).toHaveBeenCalledWith(true);
    expect(listener).toHaveBeenCalledWith(true);

    // A session opened while paused starts paused immediately.
    const laterClient = {
      call: vi.fn(),
      connect: vi.fn(),
      pauseBackgroundWork: vi.fn(),
      setRenderAcceleration: vi.fn(),
      stop: vi.fn(),
    };
    openHostSession(2, {
      client: laterClient as never,
      hostId: 'host-2',
      libraryId: 'lib-2',
      locateOriginal: () => Promise.resolve(null),
    });
    expect(laterClient.pauseBackgroundWork).toHaveBeenCalledWith(true);

    pauseBackgroundWork(false);
    expect(isBackgroundWorkPaused()).toBe(false);
    expect(existingClient.pauseBackgroundWork).toHaveBeenLastCalledWith(false);
    expect(laterClient.pauseBackgroundWork).toHaveBeenLastCalledWith(false);
    expect(listener).toHaveBeenLastCalledWith(false);

    unsubscribe();
  });
});
