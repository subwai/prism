import { type LibraryPhotos, pickPhoto, type ViewWorker } from '#frame-tv/library-photos';
import { NO_SLIDESHOW, type SavedSlideshow, type Show } from '#frame-tv/saved-slideshow';
import { FrameTVSlideshow, type TVConnection } from '#frame-tv/slideshow';
import { FrameTVError } from '@prism/frame-tv';
import { emptyFilter, MINUTE_MS, type PhotoEntry, type ViewSpec } from '@prism/shared';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const SPEC: ViewSpec = {
  descending: true,
  directoryId: 'Trips',
  filter: emptyFilter(),
  recursive: true,
  search: '',
  show: 'all',
  sort: 'modified',
  suggesting: false,
};
const PLACE = { address: '192.168.1.20', name: 'Hall' };
const SHOW: Show = {
  folderName: 'Trips',
  intervalMinutes: 15,
  libraryKey: '/photos',
  spec: SPEC,
};

function photo(name: string): PhotoEntry {
  return { id: `Trips/${name}`, kind: 'image', name, parentId: 'Trips' };
}

/** A TV and a library in memory, and a slideshow between them. */
function setUp() {
  const onTV = new Set<string>();
  const world = {
    isLibraryOpen: true,
    isShowingArt: true,
    nextPhoto: 1,
    onTV,
    saved: NO_SLIDESHOW as SavedSlideshow,
    shown: null as string | null,
    uploads: 0,
  };
  const connection: TVConnection = {
    addPicture: () => {
      world.uploads += 1;
      const id = `MY_F${world.uploads}`;
      onTV.add(id);
      return Promise.resolve(id);
    },
    close: vi.fn(),
    deletePictures: (ids) => {
      for (const id of ids) {
        onTV.delete(id);
      }
      return Promise.resolve();
    },
    isShowing: () => Promise.resolve(world.isShowingArt),
    showPicture: (id) => {
      world.shown = id;
      return Promise.resolve();
    },
  };
  const photos: LibraryPhotos = {
    pick: vi.fn(() => {
      const picked = photo(`${world.nextPhoto}.jpg`);
      world.nextPhoto += 1;
      return Promise.resolve(picked);
    }),
    readPicture: vi.fn(() => Promise.resolve(new Uint8Array(1))),
  };
  const askPermission = vi.fn(() => Promise.resolve('token-1'));
  const connect = vi.fn(() => Promise.resolve(connection));
  const slideshow = new FrameTVSlideshow({
    askPermission,
    connect,
    onStatusChange: vi.fn(),
    photosOf: () => (world.isLibraryOpen ? photos : null),
    save: (saved) => {
      world.saved = saved;
      return Promise.resolve();
    },
  });
  return { askPermission, connect, photos, slideshow, world };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('showing photos on a Frame TV', () => {
  test('shows one at once and the next after the interval, leaving only that on the TV', async () => {
    const { slideshow, world } = setUp();
    await slideshow.start(PLACE, SHOW);
    await slideshow.underWay;
    expect(world.shown).toBe('MY_F1');
    expect(slideshow.status).toMatchObject({ kind: 'on', problem: null, shownPhoto: '1.jpg' });

    await vi.advanceTimersByTimeAsync(14 * MINUTE_MS);
    expect(world.shown).toBe('MY_F1');
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    expect(world.shown).toBe('MY_F2');
    expect([...world.onTV]).toEqual(['MY_F2']);
    expect(world.saved.uploadedIds).toEqual(['MY_F2']);
  });

  test('leaves a TV someone is watching alone, reading no photo, and goes on after', async () => {
    const { photos, slideshow, world } = setUp();
    world.isShowingArt = false;
    await slideshow.start(PLACE, SHOW);
    await slideshow.underWay;
    expect(world.uploads).toBe(0);
    expect(photos.readPicture).not.toHaveBeenCalled();
    expect(slideshow.status).toMatchObject({
      problem: expect.stringContaining('art mode') as string,
    });

    world.isShowingArt = true;
    await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);
    expect(world.shown).toBe('MY_F1');
    expect(slideshow.status).toMatchObject({ problem: null });
  });

  test('goes on after a restart once the library is open, and deletes the photo from before', async () => {
    const { askPermission, slideshow, world } = setUp();
    world.isLibraryOpen = false;
    world.onTV.add('MY_F0');
    slideshow.resume({ show: SHOW, tv: { ...PLACE, token: 'token-1' }, uploadedIds: ['MY_F0'] });
    await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);
    expect(slideshow.status).toMatchObject({ problem: expect.stringContaining('Open') as string });

    world.isLibraryOpen = true;
    await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);
    expect([...world.onTV]).toEqual(['MY_F1']);
    expect(askPermission).not.toHaveBeenCalled();
  });

  test('stops, keeping the last photo on the TV and the TV to offer again', async () => {
    const { slideshow, world } = setUp();
    await slideshow.start(PLACE, SHOW);
    await slideshow.underWay;
    await slideshow.stop();
    await vi.advanceTimersByTimeAsync(60 * MINUTE_MS);
    expect(world.uploads).toBe(1);
    expect([...world.onTV]).toEqual(['MY_F1']);
    expect(slideshow.status).toEqual({ kind: 'off', lastTV: PLACE });
  });

  test('never deletes by one TV’s IDs from another that has its address now', async () => {
    const { askPermission, connect, slideshow, world } = setUp();
    await slideshow.start(PLACE, SHOW);
    await slideshow.underWay;
    // The other TV has a picture of its owner's with the same ID, and doesn't know the token.
    connect.mockRejectedValueOnce(new FrameTVError('not-allowed'));
    askPermission.mockResolvedValueOnce('token-2');
    await slideshow.start(PLACE, SHOW);
    await slideshow.underWay;
    expect([...world.onTV]).toEqual(['MY_F1', 'MY_F2']);
    await slideshow.stop();
  });

  test('asks the owner again only when the TV has forgotten Prism', async () => {
    const { askPermission, connect, slideshow } = setUp();
    await slideshow.start(PLACE, SHOW);
    await slideshow.underWay;
    await slideshow.start(PLACE, SHOW);
    await slideshow.underWay;
    expect(askPermission).toHaveBeenCalledOnce();

    connect.mockRejectedValueOnce(new FrameTVError('not-allowed'));
    await slideshow.start(PLACE, SHOW);
    expect(askPermission).toHaveBeenCalledTimes(2);

    connect.mockRejectedValueOnce(new FrameTVError('unreachable'));
    await expect(slideshow.start(PLACE, SHOW)).rejects.toMatchObject({ kind: 'unreachable' });
    await slideshow.stop();
  });
});

