# @prism/host-main

Electron main process for the Prism Host desktop app on Windows and macOS. It owns the
single-instance lifecycle, control-directory discovery, OS service control, loopback control
client, host supervisor, automatic updates, the status icon and its menu (in the Windows system
tray or the macOS menu bar), the macOS application menu, the on-demand settings window, and IPC
handlers, building into `out/host-desktop/main/`.

## Organization

| Folder         | What it is for                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `control/`     | The client of the host's loopback control API: its requests, its errors and its stream of events.                         |
| `supervisor/`  | Finding the host that runs, or starting one: attaching to it, controlling the OS service, and a process of the app's own. |
| `status-icon/` | The icon in the tray or menu bar, and its menu.                                                                           |

Loose files in `src/` are the entry point and the app-wide parts with one module each, such as the
settings window, its IPC handlers and where the host's data is.

## Rules

- **One folder for all of Prism Host:** the host's data and Electron's own files, such as
  Chromium's caches, go in a folder named `Prism Host`, as for the installed app. A
  `dev:host` run uses `Prism Host (dev)` instead and never attaches to an installed
  service, so trying out a change never touches the host the user really uses. A
  `start:host` run counts as the real one. The name is decided in one module beside the
  entry point, and every path in this package uses it.

- **Talk to the host over the loopback control API only:** never import `@prism/host-service` server
  internals or open `host.db` directly. Import control schemas, paths, and types from
  `@prism/host-service/control`.
- **Keep idle memory bounded:** create the settings `BrowserWindow` on demand and let closing it
  destroy the window while the status icon stays running. Keep the log buffer capped at 500 entries.
- **Leave the macOS Dock only once another app is active:** Prism Host is in the Dock while its
  window is open. Leaving it also removes the app's menus, so doing that while Prism Host is still
  the active app makes the menu bar jump.
- **Respect external services and private key boundaries:** only shut down the host process when
  the desktop app itself spawned it (macOS, standalone/dev mode, or explicit `--data-dir`). When
  the Windows `PrismHost` service is installed, Start, Stop and Restart control the service rather
  than spawning a duplicate Node process, quit leaves the service running, and the desktop app
  reads `control.json` from the read-only `%ProgramData%\Prism Host\control` folder without ever
  touching `host.db`. On macOS, the menu-bar app spawns and stops its bundled host directly, so
  quitting Prism Host stops the host and **Start on login** uses macOS Login Items.
- **Strict Electron security:** the settings window runs with `contextIsolation: true`,
  `nodeIntegration: false`, and `sandbox: true`. Validate every renderer IPC payload here.
