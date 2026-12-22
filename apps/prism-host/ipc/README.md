# @prism/host-ipc

IPC channel names, state types, and the typed preload bridge contract shared by the Prism Host
desktop app's main, preload, and renderer processes.

## Rules

- **Pure types and constants only:** keep this package free of Node, Electron, and React runtime
  code so all three of its processes can import it safely.
