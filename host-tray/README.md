# @prism/host-tray

Desktop tray application and compact settings window for Prism Host on Windows and macOS. It gives
Prism Host a single-program desktop experience while leaving `@prism/host` plain Node with no
Electron dependency.

## Organization

`src/` is split by Electron process boundary, built by `electron.vite.config.ts` into
`out/host-tray/`:

| Folder      | What it is for                                                                                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shared/`   | IPC channel names, state types, and the typed bridge contract shared by main, preload, and renderer.                                                              |
| `main/`     | Single-instance lifecycle, control-directory discovery, OS service control, loopback control client, host supervisor, native tray menu, settings window, and IPC. |
| `preload/`  | Minimal sandboxed `contextBridge` exposing `window.hostTray` to the renderer.                                                                                     |
| `renderer/` | Compact React 19 settings and status UI built with `@prism/design-system`, Tailwind v4 tokens, and `lucide-react`.                                                |

## Rules

- **Talk to the host over the loopback control API only:** never import `@prism/host` server
  internals or open `host.db` directly from `main/` or `renderer/`. Import control schemas, paths,
  and types from `@prism/host/control`.
- **Keep idle memory bounded:** create the settings `BrowserWindow` on demand and let closing it
  destroy the window while the tray icon stays running. Keep the log buffer capped at 500 entries.
- **Respect external services and private key boundaries:** only shut down the host process when
  the tray app itself spawned it (standalone/dev mode or explicit `--data-dir`). When an OS service
  is installed (the Windows `PrismHost` service or macOS `com.subwai.prism.host` LaunchAgent),
  Start, Stop and Restart control the service rather than spawning a duplicate Node process, quit
  leaves the service running, and on Windows the tray reads `control.json` from the read-only
  `%ProgramData%\Prism Host\control` folder without ever touching `host.db`.
- **Strict Electron security:** the settings window runs with `contextIsolation: true`,
  `nodeIntegration: false`, and `sandbox: true`. Validate every renderer IPC payload in `main/`.
- **Tests:** keep main-process unit tests in `src/main/__tests__/` (using temp data directories
  with `announce: false` and `remoteAccess: false`) and browser component tests in
  `src/renderer/__tests__/`.