/** A library's worker with one view, of `rows`. */
function fakeWorker(rows: PhotoEntry[]) {
  const calls: { method: string; args: unknown[] }[] = [];
  const answers: Record<string, (...args: never[]) => unknown> = {
    closeView: () => null,
    openView: () => ({ count: rows.length, version: 1, viewId: 'view-1' }),
    viewRows: (_viewId: string, _version: number, start: number, count: number) =>
      rows.slice(start, start + count),
  };
  const worker = {
    call: (method: string, ...args: unknown[]) => {
      calls.push({ args, method });
      return Promise.resolve(answers[method]?.(...(args as never[])));
    },
  } as unknown as ViewWorker;
  return { calls, worker };
}

describe('picking a photo', () => {
  test('opens a view of only the photos, reads one row at a time, and closes it', async () => {
    const { calls, worker } = fakeWorker([photo('1.jpg')]);
    expect(await pickPhoto(worker, SPEC, new Set())).toMatchObject({ name: '1.jpg' });
    expect(calls).toEqual([
      { args: [{ ...SPEC, descending: false, show: 'images', sort: 'name' }], method: 'openView' },
      { args: ['view-1', 1, 0, 1], method: 'viewRows' },
      { args: ['view-1'], method: 'closeView' },
    ]);
  });

  test('avoids recent photos, but shows one again rather than nothing', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0.9);
    const { worker } = fakeWorker([photo('1.jpg'), photo('2.jpg')]);
    expect(await pickPhoto(worker, SPEC, new Set(['Trips/1.jpg']))).toMatchObject({
      name: '2.jpg',
    });
    random.mockRestore();

    const only = fakeWorker([photo('1.jpg')]);
    expect(await pickPhoto(only.worker, SPEC, new Set(['Trips/1.jpg']))).toMatchObject({
      name: '1.jpg',
    });
    const empty = fakeWorker([]);
    expect(await pickPhoto(empty.worker, SPEC, new Set())).toBeNull();
  });
});
