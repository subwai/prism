import { frameTV } from '#frame-tv';
import { handOver } from '#hand-over';
import { hidden } from '#hidden';
import { hosts } from '#hosts';
import { listenOnChannel } from '#ipc-listeners';
import { photos } from '#photos';
import type { Command } from '@prism/keybindings';
import {
  APPEARANCE_CHANNELS,
  COMMAND_CHANNEL,
  DEBUG_ARGUMENT,
  DEVELOPMENT_ARGUMENT,
  enableDebug,
  FULL_SCREEN_CHANNELS,
  KEYBINDING_CHANNELS,
  type KeybindingsState,
  type MainProcessAPI,
  MENU_CHANNELS,
  PHOTO_CHANNELS,
  UPDATE_CHANNELS,
  type UpdateNotice,
} from '@prism/shared';
import { contextBridge, ipcRenderer } from 'electron';

// The sandbox hides the environment, so the main process passes `DEBUG` as an argument.
const debug =
  process.argv
    .find((argument) => argument.startsWith(DEBUG_ARGUMENT))
    ?.slice(DEBUG_ARGUMENT.length) ?? '';
enableDebug(debug);

const api: MainProcessAPI = {
  appearance: {
    getAccentColor: () => ipcRenderer.invoke(APPEARANCE_CHANNELS.accentColor),
    onAccentColorChange: (listener) =>
      listenOnChannel<string | null>(APPEARANCE_CHANNELS.accentColorChanged, listener),
  },
  debug,
  development: process.argv.includes(DEVELOPMENT_ARGUMENT),
  frameTV,
  fullScreen: {
    onChange: (listener) => listenOnChannel<boolean>(FULL_SCREEN_CHANNELS.changed, listener),
    set: (fullScreen) => ipcRenderer.invoke(FULL_SCREEN_CHANNELS.set, fullScreen),
  },
  handOver,
  hidden,
  hosts,
  keybindings: {
    get: () => ipcRenderer.invoke(KEYBINDING_CHANNELS.get),
    onChange: (listener) =>
      listenOnChannel<KeybindingsState>(KEYBINDING_CHANNELS.changed, listener),
    open: () => ipcRenderer.invoke(KEYBINDING_CHANNELS.open),
  },
  menu: {
    popUp: (position) => ipcRenderer.invoke(MENU_CHANNELS.popUp, position),
  },
  onCommand: (listener) => listenOnChannel<Command>(COMMAND_CHANNEL, listener),
  outbox: {
    addPhotos: (folderId) => ipcRenderer.invoke(PHOTO_CHANNELS.addPhotos, folderId),
  },
  photos,
  platform: process.platform,
  updates: {
    install: () => ipcRenderer.invoke(UPDATE_CHANNELS.install),
    onNotice: (listener) => listenOnChannel<UpdateNotice>(UPDATE_CHANNELS.notice, listener),
    onReady: (listener) => {
      let listening = true;
      const stopListening = listenOnChannel(UPDATE_CHANNELS.ready, () => listener());
      // An update may have downloaded before the window opened.
      ipcRenderer
        .invoke(UPDATE_CHANNELS.isReady)
        .then((ready: boolean) => {
          if (ready && listening) {
            listener();
          }
        })
        .catch(() => null);
      return () => {
        listening = false;
        stopListening();
      };
    },
  },
};

// The page adds its own calls to the open library's worker, and keeps the whole as
// `globalThis.app`.
contextBridge.exposeInMainWorld('mainProcess', api);
