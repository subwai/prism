import { listenOnChannel } from '#ipc-listeners';
import { HIDDEN_CHANNELS, type HiddenFoldersAPI, type HiddenLockStatus } from '@prism/shared';
import { ipcRenderer } from 'electron';

/** Thin IPC bridge for hidden folders and unlock controls in the main process. */
export const hidden: HiddenFoldersAPI = {
  getStatus: () => ipcRenderer.invoke(HIDDEN_CHANNELS.status),
  lock: () => ipcRenderer.invoke(HIDDEN_CHANNELS.lock),
  onOpenSettings: (listener) => listenOnChannel(HIDDEN_CHANNELS.openSettings, () => listener()),
  onStatusChange: (listener) =>
    listenOnChannel<HiddenLockStatus>(HIDDEN_CHANNELS.statusChanged, listener),
  setFolderHidden: (folderId, isHidden) =>
    ipcRenderer.invoke(HIDDEN_CHANNELS.setFolderHidden, folderId, isHidden),
  unlock: (code) => ipcRenderer.invoke(HIDDEN_CHANNELS.unlock, code),
  updateSettings: (input) => ipcRenderer.invoke(HIDDEN_CHANNELS.updateSettings, input),
};
