# @prism/shared

What every process of Prism shares: the main process, the photo workers and the window. How it
fits into the app is in [docs/architecture.md](../../docs/architecture.md).

## What it holds

| Where             | What it is for                                                                     |
| ----------------- | ---------------------------------------------------------------------------------- |
| `src/*.ts`        | The types, constants and small helpers of one topic each, such as photos or views. |
| `src/mechanisms/` | General mechanisms, such as running tasks one after another; see below.            |
| `src/index.ts`    | The package's main entry, `@prism/shared`.                                         |

## Entry points

- **`@prism/shared`**, the main entry, uses nothing only Node or only a browser has, so the
  window may import it as freely as the main process and the workers do.
- **Node-only entry points** hold what needs Node. The window never imports them, so its bundle
  never pulls in Node's modules. Add one to `exports` in `package.json` for anything that does.
  - **`@prism/shared/atomic-json`** writes a JSON file whole through a temporary file beside it
    and renames it into place, so a crash or concurrent reader never sees half-written JSON.
  - **`@prism/shared/sqlite`** opens SQLite files and applies their migrations the way every
    database in the app needs, so the catalog, the thumbnail indexes and the host's database use
    it rather than doing so on their own.
  - **`@prism/shared/fs-errors`** says what a failed file-system call means, such as that a file
    is missing, so no code compares error codes itself.
  - **`@prism/shared/entry-files`** turns an entry ID into the path of its file on this system,
    and a path from the disk into an ID. It is the one place an ID meets the system's separator:
    IDs join names with `/` everywhere, and the main entry's ID steps take them apart.
  - **`@prism/shared/worker-thread`** wraps a Node worker thread in a channel that tracks its
    lifetime, sends calls and shutdown messages, and fails pending calls if the thread crashes or
    exits early.

## General mechanisms

A mechanism, such as a queue or a cache with a limit, is written once and used by name, so the
code that uses it reads as the app's steps. Look here, and at the libraries below, before writing
one. Each one in `src/mechanisms/` has its tests in `src/mechanisms/__tests__/`.

Each file there is one mechanism, named for what it does, and opens with a comment that says
what it is for and what else people call it, such as a "throttle" or "single flight". Read
through the folder before writing a new one.

Libraries and built-ins already do some of these jobs:

| Job                                                           | Use                                    |
| ------------------------------------------------------------- | -------------------------------------- |
| A map that keeps at most so many entries, dropping the oldest | `LRUCache` from `lru-cache`            |
| At most so many calls at once, every call known up front      | `p-limit`                              |
| Items grouped by a key, keeping their order                   | `Map.groupBy`                          |
| Every file and folder inside a local folder                   | `readdir(folder, { recursive: true })` |

Walks through local folders have no helper of their own: Node's recursive `readdir` lists a whole
tree, and the few hand-written ones each do something it can't, such as stopping at the first
file or never crossing onto another disk. The share's walk in the photo worker's `indexer/` is its
own, as it goes through the scheduler and pauses while the share is offline.

`lru-cache` moves an entry to the newest when `get` reads it; `peek` reads it without that.
Choose the one that matches what counts as using the entry.
