import type * as EntryMenuModule from '#photos/main/entry-menu';
import type { MenuEntry } from '#photos/main/entry-menu';
import type { BrowserWindow, MenuItemConstructorOptions } from 'electron';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const buildFromTemplate = vi.fn();
const popup = vi.fn();
const showItemInFolder = vi.fn();
const writeText = vi.fn();

let entryMenuItems: typeof EntryMenuModule.entryMenuItems;
let popUpEntryMenu: typeof EntryMenuModule.popUpEntryMenu;

beforeAll(async () => {
  vi.resetModules();
  vi.doMock('electron', () => ({
    Menu: { buildFromTemplate },
    clipboard: { writeText },
    shell: { showItemInFolder },
  }));
  ({ entryMenuItems, popUpEntryMenu } = await import('#photos/main/entry-menu'));
});

afterAll(() => {
  vi.doUnmock('electron');
  vi.resetModules();
});

const REVEAL_LABEL =
  (
    {
      darwin: 'Reveal in Finder',
      win32: 'Reveal in File Explorer',
    } as Partial<Record<NodeJS.Platform, string>>
  )[process.platform] ?? 'Open Containing Folder';

const ON_DISK: MenuEntry = { kind: 'on-disk', locate: () => Promise.resolve('/Photos/beach.jpg') };

/** The menu's first item, by its label and whether it can be chosen. */
function firstItem(options: { canRename: boolean; entry: MenuEntry; isReadOnly: boolean }) {
  const [first] = entryMenuItems(options, () => null);
  return first && { enabled: first.enabled, label: first.label };
}

function click(item: MenuItemConstructorOptions | undefined) {
  if (!item?.click) {
    throw new Error('Expected menu item with a click handler.');
  }
  (item.click as () => void)();
}

beforeEach(() => {
  vi.clearAllMocks();
  buildFromTemplate.mockImplementation((items: MenuItemConstructorOptions[]) => ({
    items,
    popup,
  }));
});

test.each([
  { entry: ON_DISK, library: 'a folder' },
  { entry: { kind: 'on-host' } as const, library: 'a host’s library' },
])('Rename… is grayed out while $library is read-only', ({ entry }) => {
  const canRename = true;
  expect(firstItem({ canRename, entry, isReadOnly: false })).toEqual({
    enabled: true,
    label: 'Rename…',
  });
  expect(firstItem({ canRename, entry, isReadOnly: true })).toEqual({
    enabled: false,
    label: 'Rename…',
  });
});

test('the library’s own folder has no Rename…, as it is renamed from its parent', () => {
  const items = entryMenuItems({ canRename: false, entry: ON_DISK, isReadOnly: false }, () => null);
  expect(items.map(({ label }) => label)).not.toContain('Rename…');
});

test('offers Hide Folder or Unhide Folder on folders, even in read-only host libraries', () => {
  const actions: string[] = [];
  const hideItems = entryMenuItems(
    {
      canHide: true,
      canRename: true,
      entry: { kind: 'on-host' },
      isHidden: false,
      isReadOnly: true,
    },
    (action) => actions.push(action),
  );
  const hideItem = hideItems.find((item) => item.label === 'Hide Folder');
  expect(hideItem).toBeDefined();
  expect(hideItem?.enabled).not.toBe(false);
  click(hideItem);

  const unhideItems = entryMenuItems(
    {
      canHide: true,
      canRename: true,
      entry: { kind: 'on-host' },
      isHidden: true,
      isReadOnly: true,
    },
    (action) => actions.push(action),
  );
  click(unhideItems.find((item) => item.label === 'Unhide Folder'));
  expect(actions).toEqual(['hide', 'unhide']);
});

describe('on-disk actions', () => {
  test('reveals the located file in the platform file manager', async () => {
    const items = entryMenuItems(
      { canRename: true, entry: ON_DISK, isReadOnly: false },
      () => null,
    );
    click(items.find((item) => item.label === REVEAL_LABEL));
    await vi.waitFor(() => {
      expect(showItemInFolder).toHaveBeenCalledWith('/Photos/beach.jpg');
    });
  });

  test('copies the located file path to the clipboard', async () => {
    const items = entryMenuItems(
      { canRename: true, entry: ON_DISK, isReadOnly: false },
      () => null,
    );
    click(items.find((item) => item.label === 'Copy Path'));
    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('/Photos/beach.jpg');
    });
  });

  test('ignores files that disappeared before Reveal or Copy Path resolves', async () => {
    const missing: MenuEntry = {
      kind: 'on-disk',
      locate: () => Promise.reject(new Error('ENOENT')),
    };
    const items = entryMenuItems(
      { canRename: false, entry: missing, isReadOnly: false },
      () => null,
    );
    click(items.find((item) => item.label === REVEAL_LABEL));
    click(items.find((item) => item.label === 'Copy Path'));
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    expect(showItemInFolder).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
  });
});

describe('popUpEntryMenu', () => {
  const fakeWindow = {} as BrowserWindow;

  test('resolves "rename" when Rename… is chosen and rounds menu coordinates', async () => {
    buildFromTemplate.mockImplementation((items: MenuItemConstructorOptions[]) => ({
      popup: (options: { callback?: () => void }) => {
        popup(options);
        click(items.find((item) => item.label === 'Rename…'));
        options.callback?.();
      },
    }));

    const result = await popUpEntryMenu(fakeWindow, {
      canRename: true,
      entry: ON_DISK,
      isReadOnly: false,
      position: { left: 10.6, top: 20.4 },
    });

    expect(result).toBe('rename');
    expect(popup).toHaveBeenCalledWith(
      // oxlint-disable-next-line id-length -- Electron's menu popup takes x and y.
      expect.objectContaining({ window: fakeWindow, x: 11, y: 20 }),
    );
  });

  test('resolves null when the menu closes without choosing Rename…', async () => {
    buildFromTemplate.mockImplementation(() => ({
      popup: (options: { callback?: () => void }) => {
        options.callback?.();
      },
    }));

    const result = await popUpEntryMenu(fakeWindow, {
      canRename: false,
      entry: ON_DISK,
      isReadOnly: false,
    });

    expect(result).toBeNull();
  });

  test('returns null without opening a menu when there are no items', async () => {
    const result = await popUpEntryMenu(fakeWindow, {
      canRename: false,
      entry: { kind: 'on-host' },
      isReadOnly: false,
    });

    expect(result).toBeNull();
    expect(buildFromTemplate).not.toHaveBeenCalled();
  });
});
