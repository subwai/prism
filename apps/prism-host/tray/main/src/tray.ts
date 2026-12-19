import { buildTrayMenuModel, formatTraySummary, type TrayMenuActionId } from '#tray-format';
import iconPath from '@prism/brand/icon.png?asset';
import type { HostTrayState } from '@prism/host-tray-shared';
import { clipboard, Menu, type MenuItemConstructorOptions, nativeImage, Tray } from 'electron';

const WINDOWS_TRAY_ICON_PX = 16;
const MAC_TRAY_ICON_PX = 18;

/** Callbacks triggered by clicking the tray icon or selecting an item in its native menu. */
export interface HostTrayHandlers {
  onOpenWindow: () => void;
  onQuit: () => void;
  onRestartHost: () => void;
  onStartHost: () => void;
  onStopHost: () => void;
}

/** Manages the native system tray icon, live tooltip, and context menu. */
export class HostTrayIcon {
  readonly #handlers: HostTrayHandlers;
  readonly #tray: Tray;
  #lastState: HostTrayState;

  constructor(initialState: HostTrayState, handlers: HostTrayHandlers) {
    this.#handlers = handlers;
    this.#lastState = initialState;

    const size = process.platform === 'darwin' ? MAC_TRAY_ICON_PX : WINDOWS_TRAY_ICON_PX;
    const image = nativeImage.createFromPath(iconPath).resize({ height: size, width: size });
    this.#tray = new Tray(image);
    this.#tray.on('click', () => {
      this.#handlers.onOpenWindow();
    });
    this.update(initialState);
  }

  update(state: HostTrayState): void {
    this.#lastState = state;
    this.#tray.setToolTip(formatTraySummary(state.connection));
    const entries = buildTrayMenuModel({
      connection: state.connection,
      managedByTray: state.managedByTray,
    });
    const template: MenuItemConstructorOptions[] = entries.map((entry) => this.#toMenuItem(entry));
    this.#tray.setContextMenu(Menu.buildFromTemplate(template));
  }

  #toMenuItem(entry: ReturnType<typeof buildTrayMenuModel>[number]): MenuItemConstructorOptions {
    switch (entry.kind) {
      case 'separator': {
        return { type: 'separator' };
      }
      case 'status': {
        return { enabled: false, label: entry.label };
      }
      case 'action': {
        return {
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

  destroy(): void {
    this.#tray.destroy();
  }

  #dispatchAction(actionId: TrayMenuActionId): void {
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
      case 'quit': {
        this.#handlers.onQuit();
        break;
      }
      // No default
    }
  }
}
