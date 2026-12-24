import { photosOfLibrary } from '#frame-tv/library-photos';
import { NO_SLIDESHOW, savedSlideshowFile } from '#frame-tv/saved-slideshow';
import { FrameTVSlideshow } from '#frame-tv/slideshow';
import { requireStartInput } from '#frame-tv/validate';
import { broadcastToWindows, requireRendererSender } from '#hosts/ipc';
import { sessionOf, sessionStorageKey } from '#photos/main/sessions';
import { ArtMode, askDeviceInfo, askPermission, findFrameTVs, FrameTVError } from '@prism/frame-tv';
import { APP_NAME, errorMessage, FRAME_TV_CHANNELS, type FrameTVStartResult } from '@prism/shared';
import { ipcMain, type IpcMainInvokeEvent } from 'electron';

/** Fails unless the TV is there and on: one in standby also answers, and may say it shows art. */
async function requireAwake(address: string): Promise<void> {
  const info = await askDeviceInfo(address);
  if (!info?.isAwake) {
    throw new FrameTVError('unreachable');
  }
}

function createSlideshow(): FrameTVSlideshow {
  return new FrameTVSlideshow({
    askPermission: async (address) => {
      await requireAwake(address);
      return askPermission({ address, clientName: APP_NAME });
    },
    connect: async ({ address, token }) => {
      await requireAwake(address);
      return ArtMode.connect({ address, clientName: APP_NAME, token });
    },
    onStatusChange: (status) => broadcastToWindows(FRAME_TV_CHANNELS.statusChanged, status),
    photosOf: photosOfLibrary,
    save: (saved) => savedSlideshowFile.write(saved),
  });
}

/** Starts what the window asked for, with the photos of the library it has open. */
async function start(
  slideshow: FrameTVSlideshow,
  event: IpcMainInvokeEvent,
  input: unknown,
): Promise<FrameTVStartResult> {
  requireStartInput(input);
  const session = sessionOf(event.sender.id);
  if (!session) {
    return { error: 'Open a library first.', kind: 'failed' };
  }
  const { folderName, intervalMinutes, spec, tv } = input;
  const libraryKey = sessionStorageKey(session);
  try {
    await slideshow.start(tv, { folderName, intervalMinutes, libraryKey, spec });
    return { kind: 'started' };
  } catch (error) {
    return { error: errorMessage(error), kind: 'failed' };
  }
}

/** Lets the window show photos on a Frame TV, and goes on with what Prism last showed on one. */
export function registerFrameTVAPI(): void {
  const slideshow = createSlideshow();
  const resumed = savedSlideshowFile
    .read()
    .then((saved) => slideshow.resume(saved ?? NO_SLIDESHOW));

  function handle(
    channel: string,
    answer: (event: IpcMainInvokeEvent, input: unknown) => unknown,
  ): void {
    ipcMain.handle(channel, async (event, input: unknown) => {
      requireRendererSender(event);
      await resumed;
      return answer(event, input);
    });
  }
  handle(FRAME_TV_CHANNELS.find, async () => {
    const found = await findFrameTVs();
    return found.map(({ address, name }) => ({ address, name }));
  });
  handle(FRAME_TV_CHANNELS.start, (event, input) => start(slideshow, event, input));
  handle(FRAME_TV_CHANNELS.status, () => slideshow.status);
  handle(FRAME_TV_CHANNELS.stop, () => slideshow.stop());
}
