# The photo worker

Each library Prism opens gets a worker of its own, a separate utility process that answers the
window's calls over a `MessagePort`. The library engine itself—reading folders, reading photos'
details, watching for changes, edits, Trash and disk calls—lives in `@prism/library` (see
[its README](../../../../../../packages/library/README.md)).

This folder holds only the desktop worker's side: talking to the main process and the windows,
keeping the windows' open views, and ordering work for what the window currently shows.

## The layers

| Folder       | What it's for                                                                                                           |
| ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `messages/`  | Talks to the main process and the windows: checks what arrives, passes it on, relays still images, and pushes events.   |
| `views/`     | The views a window has open over the catalog, their folder reads, and Trash plans for what a view shows.                |
| `on-screen/` | Tracks what the window has on screen: thumbnails on show, thumbnails ahead of the scroll, and tiles of folders on show. |

## The rules

- **No file-system or Electron UI code here.** Every call to the library's files goes through
  `@prism/library`, and only the worker's entry file (`src/photos-worker.ts`) imports Electron's
  `MessagePortMain` type.
- **Check what a window sends.** Every method exposed to the window checks its arguments with the
  shared checks in `photos/` or `@prism/library` before doing anything.
- **Order on-screen work through the library's scheduler.** Thumbnails on show, thumbnails ahead
  of the scroll, conversions and folder tiles all run through `@prism/library`'s scheduler so work
  on screen goes ahead of background indexing and details reads.
- **Keep reusable library logic in `@prism/library`.** Anything a plain-Node host also needs
  belongs in `@prism/library`, not here.

## Where new code goes

| You're adding                                  | Put it in                                                                                                                       |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| A new call from the window or main process     | A method on the worker's backend in `messages/` that checks its arguments and calls `@prism/library`, `views/` or `on-screen/`. |
| A new message the worker sends without asking  | `messages/`, beside the activity and folder-change reports.                                                                     |
| View management or view-based Trash planning   | `views/`.                                                                                                                       |
| Work driven by what the window shows on screen | `on-screen/`.                                                                                                                   |
| Library disk work, indexing, details or edits  | `@prism/library`; see [its README](../../../../../../packages/library/README.md#where-new-code-goes).                           |
