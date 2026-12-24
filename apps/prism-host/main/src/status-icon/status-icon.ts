import {
  buildStatusMenu,
  formatStatusSummary,
  type StatusMenuActionId,
} from '#status-icon/status-menu';
import iconPath from '@prism/brand/host-icon.png?asset';
import type { HostAppState, UpdateState } from '@prism/host-ipc';
import { clipboard, Menu, type MenuItemConstructorOptions, nativeImage, Tray } from 'electron';

const WINDOWS_ICON_PX = 16;
const MAC_ICON_PX = 18;

/** Callbacks triggered by clicking the status icon or selecting an item in its native menu. */
export interface StatusIconHandlers {
  onCheckForUpdates: () => void;
  onInstallUpdate: () => void;
  onOpenWindow: () => void;
  onQuit: () => void;
  onRestartHost: () => void;
  onStartHost: () => void;
  onStopHost: () => void;
}

/** Manages the status icon (the Windows system tray or the macOS menu bar), live tooltip, and context menu. */
export class StatusIcon {
  readonly #handlers: StatusIconHandlers;
  readonly #icon: Tray;
  #lastState: HostAppState;
  #updateState: UpdateState = 'idle';

  constructor(initialState: HostAppState, handlers: StatusIconHandlers) {
    this.#handlers = handlers;
    this.#lastState = initialState;

    const size = process.platform === 'darwin' ? MAC_ICON_PX : WINDOWS_ICON_PX;
    const image = nativeImage.createFromPath(iconPath).resize({ height: size, width: size });
    this.#icon = new Tray(image);
    this.#icon.on('click', () => {
      this.#handlers.onOpenWindow();
    });
    this.update(initialState);
  }

  update(state: HostAppState): void {
    this.#lastState = state;
    this.#renderMenu();
  }

  setUpdateState(updateState: UpdateState): void {
    this.#updateState = updateState;
    this.#renderMenu();
  }

  #renderMenu(): void {
    this.#icon.setToolTip(formatStatusSummary(this.#lastState.connection));
    const entries = buildStatusMenu({
      connection: this.#lastState.connection,
      startedByApp: this.#lastState.startedByApp,
      updateState: this.#updateState,
    });
    const template: MenuItemConstructorOptions[] = entries.map((entry) => this.#toMenuItem(entry));
    this.#icon.setContextMenu(Menu.buildFromTemplate(template));
  }

  #toMenuItem(entry: ReturnType<typeof buildStatusMenu>[number]): MenuItemConstructorOptions {
    switch (entry.kind) {
      case 'separator': {
        return { type: 'separator' };
      }
      case 'status': {
        return { enabled: false, label: entry.label };
      }
      case 'action': {
        return {
          ...(process.platform === 'darwin' && entry.badge ? { badge: entry.badge } : {}),
          click: () => {
            this.#dispatchAction(entry.id);
          },
          enabled: entry.enabled,
          label: entry.label,
        };
      }
      // No default
    }
  }

  /** Replaces the menu while the app waits for the host to stop, so nothing in it can be chosen. */
  showQuitting(): void {
    const label = 'Prism Host — Quitting…';
    this.#icon.setToolTip(label);
    this.#icon.setContextMenu(Menu.buildFromTemplate([{ enabled: false, label }]));
  }

  destroy(): void {
    this.#icon.destroy();
  }

  #dispatchAction(actionId: StatusMenuActionId): void {
    switch (actionId) {
      case 'open-window': {
        this.#handlers.onOpenWindow();
        break;
      }
      case 'copy-setup-code': {
        if (
          this.#lastState.connection.kind === 'connected' &&
          this.#lastState.connection.status.pairingWindow
        ) {
          clipboard.writeText(this.#lastState.connection.status.pairingWindow.code);
        }
        break;
      }
      case 'start-host': {
        this.#handlers.onStartHost();
        break;
      }
      case 'restart-host': {
        this.#handlers.onRestartHost();
        break;
      }
      case 'stop-host': {
        this.#handlers.onStopHost();
        break;
      }
      case 'check-for-updates': {
        this.#handlers.onCheckForUpdates();
        break;
      }
      case 'install-update': {
        this.#handlers.onInstallUpdate();
        break;
      }
      case 'quit': {
        this.#handlers.onQuit();
        break;
      }
      // No default
    }
  }
}
