import type { Session } from '#photos/main/sessions';
import { isPathHidden, PHOTO_CHANNELS } from '@prism/shared';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

type IpcHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

const handlers = new Map<string, IpcHandler>();
const fakeWindow = { webContents: { send: vi.fn() } } as unknown as BrowserWindow;
const noopAsync = () => Promise.resolve();

const popUpEntryMenu = vi.fn(() => Promise.resolve('rename' as const));
const originalURL = vi.fn(
  (sessionId: string, entryId: string) =>
    `media://original/${sessionId}/${encodeURIComponent(entryId)}`,
);
const addPhotosFromDialog = vi.fn(() => Promise.resolve(null));
const rememberCurrentFolder = vi.fn(noopAsync);
const ensureLoaded = vi.fn(noopAsync);

let currentSession: Session | undefined;
const lockedHidden = new Set(['Private']);

function makeEvent(): IpcMainInvokeEvent {
  const frame = { url: 'app://app/library' };
  return {
    sender: { id: 1, isDestroyed: () => false, mainFrame: frame, on: vi.fn(), once: vi.fn() },
    senderFrame: frame,
  } as unknown as IpcMainInvokeEvent;
}

const makeFolderSession = () =>
  ({
    client: { call: vi.fn(() => Promise.resolve('/Photos/photo.jpg')) },
    id: 'folder-session',
    kind: 'folder',
    root: '/Photos',
  }) as unknown as Session;

const makeHostSession = () =>
  ({
    hostId: 'host-1',
    id: 'host-session',
    kind: 'host',
    libraryId: 'lib-1',
  }) as unknown as Session;

const MOCKS: Record<string, () => Record<string, unknown>> = {
  '#hidden/ipc': () => ({
    hiddenFolders: {
      ensureLoaded,
      isEntryHidden: (_key: string, entryId: string) => isPathHidden(lockedHidden, entryId),
      isFolderDirectlyHidden: (_key: string, folderId: string) => lockedHidden.has(folderId),
      isUnlocked: () => false,
      written: noopAsync,
    },
  }),
  '#hosts': () => ({ closeHosts: vi.fn(), hostsWritten: noopAsync }),
  '#photos/main/add-photos': () => ({ addPhotosFromDialog }),
  '#photos/main/entry-menu': () => ({ popUpEntryMenu }),
  '#photos/main/media-protocol/media-protocol': () => ({
    originalURL,
    registerMediaProtocol: vi.fn(),
  }),
  '#photos/main/open-library': () => ({ openLibrary: vi.fn() }),
  '#photos/main/remembered/current-folder': () => ({
    currentFolder: () => Promise.resolve(null),
    rememberCurrentFolder,
  }),
  '#photos/main/sessions': () => ({
    closeAllSessions: vi.fn(),
    closeSession: vi.fn(),
    isBackgroundWorkPaused: vi.fn(() => false),
    onBackgroundWorkPaused: vi.fn(),
    pauseBackgroundWork: vi.fn(),
    saveLibrariesBeforeQuitting: noopAsync,
    sessionOf: () => currentSession,
    sessionStorageKey: (session: Session) =>
      session.kind === 'folder' ? session.root : `host:${session.hostId}:${session.libraryId}`,
  }),
  '#photos/main/wait-before-quitting': () => ({ waitBeforeQuitting: vi.fn() }),
  electron: () => ({
    BrowserWindow: { fromWebContents: () => fakeWindow, getAllWindows: () => [] },
    app: { isPackaged: true, on: vi.fn() },
    dialog: { showOpenDialog: vi.fn() },
    ipcMain: { handle: (channel: string, listener: IpcHandler) => handlers.set(channel, listener) },
  }),
};

beforeAll(async () => {
  vi.resetModules();
  for (const [specifier, factory] of Object.entries(MOCKS)) {
    vi.doMock(specifier, factory);
  }
  const { registerPhotosAPI } = await import('#photos/main/ipc');
  registerPhotosAPI();
});

afterAll(() => {
  for (const specifier of Object.keys(MOCKS)) {
    vi.doUnmock(specifier);
  }
  vi.resetModules();
});

beforeEach(() => {
  vi.clearAllMocks();
  currentSession = makeFolderSession();
});

async function invoke(channel: string, ...args: unknown[]) {
  const handler = handlers.get(channel);
  if (!handler) {
    throw new Error(`No IPC handler registered for ${channel}`);
  }
  return await handler(makeEvent(), ...args);
}

const BAD_ENTRY_IDS = [
  [null, /nonempty string/u],
  [42, /nonempty string/u],
  [{ toString: 'photo.jpg' }, /nonempty string/u],
  ['', /nonempty string/u],
  ['../outside/secret.jpg', /inside the library/u],
  ['/etc/passwd', /inside the library/u],
] as const;

async function expectValidationError(promise: Promise<unknown>, pattern: RegExp) {
  const rejection = await promise.catch((error: unknown) => error);
  expect(rejection).toBeInstanceOf(Error);
  expect(rejection).not.toBeInstanceOf(TypeError);
  expect((rejection as Error).message).toMatch(pattern);
}

describe('photos IPC input validation', () => {
  test('showEntryMenu rejects malformed EntryMenuOptions before checking hidden folders', async () => {
    for (const options of [
      null,
      undefined,
      'not-options',
      {},
      { isReadOnly: 1 },
      { isReadOnly: false, kind: 'unknown' },
      { isReadOnly: false, position: '10,20' },
      { isReadOnly: false, position: { left: Number.NaN, top: 0 } },
      { isReadOnly: false, position: { left: '10', top: 20 } },
    ]) {
      await expect(invoke(PHOTO_CHANNELS.showEntryMenu, 'photo.jpg', options)).rejects.toThrow(
        'Invalid entry menu options.',
      );
    }
    expect(ensureLoaded).not.toHaveBeenCalled();
    expect(popUpEntryMenu).not.toHaveBeenCalled();
  });

  test('showEntryMenu rejects malformed entryId before checking hidden folders', async () => {
    for (const [entryId, pattern] of BAD_ENTRY_IDS) {
      await expectValidationError(
        invoke(PHOTO_CHANNELS.showEntryMenu, entryId, { isReadOnly: false }),
        pattern,
      );
    }
    expect(ensureLoaded).not.toHaveBeenCalled();
    expect(popUpEntryMenu).not.toHaveBeenCalled();
  });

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
    ['folder', makeFolderSession],
    ['host', makeHostSession],
  ])(
    'getOriginalURL on a %s session rejects malformed entryIds while hidden folders are locked',
    async (_kind, createSession) => {
      currentSession = createSession();
      for (const [entryId, pattern] of BAD_ENTRY_IDS) {
        await expectValidationError(invoke(PHOTO_CHANNELS.getOriginalURL, entryId), pattern);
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
