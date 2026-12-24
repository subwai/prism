import {
  HOST_APP_CHANNELS,
  type HostAppAPI,
  type HostAppState,
  type UpdateNotice,
} from '@prism/host-ipc';
import { contextBridge, ipcRenderer } from 'electron';

function listenOnChannel<Payload>(
  channel: string,
  listener: (payload: Payload) => void,
): () => void {
  const wrapped = (_event: Electron.IpcRendererEvent, payload: Payload): void => {
    listener(payload);
  };
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
}

const api: HostAppAPI = {
  approveMassChange: (throughSequence) =>
    ipcRenderer.invoke(HOST_APP_CHANNELS.approveMassChange, throughSequence),
  browseFolders: (folderPath) => ipcRenderer.invoke(HOST_APP_CHANNELS.browseFolders, folderPath),
  changePrimaryAddress: (primaryOrigin) =>
    ipcRenderer.invoke(HOST_APP_CHANNELS.changePrimaryAddress, primaryOrigin),
  clearLogsView: () => ipcRenderer.invoke(HOST_APP_CHANNELS.clearLogsView),
  clearThumbnails: () => ipcRenderer.invoke(HOST_APP_CHANNELS.clearThumbnails),
  closePairingWindow: () => ipcRenderer.invoke(HOST_APP_CHANNELS.closePairingWindow),
  copyText: (text) => ipcRenderer.invoke(HOST_APP_CHANNELS.copyText, text),
  getAccentColor: () => ipcRenderer.invoke(HOST_APP_CHANNELS.accentColor),
  getMirrorStatus: () => ipcRenderer.invoke(HOST_APP_CHANNELS.getMirrorStatus),
  getState: () => ipcRenderer.invoke(HOST_APP_CHANNELS.getState),
  makeMirror: (wanted) => ipcRenderer.invoke(HOST_APP_CHANNELS.makeMirror, wanted),
  makePrimary: () => ipcRenderer.invoke(HOST_APP_CHANNELS.makePrimary),
  onAccentColorChange: (listener) =>
    listenOnChannel<string | null>(HOST_APP_CHANNELS.accentColorChanged, listener),
  onStateChange: (listener) =>
    listenOnChannel<HostAppState>(HOST_APP_CHANNELS.stateChanged, listener),
  openPairingWindow: (input) => ipcRenderer.invoke(HOST_APP_CHANNELS.openPairingWindow, input),
  platform: process.platform,
  renameDevice: (input) => ipcRenderer.invoke(HOST_APP_CHANNELS.renameDevice, input),
  resetOwnership: (input) => ipcRenderer.invoke(HOST_APP_CHANNELS.resetOwnership, input),
  restartHost: () => ipcRenderer.invoke(HOST_APP_CHANNELS.restartHost),
  revokeDevice: (deviceId) => ipcRenderer.invoke(HOST_APP_CHANNELS.revokeDevice, deviceId),
  setLibraryRoot: (folderPath) => ipcRenderer.invoke(HOST_APP_CHANNELS.setLibraryRoot, folderPath),
  setStartOnLogin: (enabled) => ipcRenderer.invoke(HOST_APP_CHANNELS.setStartOnLogin, enabled),
  startHost: () => ipcRenderer.invoke(HOST_APP_CHANNELS.startHost),
  stopHost: () => ipcRenderer.invoke(HOST_APP_CHANNELS.stopHost),
  updateDeviceRole: (input) => ipcRenderer.invoke(HOST_APP_CHANNELS.updateDeviceRole, input),
  updateSettings: (patch) => ipcRenderer.invoke(HOST_APP_CHANNELS.updateSettings, patch),
  updates: {
    defer: () => ipcRenderer.invoke(HOST_APP_CHANNELS.deferUpdate),
    install: () => ipcRenderer.invoke(HOST_APP_CHANNELS.installUpdate),
    onNotice: (listener) => {
      let stopped = false;
      const stopListening = listenOnChannel<UpdateNotice>(HOST_APP_CHANNELS.updateNotice, listener);
      ipcRenderer
        .invoke(HOST_APP_CHANNELS.getUpdateNotice)
        .then((notice: UpdateNotice | null) => {
          if (notice && !stopped) {
            listener(notice);
          }
        })
        .catch(() => null);
      return () => {
        stopped = true;
        stopListening();
      };
    },
    onReady: (listener) => {
      let stopped = false;
      const stopListening = listenOnChannel(HOST_APP_CHANNELS.updateReady, () => {
        listener();
      });
      ipcRenderer
        .invoke(HOST_APP_CHANNELS.isUpdateReady)
        .then((ready: boolean) => {
          if (ready && !stopped) {
            listener();
          }
        })
        .catch(() => null);
      return () => {
        stopped = true;
        stopListening();
      };
    },
  },
};

contextBridge.exposeInMainWorld('hostApp', api);
