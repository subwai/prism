# @prism/host-tray-preload

Minimal sandboxed preload script for the Prism Host tray settings window. It exposes the typed
`window.hostTray` bridge from `@prism/host-tray-shared` over `contextBridge` and builds into
`out/host-tray/preload/index.cjs`.
