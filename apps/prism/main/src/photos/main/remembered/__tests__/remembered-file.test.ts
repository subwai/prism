import type * as RememberedFileModule from '#photos/main/remembered/remembered-file';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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

let perFolderFile: typeof RememberedFileModule.perFolderFile;
let rememberedFile: typeof RememberedFileModule.rememberedFile;
let rememberedFilesWritten: typeof RememberedFileModule.rememberedFilesWritten;

beforeAll(async () => {
  vi.resetModules();
  vi.doMock('electron', () => ({
    app: { getPath },
  }));
  ({ perFolderFile, rememberedFile, rememberedFilesWritten } =
    await import('#photos/main/remembered/remembered-file'));
});

afterAll(() => {
  vi.doUnmock('electron');
  vi.resetModules();
});

let userData = '';

beforeEach(async () => {
  vi.clearAllMocks();
  userData = await mkdtemp(path.join(tmpdir(), 'prism-remembered-'));
  getPath.mockReturnValue(userData);
  onTestFinished(() => rm(userData, { force: true, recursive: true }));
});

const parseString = (value: unknown) => (typeof value === 'string' ? value : undefined);
const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

describe('rememberedFile', () => {
  test('returns undefined when missing, malformed, or rejected by parse', async () => {
    const file = rememberedFile('single.json', parseString);
    expect(await file.read()).toBeUndefined();

    await writeFile(path.join(userData, 'single.json'), '{not-json');
    expect(await file.read()).toBeUndefined();

    await writeFile(path.join(userData, 'single.json'), JSON.stringify(42));
    expect(await file.read()).toBeUndefined();
  });

  test('writes values in order and lets reads and rememberedFilesWritten wait for them', async () => {
    const file = rememberedFile('single.json', parseString);
    const first = file.write('first');
    const second = file.write('second');
    await rememberedFilesWritten();
    await Promise.all([first, second]);

    expect(await file.read()).toBe('second');
  });
});

describe('perFolderFile', () => {
  test('remembers separate values per folder root and ignores invalid entries', async () => {
    const file = perFolderFile('per-folder.json', isStringArray);
    await file.write('/Photos/A', ['Trips']);
    await file.write('/Photos/B', ['Album', 'Album/Kids']);

    expect(await file.read('/Photos/A')).toEqual(['Trips']);
    expect(await file.read('/Photos/B')).toEqual(['Album', 'Album/Kids']);
    expect(await file.read('/Photos/Unknown')).toBeUndefined();

    await writeFile(
      path.join(userData, 'per-folder.json'),
      JSON.stringify({ '/Photos/Bad': 'not-an-array', '/Photos/Good': ['Ok'] }),
    );
    expect(await file.read('/Photos/Bad')).toBeUndefined();
    expect(await file.read('/Photos/Good')).toEqual(['Ok']);
  });

  test('keeps only the 32 most recently written folder roots', async () => {
    const file = perFolderFile('capped.json', isStringArray);
    for (let index = 0; index < 32; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- writes in deterministic recency order.
      await file.write(`/Photos/${index}`, [`folder-${index}`]);
    }
    // Refresh root 0 so root 1 becomes the oldest entry to be evicted next.
    await file.write('/Photos/0', ['refreshed']);
    await file.write('/Photos/32', ['newest']);

    expect(await file.read('/Photos/0')).toEqual(['refreshed']);
    expect(await file.read('/Photos/1')).toBeUndefined();
    expect(await file.read('/Photos/2')).toEqual(['folder-2']);
    expect(await file.read('/Photos/32')).toEqual(['newest']);
  });
});
