import { HOST_TRAY_CHANNELS, type HostTrayAPI, type HostTrayState } from '@prism/host-tray-shared';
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

const api: HostTrayAPI = {
  browseFolders: (folderPath) => ipcRenderer.invoke(HOST_TRAY_CHANNELS.browseFolders, folderPath),
  clearLogsView: () => ipcRenderer.invoke(HOST_TRAY_CHANNELS.clearLogsView),
  closePairingWindow: () => ipcRenderer.invoke(HOST_TRAY_CHANNELS.closePairingWindow),
  copyText: (text) => ipcRenderer.invoke(HOST_TRAY_CHANNELS.copyText, text),
  getAccentColor: () => ipcRenderer.invoke(HOST_TRAY_CHANNELS.accentColor),
  getState: () => ipcRenderer.invoke(HOST_TRAY_CHANNELS.getState),
  onAccentColorChange: (listener) =>
    listenOnChannel<string | null>(HOST_TRAY_CHANNELS.accentColorChanged, listener),
  onStateChange: (listener) =>
    listenOnChannel<HostTrayState>(HOST_TRAY_CHANNELS.stateChanged, listener),
  openPairingWindow: (input) => ipcRenderer.invoke(HOST_TRAY_CHANNELS.openPairingWindow, input),
  platform: process.platform,
  renameDevice: (input) => ipcRenderer.invoke(HOST_TRAY_CHANNELS.renameDevice, input),
  resetOwnership: (input) => ipcRenderer.invoke(HOST_TRAY_CHANNELS.resetOwnership, input),
  restartHost: () => ipcRenderer.invoke(HOST_TRAY_CHANNELS.restartHost),
  revokeDevice: (deviceId) => ipcRenderer.invoke(HOST_TRAY_CHANNELS.revokeDevice, deviceId),
  setLibraryRoot: (folderPath) => ipcRenderer.invoke(HOST_TRAY_CHANNELS.setLibraryRoot, folderPath),
  setStartOnLogin: (enabled) => ipcRenderer.invoke(HOST_TRAY_CHANNELS.setStartOnLogin, enabled),
  startHost: () => ipcRenderer.invoke(HOST_TRAY_CHANNELS.startHost),
  stopHost: () => ipcRenderer.invoke(HOST_TRAY_CHANNELS.stopHost),
  updateDeviceRole: (input) => ipcRenderer.invoke(HOST_TRAY_CHANNELS.updateDeviceRole, input),
  updateSettings: (patch) => ipcRenderer.invoke(HOST_TRAY_CHANNELS.updateSettings, patch),
};

contextBridge.exposeInMainWorld('hostTray', api);
