# @prism/host-preload

Minimal sandboxed preload script for the Prism Host settings window. It exposes the typed
`window.hostApp` bridge from `@prism/host-ipc` over `contextBridge` and builds into
`out/host-desktop/preload/index.cjs`.
