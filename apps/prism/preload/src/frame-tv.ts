import { listenOnChannel } from '#ipc-listeners';
import { FRAME_TV_CHANNELS, type FrameTVAPI, type FrameTVStatus } from '@prism/shared';
import { ipcRenderer } from 'electron';

/** Thin IPC bridge for showing photos on a TV that hangs as a picture frame. */
export const frameTV: FrameTVAPI = {
  find: () => ipcRenderer.invoke(FRAME_TV_CHANNELS.find),
  onStatusChange: (listener) =>
    listenOnChannel<FrameTVStatus>(FRAME_TV_CHANNELS.statusChanged, listener),
  start: (input) => ipcRenderer.invoke(FRAME_TV_CHANNELS.start, input),
  status: () => ipcRenderer.invoke(FRAME_TV_CHANNELS.status),
  stop: () => ipcRenderer.invoke(FRAME_TV_CHANNELS.stop),
};
