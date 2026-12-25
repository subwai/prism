import type { Session } from '#photos/main/sessions';
import { isPathHidden, PHOTO_CHANNELS } from '@prism/shared';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

type IpcHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

const handlers = new Map<string, IpcHandler>();
const fakeWindow = { webContents: { send: vi.fn() } } as unknown as BrowserWindow;

const fromWebContents = vi.fn(() => fakeWindow);
const popUpEntryMenu = vi.fn(() => Promise.resolve('rename' as const));
const originalURL = vi.fn(
  (sessionId: string, entryId: string) =>
    `media://original/${sessionId}/${encodeURIComponent(entryId)}`,
);
const addPhotosFromDialog = vi.fn(() => Promise.resolve(null));
const rememberCurrentFolder = vi.fn(() => Promise.resolve());
const ensureLoaded = vi.fn(() => Promise.resolve());

let currentSession: Session | undefined;
let lockedHidden = new Set<string>(['Private']);

function makeEvent(owner = 1): IpcMainInvokeEvent {
  const frame = { url: 'app://app/library' };
  return {
    sender: {
      id: owner,
      isDestroyed: () => false,
      mainFrame: frame,
      on: vi.fn(),
      once: vi.fn(),
    },
    senderFrame: frame,
  } as unknown as IpcMainInvokeEvent;
}

function makeFolderSession(call = vi.fn(() => Promise.resolve('/Photos/photo.jpg'))): Session {
  return {
    client: { call },
    id: 'folder-session',
    kind: 'folder',
    root: '/Photos',
  } as unknown as Session;
}

function makeHostSession(): Session {
  return {
    hostId: 'host-1',
    id: 'host-session',
    kind: 'host',
    libraryId: 'lib-1',
  } as unknown as Session;
}

beforeAll(async () => {
  vi.resetModules();
  vi.doMock('electron', () => ({
    BrowserWindow: {
      fromWebContents,
      getAllWindows: () => [],
    },
    app: { on: vi.fn() },
    dialog: { showOpenDialog: vi.fn() },
    ipcMain: {
      handle: (channel: string, listener: IpcHandler) => {
        handlers.set(channel, listener);
      },
    },
  }));
  vi.doMock('#hidden/ipc', () => ({
    hiddenFolders: {
      ensureLoaded,
      isEntryHidden: (_key: string, entryId: string) => isPathHidden(lockedHidden, entryId),
      isFolderDirectlyHidden: (_key: string, folderId: string) => lockedHidden.has(folderId),
      isUnlocked: () => false,
      written: () => Promise.resolve(),
    },
  }));
  vi.doMock('#hosts', () => ({
    closeHosts: vi.fn(),
    hostsWritten: () => Promise.resolve(),
  }));
  vi.doMock('#photos/main/add-photos', () => ({ addPhotosFromDialog }));
  vi.doMock('#photos/main/entry-menu', () => ({ popUpEntryMenu }));
  vi.doMock('#photos/main/media-protocol/media-protocol', () => ({
    originalURL,
    registerMediaProtocol: vi.fn(),
  }));
  vi.doMock('#photos/main/open-library', () => ({ openLibrary: vi.fn() }));
  vi.doMock('#photos/main/remembered/current-folder', () => ({
    currentFolder: vi.fn(() => Promise.resolve(null)),
    rememberCurrentFolder,
  }));
  vi.doMock('#photos/main/remembered/last-library', () => ({
    lastLibrary: vi.fn(() => Promise.resolve(null)),
    rememberLibrary: vi.fn(() => Promise.resolve()),
  }));
  vi.doMock('#photos/main/remembered/opened-folders', () => ({
    openedFolders: vi.fn(() => Promise.resolve([])),
    rememberOpenedFolders: vi.fn(() => Promise.resolve()),
  }));
  vi.doMock('#photos/main/remembered/remembered-file', () => ({
    rememberedFilesWritten: () => Promise.resolve(),
  }));
  vi.doMock('#photos/main/remembered/view-preferences', () => ({
    rememberViewPreferences: vi.fn(() => Promise.resolve()),
    viewPreferences: vi.fn(() => Promise.resolve(null)),
  }));
  vi.doMock('#photos/main/sessions', () => ({
    closeAllSessions: vi.fn(),
    closeSession: vi.fn(),
    isBackgroundWorkPaused: vi.fn(() => false),
    onBackgroundWorkPaused: vi.fn(),
    pauseBackgroundWork: vi.fn(),
    saveLibrariesBeforeQuitting: () => Promise.resolve(),
    sessionOf: () => currentSession,
    sessionStorageKey: (session: Session) =>
      session.kind === 'folder' ? session.root : `host:${session.hostId}:${session.libraryId}`,
  }));
  vi.doMock('#photos/main/wait-before-quitting', () => ({
    waitBeforeQuitting: vi.fn(),
  }));
  vi.doMock('#renderer-url', () => ({
    isRendererURL: (url: string) => url.startsWith('app://app/'),
  }));

  const { registerPhotosAPI } = await import('#photos/main/ipc');
  registerPhotosAPI();
});

afterAll(() => {
  vi.doUnmock('electron');
  vi.doUnmock('#hidden/ipc');
  vi.doUnmock('#hosts');
  vi.doUnmock('#photos/main/add-photos');
  vi.doUnmock('#photos/main/entry-menu');
  vi.doUnmock('#photos/main/media-protocol/media-protocol');
  vi.doUnmock('#photos/main/open-library');
  vi.doUnmock('#photos/main/remembered/current-folder');
  vi.doUnmock('#photos/main/remembered/last-library');
  vi.doUnmock('#photos/main/remembered/opened-folders');
  vi.doUnmock('#photos/main/remembered/remembered-file');
  vi.doUnmock('#photos/main/remembered/view-preferences');
  vi.doUnmock('#photos/main/sessions');
  vi.doUnmock('#photos/main/wait-before-quitting');
  vi.doUnmock('#renderer-url');
  vi.resetModules();
});

