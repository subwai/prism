import type * as KeybindingsModule from '#keybindings';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest';

const getPath = vi.fn<() => string>();
const openPath = vi.fn<(file: string) => Promise<string>>(() => Promise.resolve(''));
const showItemInFolder = vi.fn<(file: string) => void>();

let openDefaultKeybindings: typeof KeybindingsModule.openDefaultKeybindings;
let openKeybindings: typeof KeybindingsModule.openKeybindings;

beforeAll(async () => {
  vi.resetModules();
  vi.doMock('electron', () => ({
    BrowserWindow: { getAllWindows: () => [] },
    app: { getPath },
    ipcMain: { handle: vi.fn() },
    shell: { openPath, showItemInFolder },
  }));
  ({ openDefaultKeybindings, openKeybindings } = await import('#keybindings'));
});

afterAll(() => {
  vi.doUnmock('electron');
  vi.resetModules();
});

let userData = '';

beforeEach(async () => {
  vi.clearAllMocks();
  openPath.mockResolvedValue('');
  userData = await mkdtemp(path.join(tmpdir(), 'prism-keybindings-'));
  getPath.mockReturnValue(userData);
  onTestFinished(() => rm(userData, { force: true, recursive: true }));
});

describe('openKeybindings', () => {
  test('creates keybindings.json with template comments and opens it', async () => {
    await openKeybindings();
    const file = path.join(userData, 'keybindings.json');
    expect(await readFile(file, 'utf8')).toContain('//   seekForward ');
    expect(openPath).toHaveBeenCalledWith(file);
    expect(showItemInFolder).not.toHaveBeenCalled();
  });

  test('keeps an existing keybindings.json intact when opened again', async () => {
    const file = path.join(userData, 'keybindings.json');
    await writeFile(file, '[{ "key": "n", "command": "next" }]');

    await openKeybindings();

    expect(await readFile(file, 'utf8')).toBe('[{ "key": "n", "command": "next" }]');
    expect(openPath).toHaveBeenCalledWith(file);
  });

  test('reveals the file when the system cannot open it directly', async () => {
    openPath.mockResolvedValue('No application knows how to open this file.');
    await openKeybindings();
    expect(showItemInFolder).toHaveBeenCalledWith(path.join(userData, 'keybindings.json'));
  });
});

describe('openDefaultKeybindings', () => {
  test('writes a read-only copy of the defaults and opens it', async () => {
    await openDefaultKeybindings();
    const file = path.join(userData, 'default-keybindings.jsonc');
    expect(await readFile(file, 'utf8')).toContain(
      '{ "key": "space", "command": "preview", "when": "!textInputFocus" }',
    );
    expect(((await stat(file)).mode % 0o1000).toString(8)).toBe('444');
    expect(openPath).toHaveBeenCalledWith(file);

    // Calling again replaces the read-only copy cleanly.
    await openDefaultKeybindings();
    expect(((await stat(file)).mode % 0o1000).toString(8)).toBe('444');
    expect(openPath).toHaveBeenCalledTimes(2);
  });
});
