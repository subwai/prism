# @prism/host-renderer

Compact React 19 settings and status UI for the Prism Host desktop app, built with
`@prism/design-system`, Tailwind v4 tokens, and `lucide-react` into `out/host-desktop/renderer/`.

## Organization

| Folder        | What it is for                                                                       |
| ------------- | ------------------------------------------------------------------------------------ |
| `tabs/`       | Top-level settings window tabs (status, pairing, settings, logs).                    |
| `components/` | Reusable cards, dialogs, and rows inside the tabs.                                   |
| `__tests__/`  | Vitest Browser Mode component tests rendered in Chromium against a fake host bridge. |

## Rules

- **No Node, Electron, or `@prism/host-service` imports:** talk to the main process only through
  `window.hostApp` and import IPC and status types from `@prism/host-ipc`.
