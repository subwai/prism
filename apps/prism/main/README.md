# @prism/main

Electron's main process, and the processes it starts. It makes the window and the menu bar,
checks for updates, serves the app's pages and the `media:` URLs, and starts a photo worker for
each library the user opens. How it fits into the app is in
[docs/architecture.md](../../../docs/architecture.md).

## Five programs in one package

The build makes five programs from this folder. Each starts from an entry file at the top of
`src/`, which the build config names:

| Program              | Runs in                                              | What it does                                                                        |
| -------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------- |
| the main process     | the app's main process                               | starts the app: its window, menu, protocols, host pairing/admin and updates         |
| the photo worker     | a utility process for each open local/SMB library    | reads the library's folder and keeps its shared catalog                             |
| the host worker      | a utility process for each open Prism Host library   | syncs a standalone per-host catalog and streams thumbnails over its own HTTP/2 link |
| the catalog thread   | threads of either library worker                     | runs `@prism/catalog`'s writer, reader and views threads                            |
| the hand-over thread | a thread of the main process, while a hand-over runs | reads a hand-over's pages, to send a host or keep in this Mac's catalog of a share  |

They share no memory, so they talk through messages, whose types live in `@prism/shared` or
beside the photo code in `photos/`. Both `photos-worker` and `host-worker` speak the exact same
`PhotoBackend` protocol over a direct `MessagePort` to the renderer window, so direct local/SMB
folders and Prism Host libraries share one UI without interfering with each other.

## Layout

| Where                     | What it holds                                                                                                                                                                                                                                                                                                        |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/window/`             | The application window and what it asks of the system, such as its size and place, full screen and the accent colour.                                                                                                                                                                                                |
| `src/keybindings/`        | The user's `keybindings.json`: reading it, following edits, and opening it. The rules for keys are in `@prism/keybindings`.                                                                                                                                                                                          |
| `src/hosts/`              | Discovering, pairing with, and managing Prism Hosts: device identity, saved hosts, mDNS browsing, PAKE pairing, and main's HTTP/2 connection pool. `discovery/` saves where nearby hosts are now, `connection/` reaches them, `roles/` makes and moves primaries and mirrors, and `hand-over/` hands a catalog over. |
| `src/frame-tv/`           | Showing a view's photos on a Samsung Frame TV: picking the next photo, when it changes, and what is saved about the TV. Talking to the TV is in `@prism/frame-tv`.                                                                                                                                                   |
| `src/photos/main/`        | The main process's side of a library: the calls the window makes about it, folder and host sessions, and starting each worker. Grouped by feature.                                                                                                                                                                   |
| `src/photos/worker/`      | The desktop glue of the local/SMB photo worker: messages, open views and what is on screen. Its [README](src/photos/worker/README.md) says what each folder is for; the library engine itself lives in `@prism/library`.                                                                                             |
| `src/photos/host-worker/` | The Prism Host library worker: standalone per-host catalog lifecycle, resumable snapshot download, incremental catch-up, screen-order thumbnail streaming, and read-only `PhotoBackend` serving. See its [README](src/photos/host-worker/README.md).                                                                 |
| `src/photos/`             | Loose files here are what main and both library workers share: messages, host worker launch config, and argument checks.                                                                                                                                                                                             |
| `src/`                    | Loose files here are the entry files and the app-wide parts with one module each, such as the menu bar, updates and the `app:` protocol.                                                                                                                                                                             |

## Rules

- **Nothing the window asks main for waits for the share,** except an original photo or video it
  asked to see. Main serves a cached thumbnail from the cache by its key, without asking the
  worker, and leaves reading the library's folders to the worker.
- **Main and the workers don't import each other.** Nothing in main imports `photos/worker/` or
  `photos/host-worker/`, and neither worker imports `electron` (beyond `MessagePortMain` in its
  entry file), `hosts/`, nor main's files, because each runs in its own process. Both may import
  what `photos/` shares.
- **Check what a window sends.** Main's handlers check that a call came from the app's own page,
  and both sides check a call's arguments with the shared checks in `photos/` before using them.
- **Channel names and the window's API live in `@prism/shared`**, so main, the preload and the
  window use the same names and types.
- **Group by feature.** Once a folder holds more than about ten files, move them into folders
  named for what they do. The folder names the feature, so files in it don't repeat it:
  `window/background.ts`, not `window/window-background.ts`.

## Host connections and remote media

- **mDNS / DNS-SD browsing:** Hosts on the home network announce themselves using multicast DNS
  (the same local discovery protocol Bonjour uses) over UDP packets to `224.0.0.251:5353`. Main
  listens for `_prism._tcp.local` announcements while a discovery screen is open, while an open
  host library is offline, or briefly when a main-process connection to a paired host fails. Any
  updated LAN address is saved to `saved-hosts.json` and pushed to open host workers so they
  reconnect automatically after a DHCP address change. The listener is in `@prism/sync`, as hosts
  use it too.
- **Pinned-key mTLS over two separate HTTP/2 connections:** After one-time PAKE pairing, each
  active host uses two independent encrypted HTTP/2 connections from this Mac—one in `main` (for
  admin calls and `media://original/` / `media://preview/` streaming) and one inside `host-worker`
  (for 170 MB catalog snapshots, incremental change pages, live push events, and screen-order
  thumbnail streams). Keeping them separate avoids proxying bulk sync traffic through Electron IPC
  and prevents live viewer originals from queuing behind bulk catalog transfers. Every handshake
  checks the host's saved public-key fingerprint and ignores certificate expiry dates.
- **Range-request streaming:** For a host session, `media://thumbnail/` still reads straight from
  the local 5 GB thumbnail cache with no network call. `media://original/` and `media://preview/`
  stream bytes directly from the host over main's HTTP/2 connection, forwarding HTTP byte-range
  headers (`Range` / `Content-Range`) for instant video scrubbing and cancelling the upstream
  stream when the window aborts or closes a request.

## Where new code goes

| You're adding                                      | Put it in                                                                                   |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| A call from the window about a library             | `photos/main/`, or the worker if it reads the library or its catalog                        |
| Discovering, pairing with, or managing Prism Hosts | `hosts/`, with its types and channels in `@prism/shared` and its calls in the preload       |
| A call from the window about the window itself     | `window/`, with its channel in `@prism/shared` and its method in the preload's API          |
| A menu item                                        | the menu bar's module, with its command and key in `@prism/keybindings`                     |
| Work on the library's files or its catalog         | `@prism/library`; see [its README](../../../packages/library/README.md#where-new-code-goes) |
| Desktop worker glue for local/SMB libraries        | `photos/worker/`; see [its README](src/photos/worker/README.md#where-new-code-goes)         |
| Syncing or serving a Prism Host library            | `photos/host-worker/`; see [its README](src/photos/host-worker/README.md)                   |
| A general mechanism, such as a queue               | `@prism/shared`; see [its README](../../../packages/shared/README.md#general-mechanisms)    |
