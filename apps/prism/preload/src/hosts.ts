import { listenOnChannel } from '#ipc-listeners';
import { type DiscoveredHost, HOST_CHANNELS, type HostsAPI, type SavedHost } from '@prism/shared';
import { ipcRenderer } from 'electron';

/** Thin IPC bridge for discovering, pairing with, and managing Prism Hosts in main. */
export const hosts: HostsAPI = {
  approveMassChange: (input) => ipcRenderer.invoke(HOST_CHANNELS.approveMassChange, input),
  browseFolders: (hostId, folderPath) =>
    ipcRenderer.invoke(HOST_CHANNELS.browseFolders, hostId, folderPath),
  closePairingWindow: (hostId) => ipcRenderer.invoke(HOST_CHANNELS.closePairingWindow, hostId),
  decideEdit: (input) => ipcRenderer.invoke(HOST_CHANNELS.decideEdit, input),
  discoveredHosts: () => ipcRenderer.invoke(HOST_CHANNELS.discoveredHosts),
  editsForOwner: (hostId) => ipcRenderer.invoke(HOST_CHANNELS.editsForOwner, hostId),
  followPrimary: (input) => ipcRenderer.invoke(HOST_CHANNELS.followPrimary, input),
  getStatus: (hostId) => ipcRenderer.invoke(HOST_CHANNELS.getStatus, hostId),
  listDevices: (hostId) => ipcRenderer.invoke(HOST_CHANNELS.listDevices, hostId),
  localDevice: () => ipcRenderer.invoke(HOST_CHANNELS.localDevice),
  makeMirror: (input) => ipcRenderer.invoke(HOST_CHANNELS.makeMirror, input),
  makePrimary: (hostId) => ipcRenderer.invoke(HOST_CHANNELS.makePrimary, hostId),
  mirrorStatus: (hostId) => ipcRenderer.invoke(HOST_CHANNELS.mirrorStatus, hostId),
  movePrimary: (input) => ipcRenderer.invoke(HOST_CHANNELS.movePrimary, input),
  onDiscoveredHostsChange: (listener) =>
    listenOnChannel<DiscoveredHost[]>(HOST_CHANNELS.discoveredChanged, listener),
  onSavedHostsChange: (listener) =>
    listenOnChannel<SavedHost[]>(HOST_CHANNELS.savedChanged, listener),
  openPairingWindow: (input) => ipcRenderer.invoke(HOST_CHANNELS.openPairingWindow, input),
  pair: (input) => ipcRenderer.invoke(HOST_CHANNELS.pair, input),
  promoteMirror: (input) => ipcRenderer.invoke(HOST_CHANNELS.promoteMirror, input),
  removeSavedHost: (hostId) => ipcRenderer.invoke(HOST_CHANNELS.removeSavedHost, hostId),
  renameDevice: (input) => ipcRenderer.invoke(HOST_CHANNELS.renameDevice, input),
  revokeDevice: (input) => ipcRenderer.invoke(HOST_CHANNELS.revokeDevice, input),
  savedHosts: () => ipcRenderer.invoke(HOST_CHANNELS.savedHosts),
  setKeptDays: (input) => ipcRenderer.invoke(HOST_CHANNELS.setKeptDays, input),
  setLibraryRoot: (input) => ipcRenderer.invoke(HOST_CHANNELS.setLibraryRoot, input),
  startDiscovery: () => ipcRenderer.invoke(HOST_CHANNELS.startDiscovery),
  stopDiscovery: () => ipcRenderer.invoke(HOST_CHANNELS.stopDiscovery),
  updateAddresses: (input) => ipcRenderer.invoke(HOST_CHANNELS.updateAddresses, input),
  updateDeviceRole: (input) => ipcRenderer.invoke(HOST_CHANNELS.updateDeviceRole, input),
  updatePrimaryAddress: (input) => ipcRenderer.invoke(HOST_CHANNELS.updatePrimaryAddress, input),
  wake: (hostId) => ipcRenderer.invoke(HOST_CHANNELS.wake, hostId),
};
