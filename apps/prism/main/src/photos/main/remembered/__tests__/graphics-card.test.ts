import type * as GraphicsCardModule from '#photos/main/remembered/graphics-card';
import type * as SessionsModule from '#photos/main/sessions';
import { getRenderAcceleration, setRenderAcceleration } from '@prism/media';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';

let graphicsCard: typeof GraphicsCardModule;
let sessions: typeof SessionsModule;
let userData = '';

beforeAll(async () => {
  vi.resetModules();
  vi.doMock('electron', () => ({
    BrowserWindow: vi.fn(),
    MessageChannelMain: vi.fn(),
    app: { getPath: () => userData },
    utilityProcess: {},
    webContents: { fromId: vi.fn() },
  }));
  // The same module the code under test sets, as the others are loaded again for the mock.
  vi.doMock('@prism/media', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getRenderAcceleration,
    setRenderAcceleration,
  }));
  graphicsCard = await import('#photos/main/remembered/graphics-card');
  sessions = await import('#photos/main/sessions');
});

afterAll(() => {
  vi.doUnmock('electron');
  vi.doUnmock('@prism/media');
  vi.resetModules();
});

beforeEach(async () => {
  userData = await mkdtemp(path.join(tmpdir(), 'graphics-card-'));
});

afterEach(async () => {
  sessions.closeAllSessions();
  setRenderAcceleration('auto');
  await rm(userData, { force: true, recursive: true });
});

function openSession(owner: number) {
  const client = {
    pauseBackgroundWork: vi.fn(),
    setRenderAcceleration: vi.fn(),
    stop: vi.fn(),
  };
  sessions.openHostSession(owner, {
    client: client as never,
    hostId: `host-${owner}`,
    libraryId: `library-${owner}`,
    locateOriginal: () => Promise.resolve(null),
  });
  return client;
}

test('uses the graphics card until the user says otherwise, and remembers what they said', async () => {
  await graphicsCard.restoreGraphicsCardUse();
  expect(graphicsCard.usesGraphicsCard()).toBe(true);

  await graphicsCard.changeGraphicsCardUse(false);
  expect(graphicsCard.usesGraphicsCard()).toBe(false);

  // The next launch starts at the default, and reads the file.
  setRenderAcceleration('auto');
  await graphicsCard.restoreGraphicsCardUse();
  expect(graphicsCard.usesGraphicsCard()).toBe(false);
  expect(getRenderAcceleration()).toBe('cpu');
});

test.each(['', '{}', '{"useGpuForPhotoEdits":"no"}'])(
  'uses the graphics card when the file holds %j',
  async (content) => {
    await writeFile(path.join(userData, 'graphics-card.json'), content);
    await graphicsCard.restoreGraphicsCardUse();
    expect(graphicsCard.usesGraphicsCard()).toBe(true);
    await expect(readFile(path.join(userData, 'graphics-card.json'), 'utf8')).resolves.toBe(
      content,
    );
  },
);

test('tells every open library, and each as it opens', async () => {
  const open = openSession(1);
  expect(open.setRenderAcceleration).toHaveBeenLastCalledWith('auto');

  await graphicsCard.changeGraphicsCardUse(false);
  expect(open.setRenderAcceleration).toHaveBeenLastCalledWith('cpu');

  const openedLater = openSession(2);
  expect(openedLater.setRenderAcceleration).toHaveBeenLastCalledWith('cpu');

  await graphicsCard.changeGraphicsCardUse(true);
  expect(open.setRenderAcceleration).toHaveBeenLastCalledWith('auto');
  expect(openedLater.setRenderAcceleration).toHaveBeenLastCalledWith('auto');
});
