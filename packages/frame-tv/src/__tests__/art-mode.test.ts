import { type FakeTVOptions, startFakeTV } from '#__tests__/fake-tv';
import { ArtMode, parseInnerJSON } from '#art-mode';
import { askPermission } from '#ask-permission';
import { expect, onTestFinished, test, vi } from 'vitest';

const JPEG = Buffer.from('a picture');

async function connectToFakeTV(options?: FakeTVOptions) {
  const tv = await startFakeTV(options);
  const art = await ArtMode.connect({
    address: '127.0.0.1',
    clientName: 'Prism',
    origin: tv.origin,
    token: tv.token,
  });
  onTestFinished(() => art.close());
  return { art, tv };
}

test('adds a picture, shows it, and deletes the one before', async () => {
  const { art, tv } = await connectToFakeTV();

  const first = await art.addPicture(JPEG);
  await art.showPicture(first);
  expect(tv.state.shown).toBe(first);
  expect(tv.pictures.get(first)).toEqual(JPEG);

  const second = await art.addPicture(Buffer.from('another'));
  await art.showPicture(second);
  await art.deletePictures([first]);
  expect(tv.state.shown).toBe(second);
  expect([...tv.pictures.keys()]).toEqual([second]);
});

test('says whether the TV shows art or something someone is watching', async () => {
  const showingArt = await connectToFakeTV();
  expect(await showingArt.art.isShowing()).toBe(true);
  const watching = await connectToFakeTV({ isShowingArt: false });
  expect(await watching.art.isShowing()).toBe(false);
});

test('gets a token when the owner allows Prism, and needs it to connect', async () => {
  const tv = await startFakeTV({ token: 'given' });
  const options = { address: '127.0.0.1', clientName: 'Prism', origin: tv.origin };
  expect(await askPermission(options)).toBe('given');
  await expect(ArtMode.connect({ ...options, token: 'forgotten' })).rejects.toMatchObject({
    kind: 'not-allowed',
  });
});

test('says when the TV is full, and when it refuses for another reason', async () => {
  const full = await connectToFakeTV({ addError: -11 });
  await expect(full.art.addPicture(JPEG)).rejects.toMatchObject({ kind: 'storage-full' });
  const refusing = await connectToFakeTV({ addError: -7 });
  await expect(refusing.art.addPicture(JPEG)).rejects.toMatchObject({ kind: 'refused' });
});

test('counts showing a picture as done on a TV that never answers that', async () => {
  const { art, tv } = await connectToFakeTV({ isQuiet: true });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const shown = art.showPicture('MY_F0001');
  await vi.waitFor(() => expect(tv.state.shown).toBe('MY_F0001'));
  vi.advanceTimersByTime(5000);
  await expect(shown).resolves.toBeUndefined();
});

test('says a TV that is not there can’t be reached', async () => {
  await expect(
    ArtMode.connect({
      address: '127.0.0.1',
      clientName: 'Prism',
      // Nothing listens on port 1.
      origin: 'ws://127.0.0.1:1',
      token: 'token-1',
    }),
  ).rejects.toMatchObject({ kind: 'unreachable' });
});

test('reads JSON written with HTML quotes, as some TVs send it', () => {
  expect(parseInnerJSON('{&#34;port&#34;:1}')).toEqual({ port: 1 });
  expect(parseInnerJSON('not JSON')).toEqual({});
});
