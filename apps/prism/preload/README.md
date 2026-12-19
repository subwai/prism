# @prism/preload

The bridge between the window and the main process. It runs in the window before the page does,
with access to Electron's IPC, and hands the page one object, `globalThis.mainProcess`, with
everything the page may ask of the main process. The page itself has no access to Node or
Electron.

## Layout

`src/` is flat: an entry file that builds `globalThis.mainProcess` and hands it to the page with
`contextBridge`, a module for each part of the API that has more to it than one call, such as
the library's, and the helpers they share.

When a folder opens, the main process hands the preload a message port to that folder's photo
worker, with the library session's ID. The preload passes both on to the page with
`window.postMessage`, addressed to the app's own origin, and the page calls the worker over the
port itself, so the worker's answers reach the page without a copy through the `contextBridge`.

## Rules

- **The shape of `globalThis.mainProcess` is `MainProcessAPI`, in `@prism/shared`,** with the
  channel names. Change the type there first, then add the call here, and the page and the main
  process follow.
- **Only the main process's calls go through here.** A call to the library's worker belongs in
  the page's data layer, which calls the worker over its port.
- **Keep it thin.** Each part of the API sends a message and passes on the answer, or passes
  updates on to the page's listeners. What a call does is decided in the main process or the
  worker, and what the page shows in the renderer.
- **It's one CommonJS file.** A sandboxed preload can't load other files, so the build bundles
  everything it imports into one file. It has no Node, so it imports `@prism/shared`'s main
  entry, never a Node-only one such as `@prism/shared/sqlite`.
