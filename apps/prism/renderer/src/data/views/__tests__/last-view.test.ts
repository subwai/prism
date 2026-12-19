import { fixture } from '#data/__tests__/fixtures';
import { openingURL, rememberView } from '#data/views/last-view';
import { expect, onTestFinished, test, vi } from 'vitest';

/** A local storage holding `items`, as the window's would. */
function stubLocalStorage(items: Record<string, string>) {
  const stored = new Map(Object.entries(items));
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    removeItem: (key: string) => stored.delete(key),
  });
  return stored;
}

test('a library opens in the view the main process remembers, on the folder shown last', async () => {
  stubLocalStorage({});
  const { api, library } = fixture();
  api.viewPreferences.mockResolvedValue({
    depth: 'deep',
    descending: true,
    mode: 'filmstrip',
    sort: 'taken',
  });
  api.currentFolder.mockResolvedValue('Trips/Beach');
  expect(await openingURL(library)).toBe(
    '/library/filmstrip?folder=Trips%2FBeach&depth=deep&sort=taken&order=desc',
  );
});

test('a view kept in local storage by an earlier version moves to the main process once', async () => {
  const stored = stubLocalStorage({
    'view-preferences': JSON.stringify({ descending: true, mode: 'reader', sort: 'size' }),
  });
  const { api, library } = fixture();

  expect(await openingURL(library)).toBe('/library/reader?sort=size&order=desc');
  // Views had no depth then, so it opens on the folder's own photos.
  expect(api.rememberViewPreferences).toHaveBeenCalledExactlyOnceWith({
    depth: 'direct',
    descending: true,
    mode: 'reader',
    sort: 'size',
  });
  expect(stored.has('view-preferences')).toBe(false);

  expect(await openingURL(library)).toBe('/library/reader?sort=size&order=desc');
  expect(api.rememberViewPreferences).toHaveBeenCalledOnce();
});

test('what the main process remembers wins over what local storage still has', async () => {
  const stored = stubLocalStorage({
    'view-preferences': JSON.stringify({ descending: false, mode: 'reader', sort: 'name' }),
  });
  const { api, library } = fixture();
  api.viewPreferences.mockResolvedValue({
    depth: 'direct',
    descending: false,
    mode: 'grid',
    sort: 'name',
  });
  expect(await openingURL(library)).toBe('/library/grid?');
  expect(api.rememberViewPreferences).not.toHaveBeenCalled();
  expect(stored.has('view-preferences')).toBe(false);
});

test('the view is sent to the main process only when it changes', async () => {
  stubLocalStorage({});
  const { api, library } = fixture();
  await openingURL(library);
  const show = (mode: 'grid' | 'filmstrip', query: string) =>
    rememberView({ directoryId: '.', library, mode, params: new URLSearchParams(query) });

  show('grid', '');
  expect(api.rememberViewPreferences).not.toHaveBeenCalled();
  show('filmstrip', 'order=desc');
  show('filmstrip', 'order=desc');
  expect(api.rememberViewPreferences).toHaveBeenCalledExactlyOnceWith({
    depth: 'direct',
    descending: true,
    mode: 'filmstrip',
    sort: 'name',
  });
  show('filmstrip', 'order=desc&depth=deep');
  expect(api.rememberViewPreferences).toHaveBeenLastCalledWith({
    depth: 'deep',
    descending: true,
    mode: 'filmstrip',
    sort: 'name',
  });
});