beforeEach(() => {
  vi.clearAllMocks();
  lockedHidden = new Set(['Private']);
  currentSession = makeFolderSession();
});

async function invoke(channel: string, ...args: unknown[]) {
  const handler = handlers.get(channel);
  if (!handler) {
    throw new Error(`No IPC handler registered for ${channel}`);
  }
  return await handler(makeEvent(), ...args);
}

describe('photos IPC input validation', () => {
  test.each([
    ['null', null],
    ['undefined', undefined],
    ['a string', 'not-options'],
    ['missing isReadOnly', {}],
    ['non-boolean isReadOnly', { isReadOnly: 1 }],
    ['bad kind', { isReadOnly: false, kind: 'unknown' }],
    ['bad position type', { isReadOnly: false, position: '10,20' }],
    ['non-finite position', { isReadOnly: false, position: { left: Number.NaN, top: 0 } }],
    ['non-number position', { isReadOnly: false, position: { left: '10', top: 20 } }],
  ])('showEntryMenu rejects malformed EntryMenuOptions (%s)', async (_label, options) => {
    await expect(invoke(PHOTO_CHANNELS.showEntryMenu, 'photo.jpg', options)).rejects.toThrow(
      'Invalid entry menu options.',
    );
    expect(ensureLoaded).not.toHaveBeenCalled();
    expect(popUpEntryMenu).not.toHaveBeenCalled();
  });

  test.each([
    ['null', null, /nonempty string/u],
    ['a number', 42, /nonempty string/u],
    ['an object', { toString: 'photo.jpg' }, /nonempty string/u],
    ['an empty string', '', /nonempty string/u],
    ['a traversal path', '../outside/secret.jpg', /inside the library/u],
    ['an absolute path', '/etc/passwd', /inside the library/u],
  ])(
    'showEntryMenu rejects malformed entryId (%s) before checking hidden folders',
    async (_label, entryId, pattern) => {
      const rejection = await invoke(PHOTO_CHANNELS.showEntryMenu, entryId, {
        isReadOnly: false,
      }).catch((error: unknown) => error);
      expect(rejection).toBeInstanceOf(Error);
      expect(rejection).not.toBeInstanceOf(TypeError);
      expect((rejection as Error).message).toMatch(pattern);
      expect(ensureLoaded).not.toHaveBeenCalled();
      expect(popUpEntryMenu).not.toHaveBeenCalled();
    },
  );

  test('showEntryMenu opens the menu for valid visible entries and suppresses hidden ones', async () => {
    await expect(
      invoke(PHOTO_CHANNELS.showEntryMenu, 'Trips/beach.jpg', {
        isReadOnly: false,
        kind: 'image',
        position: { left: 10.5, top: 20 },
      }),
    ).resolves.toBe('rename');
    expect(popUpEntryMenu).toHaveBeenCalledOnce();

    popUpEntryMenu.mockClear();
    await expect(
      invoke(PHOTO_CHANNELS.showEntryMenu, 'Private/secret.jpg', { isReadOnly: false }),
    ).resolves.toBeNull();
    expect(popUpEntryMenu).not.toHaveBeenCalled();
  });

  test.each([
    ['folder', () => makeFolderSession()],
    ['host', () => makeHostSession()],
  ])(
    'getOriginalURL on a %s session rejects malformed entryIds even when hidden folders are locked',
    async (_kind, createSession) => {
      currentSession = createSession();
      for (const [entryId, pattern] of [
        [null, /nonempty string/u],
        [42, /nonempty string/u],
        [{}, /nonempty string/u],
        ['', /nonempty string/u],
        ['../outside/secret.jpg', /inside the library/u],
        ['/etc/passwd', /inside the library/u],
      ] as const) {
        const rejection = await invoke(PHOTO_CHANNELS.getOriginalURL, entryId).catch(
          (error: unknown) => error,
        );
        expect(rejection).toBeInstanceOf(Error);
        expect(rejection).not.toBeInstanceOf(TypeError);
        expect((rejection as Error).message).toMatch(pattern);
      }
      expect(ensureLoaded).not.toHaveBeenCalled();
      expect(originalURL).not.toHaveBeenCalled();
    },
  );

  test('getOriginalURL blocks hidden entries and returns a URL for valid visible entries', async () => {
    currentSession = makeHostSession();
    await expect(invoke(PHOTO_CHANNELS.getOriginalURL, 'Private/secret.jpg')).rejects.toThrow(
      'Entry not found.',
    );
    expect(originalURL).not.toHaveBeenCalled();

    await expect(invoke(PHOTO_CHANNELS.getOriginalURL, 'Trips/beach.jpg')).resolves.toBe(
      'media://original/host-session/Trips%2Fbeach.jpg',
    );
    expect(originalURL).toHaveBeenCalledWith('host-session', 'Trips/beach.jpg');
  });

  test('addPhotos and rememberCurrentFolder reject folder IDs outside the library', async () => {
    await expect(invoke(PHOTO_CHANNELS.addPhotos, '../outside')).rejects.toThrow(
      /inside the library/u,
    );
    expect(addPhotosFromDialog).not.toHaveBeenCalled();

    await expect(
      invoke(PHOTO_CHANNELS.rememberCurrentFolder, 'folder-session', '../outside'),
    ).rejects.toThrow(/inside the library/u);
    expect(rememberCurrentFolder).not.toHaveBeenCalled();
  });
});
