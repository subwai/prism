import { listenOnChannel } from '#ipc-listeners';
import { HAND_OVER_CHANNELS, type HandOverActivity, type HandOverAPI } from '@prism/shared';
import { ipcRenderer } from 'electron';

/** Thin IPC bridge for handing this Mac's catalog of a share to a Prism Host. */
export const handOver: HandOverAPI = {
  activity: () => ipcRenderer.invoke(HAND_OVER_CHANNELS.activity),
  onActivity: (listener) =>
    listenOnChannel<HandOverActivity>(HAND_OVER_CHANNELS.activityChanged, listener),
  startFromHost: (hostId) => ipcRenderer.invoke(HAND_OVER_CHANNELS.startFromHost, hostId),
  startToHost: (hostId) => ipcRenderer.invoke(HAND_OVER_CHANNELS.startToHost, hostId),
};
