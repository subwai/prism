# Development

[← Back to the README](../README.md) · [Architecture](architecture.md) · [Concepts](concepts.md) · [Releasing](releasing.md)

- [Getting started](#getting-started)
- [Commands](#commands)
- [Project layout](#project-layout)
- [TypeScript, ESM and imports](#typescript-esm-and-imports)
- [Classes and functions](#classes-and-functions)
- [Testing](#testing)
- [Debug logs](#debug-logs)

## Getting started

The root `package.json`'s `devEngines` pins the pnpm and Node.js versions. pnpm downloads them
when needed, and CI reads the same configuration through `pnpm/setup`.

The native addons are written in Rust, so install it with [rustup](https://rustup.rs) first
(with Homebrew's `rustup`, put `$(brew --prefix rustup)/bin` on your `PATH`, which brew leaves
off). On macOS, add the target for Intel Macs too, as the macOS addons are built for both; on
Windows, install the MSVC build tools as well:

```sh
rustup default stable
rustup target add x86_64-apple-darwin  # macOS only
```

Nothing else needs installing. The tests and `pnpm dev:host` use ffmpeg from the `ffmpeg-static`
package, which `pnpm install` downloads. It is the same build Prism Host's installers bundle.

```sh
pnpm install
pnpm turbo dev
```

In [T3 Code](https://t3.codes), `t3.json` does both: a new worktree runs `pnpm install` before
its agent starts, and the Dev script runs `pnpm turbo dev`.

The shared dev runner in `scripts/` uses electron-vite's main and preload build presets and
connects their watchers to the renderer's Vite dev server. `pnpm turbo dev` runs Prism this way,
and `pnpm turbo dev:host` runs the Prism Host desktop app and watches `@prism/host-service` alongside it
so server edits rebuild and restart the managed host too:

| What changed             | What happens                                                   |
| ------------------------ | -------------------------------------------------------------- |
| Renderer components      | React Fast Refresh keeps component state; CSS updates in place |
| Main process or host     | Rebuilds, stops the old Electron process, starts the new one   |
| Preload                  | Rebuilds and reloads the renderer                              |
| Imported shared packages | Watched by their consumers                                     |

Vite pre-bundles the renderer's dependencies into `apps/prism/renderer/node_modules/.vite`. React
Router's `future.unstable_optimizeDeps` points Vite's scan at the client entry and every route
module, so it finds them before the first load. A dependency it misses is found mid-load instead,
and on a cold cache that fails with `504 (Outdated Optimize Dep)` and leaves the window on its
loading screen: add it to `optimizeDeps.include` in the renderer's `vite.config.ts`.

`vite-plugin-devtools-json` answers the request DevTools makes for
`/.well-known/appspecific/com.chrome.devtools.json` with the repo root, so DevTools can connect
the repo as a workspace folder and save edits to its sources.

A development build keeps its data, such as thumbnails, the photo index, keybindings and the last
folder opened, in `Prism Development` in the system's app data folder
(`~/Library/Application Support` on macOS), which every checkout shares. The installed app keeps
its own in `Prism`. The end-to-end tests give each launch a temporary profile, and fail if the
app uses any other. Each of the two has a key of its own for pairing with a Prism Host, so a host
lists them as two devices; the development build's name ends in "(dev)" to tell them apart.

Prism Host keeps everything, its `host.db` and the desktop app's own files alike, in a folder
named `Prism Host` (`%LOCALAPPDATA%` and `%APPDATA%` on Windows). `start:host` uses that
folder, as the installed app does. `dev:host` uses `Prism Host (dev)` and ignores an
installed Windows service, so a change you try out never touches the host you really use.

On macOS, `dev` and `start` run the app from `out/development/Prism.app`, a copy of Electron.app
that a script in `scripts/` renames, gives Prism's icon and the bundle ID
`com.subwai.prism.development`, so the Dock, the menu bar and Activity Monitor show Prism rather
than Electron. `dev:host` and `start:host` do the same with `out/development/Prism Host.app`, which
has Prism Host's icon and the bundle ID `com.subwai.prism.host.development`. Each copy is rebuilt
when Electron or its icon changes. The main executable inside keeps
the name `Electron`, because Electron treats any other name as a packaged build. Other platforms,
and the end-to-end tests, run the stock Electron.

## Commands

Every task runs through Turbo, which orders it after the tasks it depends on. Use
`pnpm turbo <task>`, or `turbo <task>` with Turbo installed globally:

```sh
pnpm turbo dev           # Run the app with HMR
pnpm turbo check         # TypeScript checks, including generated route types
pnpm turbo lint          # Oxlint
pnpm turbo test          # Each package's tests, cached per package (e2e builds the app first)
pnpm turbo test:all      # Every test as Vitest projects, in one run
pnpm turbo format        # Oxfmt: write formatting
pnpm turbo format:check  # Oxfmt: check formatting
pnpm turbo knip          # Knip: unused files, exports and dependencies, set in knip.jsonc
pnpm turbo boundaries    # Imports that leave their package or skip its dependencies
pnpm turbo build         # Compile all processes and generate the renderer SPA
pnpm turbo start         # Build, then open the production build
pnpm turbo dist          # Build installers and update metadata under out/release/
pnpm turbo dist:mac -F @prism/host-packaging      # Build Prism Host's Mac installer, on a Mac
pnpm turbo dist:windows -F @prism/host-packaging  # Build its Windows installer, on Windows with NSIS
pnpm turbo docker:build -F @prism/host-packaging  # Build its Docker image
pnpm turbo dev:host                               # Run Prism Host's desktop app with HMR
pnpm turbo start:host                             # Build and open Prism Host's desktop app
pnpm changeset           # Record a patch, minor, or major app change
pnpm turbo db:generate   # Write the photo and thumbnail indexes' next migrations from their schemas
pnpm turbo icons         # Render the app icons from @prism/brand's vector layers
```

Installing also sets up a pre-commit hook with [Lefthook](https://lefthook.dev), configured in
`lefthook.yml`. It applies Oxlint's safe fixes and then Oxfmt to the staged files, and stops the
commit if Oxlint still finds an error. Changes you have not staged stay out of the commit.

In VS Code, the recommended Oxc extension (`oxc.oxc-vscode`) does the same on save: it formats
with Oxfmt and applies Oxlint's fixes, as set in `.vscode/settings.json`. The settings point it at
the repo's own Oxfmt and Oxlint, so it runs the pinned versions even when user settings name
others.

`turbo.jsonc` lists every task. Each package's `package.json` scripts are plain commands for that
package, and its own `turbo.jsonc` declares its outputs. Shared packages export source, so they
have no build of their own and are checked by `turbo check`. Builds follow package build
dependencies without running type checks.

The root manifest is explicitly included in `pnpm-workspace.yaml` so Changesets can version the
app, which also makes it a package to Turbo. Its scripts therefore never call Turbo themselves;
`turbo.jsonc` addresses them as root tasks, `//#<task>`.

All generated output lives in `out/`: each process's build, the development app in
`out/development`, and electron-builder's packages in `out/release`. Main and preload dependencies are bundled, with Electron and Node built-ins
external. Native addons need explicit externalization and packaging support.

### Calling the file system from the library engine

Every file-system call in `@prism/library` lives in `packages/library/src/disk/`, as plain
functions named for what they do on disk, such as reading a folder or looking at one entry. The
feature folders, such as `indexer/` and `trash/`, call those functions and never import `node:fs`
themselves. The package's [README](../packages/library/README.md) has the rest of its rules, and
where new code goes.

### Querying the photo index

Queries go in `packages/catalog/src/repositories/`, in the file named for the table they read,
a function each, which run one query and return plain values. SQL pieces that belong to no one
table, such as a view's scope or how an entry is found by its ID, go in `repositories/queries/`.
The services in `services/`, a folder per feature such as `views/` and `writes/`, combine them (see
[Catalog](architecture.md#catalog)). Write a query with Drizzle's query builder where it can say
it, and with its `sql` template where it cannot, such as for `INDEXED BY` or
`json_group_array`, naming columns through the schema (`${entries.id}`) so they stay checked.
Four things to know:

- A query of `entries` that has `library = ?` among its conditions names the index it reads through:
  `readFrom(scope)`, which reads a folder's entries through `entries_parent`, or `entries_name` for
  entries by ID. The app never runs `ANALYZE`, so SQLite has no counts to plan with, and it takes
  `entries_kind (library=?)` and reads every entry of the library to find a few: a fifth of a second
  per folder on a library of two million, on the writer's thread, which made a first read of the
  library take over an hour. A test of the query's plan, beside the repository's other tests, keeps
  it that way.
- Drizzle prepares a statement every time a query runs. A query run once for each entry, as
  the writes of a library being read are, is built with `preparedOnce` and `sql.placeholder`
  instead. `preparedOnce` keeps one prepared statement for each connection, so the query is
  prepared once per connection rather than once per entry.
- SQLite uses a partial index, such as `entries_unread`, only for a condition it can tell
  matches the index's own, and a bound parameter hides that. Write those values as literals
  (`sql.raw`), as the condition for unread photos does.
- The query builder's `from` takes a table, not `sql`, while the columns it selects come from
  that table. A query that names its index is written whole with `sql`.

### Changing the photo index

The photo index's tables are declared with [Drizzle](https://orm.drizzle.team) in
`packages/catalog/src/database/photo-index/schema.ts`, and change through migrations in
`packages/catalog/src/database/photo-index/migrations/`, one folder each, named by when it was made. To
change a table, edit the schema and run `pnpm turbo db:generate`, which compares it with the last
migration's snapshot and writes the next migration as plain SQL. Read it before committing it:

- Data worth keeping, such as photos' EXIF details, which can take hours to read again on a
  network share, should survive the migration. Adding a column or an index keeps it. Photos'
  details are kept only on their rows in `entries`, with nowhere else to come back from, so a
  migration that makes `entries` afresh must carry them over, as the folders' migration does, and
  never empty it.
- What is cheap to read again can simply go, such as `tree_listings`, which the writer makes
  again.
- A migration that changes what the tree listing shows, such as folders' rows or tiles,
  empties `tree_listings` too: only writes delete a stored tree listing, and a migration is not
  one. Changing the tree listing's JSON is a new `TREE_LISTING_FORMAT` instead.
- What Drizzle cannot declare goes in a migration of your own, written by hand:
  `pnpm turbo db:generate -- --custom --name <what-it-does>` makes an empty one. Triggers
  are written this way, and so is `WITHOUT ROWID`, added by hand to the tables of the first
  migration.
- A migration runs on every row of the catalog, which can hold millions from a network share. Time
  it on a large copy, and check its query plans with `EXPLAIN QUERY PLAN`: SQLite has no statistics
  on the index, so it can pick an index that makes a join quadratic. The parent-keys migration's
  recursive step went through `entries_kind`, every folder of the library, for each folder, and took
  17 minutes on 40,000 folders until a `+` on `kind` kept it to `entries_parent`. The folders'
  migration finds each entry's folder by its path in `folders_path` and copies the entries in order
  of number, which a test of that migration checks, and takes 17 seconds on 1.8 million entries, its
  vacuum included. The removed-details migration, which drops the `exif` cache, takes 8 seconds
  there, vacuum included, and leaves the file 44% smaller.
- A migration that leaves much of the file free, as one that makes `entries` afresh, goes in
  `VACUUMING` in `database/migrate.ts`, and the file is vacuumed once it is applied: SQLite only
  reuses free pages as rows come, so the file would stay as large as before. `VACUUM` cannot run
  in a transaction, so it follows the migrations' once they are committed, before the worker
  starts, under the same upgrading notice. It holds the write lock throughout, so other workers
  opening the index wait for it as they do for the migrations, and it needs room on the disk for
  a copy of the database, which it writes through the WAL before shrinking the file. A new index,
  or one up to date, is never vacuumed, and one that cannot be is left as it is, with its
  migrations in.
- Tests see a new migration at once. Vitest keeps each transformed module in
  `node_modules/.vitest-cache` by its source, so `database/migrate.ts`, which lists the folders
  with `import.meta.glob<string>`, would keep the old list. `@prism/vitest-config` leaves modules
  that use the typed glob out of that cache, as Vitest already does for the
  untyped one.

The ratings file, `ratings.db`, has migrations of its own, declared in
`packages/catalog/src/database/ratings/schema.ts` and written into `packages/catalog/src/database/ratings/migrations/`
by `pnpm turbo db:generate-ratings`. What it holds exists nowhere else, so its migrations must
keep every rating.

A host connection's outbox, the file of edits beside a per-host catalog, has its own migrations
too, declared in `packages/catalog/src/database/outbox/schema.ts` and written into
`packages/catalog/src/database/outbox/migrations/` by `pnpm turbo db:generate-outbox`. Like the
ratings file, it is the only copy of what it holds, so its migrations must keep every note.

The thumbnail index, `photo-thumbnails-v4.db`, is declared in
`packages/media/src/thumbnails/thumbnail-index/schema.ts`, and `pnpm turbo db:generate` writes its
migrations into `packages/media/src/thumbnails/thumbnail-index/migrations/` too. The cache folder
can fill it again, so a migration may empty it and delete its row in `rebuilds`, and the main
process makes it again in the background. Triggers keep the bytes of every thumbnail in
`thumbnail_totals`, so pruning never sums the table: a migration that empties `thumbnails` with
`DELETE` keeps the total right, but one that makes the table afresh must set the total again.

Never change a migration that has shipped: the app applies each one once, by name, and every
copy of the index already has it. The migrations are bundled into the build
(`database/migrate.ts`) and applied together when the index opens, in the library worker before
it says it is ready. A large catalog takes a minute or so, so the worker first tells the main
process it is upgrading: the main process then stops waiting at most 15 seconds for it to start,
and the window shows "Updating the catalog…" until the folder opens. The migrations are applied
under the write lock, read again once it is held, so a second window's worker waits up to 10
minutes for the first's upgrade rather than applying it twice. Only a damaged index
(`SQLITE_CORRUPT` or `SQLITE_NOTADB`) is removed and started afresh; one that is still busy after
that wait, or cannot be opened for any other reason, is kept and the session uses an index in
memory, because a network share's catalog takes hours to make again. An index that a newer build
has migrated further is left alone, and that session keeps its index in memory, so going back to
an older build never undoes a newer one's work.

## Project layout

```text
apps/
  prism/             # Prism desktop app, one workspace per Electron process: main, preload, renderer
  prism-host/        # Prism Host: the background service and the desktop app that manages it
    service/         # Plain-Node host service that runs as an OS service or in Docker (@prism/host-service)
    main/            # The desktop app's Electron processes: main, preload, renderer,
    preload/         #   and ipc, the types and channel names they share
    renderer/
    ipc/
    packaging/       # macOS .dmg, Windows NSIS, and Docker packaging (@prism/host-packaging)
packages/            # Shared workspaces, such as the design system, the IPC types and the app icons
e2e/                 # End-to-end tests against the built app
scripts/             # Build tooling, such as the dev runners
out/                 # Generated and ignored
```

Every process has its own `package.json`, dependencies, and `tsconfig.json`. Add reusable
packages under `packages/`, declare them with `workspace:*` in the consuming process, and import
by package name. Keep shared browser code free of Node and Electron imports.

Each process and package has a `README.md` that says what it is for, how its folders are laid
out, and the rules for adding code there. Read it before working in that package, and update it
when you move things.

### Native addons

Four packages are Node addons written in Rust with [napi-rs](https://napi.rs). Their `build`
tasks run Cargo, and the app ships what they build, so people using Prism need no Rust. The
Checks workflow builds and tests all four on a Windows runner, and the cross-platform addons on
Linux too.

The root `Cargo.toml` makes them one Cargo workspace, so they share a `Cargo.lock`, a `target/`
folder and the release settings. A crate that more than one of them uses is pinned there, and each
addon takes it with `workspace = true`, adding the features it needs. A change to the root
`Cargo.toml` or `Cargo.lock` rebuilds them all.

- `packages/fs-native` provides file-system calls Node's `node:fs` cannot do safely or quickly:
  non-replacing moves on macOS (`renamex_np` with `RENAME_EXCL` and a safe fallback for SMB),
  Windows (`MoveFileExW` without replace), and Linux (`renameat2` with `RENAME_NOREPLACE` and a
  safe fallback) while keeping case-only renames allowed; batched directory listings with exact
  file IDs (avoiding per-file opens on Windows); and volume-plus-root identity lookups for
  read-only hosts. On macOS, `build` makes one universal addon with `lipo`.
- `packages/photo-engine` reads camera RAW files with LibRaw, develops most of them itself, on several
  cores or the graphics card, and renders photos with Lightroom's tone, color, mask, crop, straighten and
  vignette settings, in Display P3. Its `build` downloads LibRaw's source, the first time in a checkout,
  and compiles it in. That is C++, so Linux needs a C++
  compiler such as `g++`; macOS and Windows have one with the tools above. Its support for graphics
  cards, through [wgpu](https://wgpu.rs), needs nothing installed on any system.
- `packages/trash` moves files to the system's Trash and back: the Trash of the file's volume on
  macOS, through `NSFileManager`; the Recycle Bin on Windows, through the shell's
  `IFileOperation`; and the [freedesktop.org Trash](https://specifications.freedesktop.org/trash-spec/latest/)
  on Linux, which it writes itself. Each says where the item landed, which Electron's
  `shell.trashItem` does not, so Undo can move it back. On macOS, `build` makes one addon for
  Apple silicon and Intel with `lipo`.
- `packages/windows-imaging` calls Windows' imaging component to convert HEIF photos. Its
  `build` task runs Cargo on Windows only and does nothing elsewhere.

`cargo check` at the root type-checks the cross-platform addons. It needs LibRaw's source, which
`pnpm -F @prism/photo-engine build` fetches. To type-check the Rust for another platform, add its
target with rustup and check against it. `photo-engine` is left out, as its C and C++ need a
compiler for that platform:

```sh
rustup target add x86_64-pc-windows-msvc x86_64-unknown-linux-gnu
cargo check -p prism-windows-imaging -p prism-fs-native -p prism-trash --target x86_64-pc-windows-msvc
cargo check -p prism-fs-native -p prism-trash --target x86_64-unknown-linux-gnu
```

## TypeScript, ESM and imports

Adapted from
[example-monorepo](https://github.com/subwai/example-monorepo#how-packages-resolve):

- Every workspace declares `"type": "module"` and uses ESM source. Main builds to ESM; the
  sandboxed preload builds to a single CommonJS file.
- `typescript` is [tsrs](https://github.com/pingdotgg/ts-rust) (`@tsc-rs/typescript`), the
  Rust port of TypeScript 7, so `tsc` runs it. In VS Code, the TypeScript 7 extension
  (`TypeScriptTeam.native-preview`, recommended in `.vscode/extensions.json`) runs the same
  binary as its language server: `.vscode/settings.json` turns it on and points
  `js/ts.tsdk.path` at `node_modules/typescript`. If it can't find the binary there, it falls
  back to the TypeScript 7 it bundles.
- Shared configs live in `@prism/typescript-configs`. Main and preload use `NodeNext`; the
  renderer uses `Preserve`/`Bundler`. Each workspace checks independently; the root config
  checks build tooling.
- `@prism/file-tags` is the exception: programs outside this repository install it too, so it has
  its own `tsconfig.json` and `vitest.config.ts`, depends on no other workspace, and uses
  only TypeScript that Node runs by stripping the types (`erasableSyntaxOnly`), with `#*`
  pointing straight at `./src/*.ts`. Its test task's settings sit in the root `turbo.jsonc`,
  for the same reason. The File Tags Package workflow compiles it to JavaScript on the
  `file-tags-package` branch, which those programs install from. Its playback tests check videos
  with ffmpeg from the `ffmpeg-static` dev dependency. See its README.
- Package-local aliases use native `package.json` `imports`, with `#*` pointing to source. No
  TypeScript `paths` or Vite alias table is needed.
- Shared packages export source through `exports` and are bundled into consumers, so there is
  no `dist` prerequisite for development or checking.
- Third-party versions live in the pnpm workspace `catalog`, with dependencies declared by each
  consuming workspace.
- pnpm's global virtual store is on, locally and in CI, so `node_modules` links into the store
  shared by every checkout. A package there sees only the dependencies it declares, with
  nothing hoisted, so one that imports a package it doesn't declare, such as types it leaves
  out, gets it added in `packageExtensions`. On Windows, CI caches only the store's content,
  since pnpm is denied the links a cache restores there.

The renderer's generated route types use a package import too, mirroring the route's path:

```ts
// src/routes/_browser+/library+/grid.tsx
import type { Route } from '#types/routes/_browser+/library+/+types/grid';
```

`pnpm turbo check` generates them before checking the renderer. They live under `.react-router/`,
which Git ignores.

## Classes and functions

Prefer functions. Keep state as plain data that its owner passes to the functions that read it
and return or update it, or at module level when a process has exactly one. Make something a
class only when most of these hold:

- Several instances are alive at once.
- Its state has invariants callers must not be able to break, such as sets that change
  together.
- It owns a lifecycle: listeners, timers, a worker or handles it must close.

A worker's client, the catalog's client, a request queue, a view a window holds open and the
library a worker serves meet that; a lookup table, a counter or a single map of sessions do not.

Don't write a factory that closes over mutable state and returns an object of methods: that is
a class without the name. Either take the state out as data, or make it a class. "The state has
to stay in memory" is not a reason for a class on its own; module state and plain records are
in memory too.

## General mechanisms

A mechanism, such as a queue or a cache with a limit, is written once and used by name, so the
code that uses it reads as the app's steps. The ones every process can use, and the libraries
that already do such jobs, are listed in
[`packages/shared/README.md`](../packages/shared/README.md#general-mechanisms). Look there
before writing one.

## Testing

Run `pnpm turbo test` for every package's tests, or filter to one package:

```sh
pnpm turbo test -F @prism/main   # Main-process tests
pnpm turbo test -F @prism/e2e    # End-to-end tests
```

Each package's `test` script also runs on its own, but only Turbo builds the app before the
end-to-end tests, and installs the browser the component tests need.

Tests live in `__tests__` directories, in suites that each package's `vitest.config.ts` sets
up with `defineTestConfig` from `@prism/vitest-config`:

- **Unit tests**, `*.test.ts`, run in Node with module isolation off (`isolate: false`), so each
  worker evaluates shared workspace packages once rather than once per file. List any file that
  mocks modules with `vi.mock` in `isolated` in the package's `vitest.config.ts` so it keeps a
  fresh module graph of its own. Each runs in under 100 ms, and Vitest prints the time of any
  that takes longer: such a test waits on a real delay, the system or another program, which a
  fake timer or a fake of what it calls takes the place of.
- **Integration tests**, `*.integration.test.ts`, run in Node as a project of their own, for the
  few checks that need the real thing, such as the system's file watching or ffmpeg playing a
  clip. They have no time limit, so keep them to one or two per program.
- **Component tests**, `*.test.tsx`, render components in headless Chromium with
  [Vitest Browser Mode](https://vitest.dev/guide/browser/) and `vitest-browser-react`, for the
  layout, observers and scrolling a simulated DOM lacks. A package opts in with
  `defineTestConfig({ component: { plugins } })`, and its `test` task depends on
  `@prism/vitest-config#browsers`, which installs Playwright's Chromium once per machine.
  `commands.mouse` drives the real mouse a step at a time, for drags, and
  `commands.emulateMedia` sets media features such as `prefers-contrast`; import their types
  from `@prism/vitest-config/browser`.

In the renderer, `src/components/__tests__/render.tsx` has two ways to render:

- `renderApp` renders the app's own routes, at the window's size, over `fakeFolder`, a fake photos API that lists a folder of generated photos and two videos,
  as the worker would. The videos play the end-to-end tests' VP9 clip, as Playwright's Chromium
  cannot play H.264. Use it to test anything the app does once a folder is open, from the
  grid to the viewer, the sidebar and the keys. `saveKeybindings` changes the rules as saving
  `keybindings.json` does. Each test file shares one page, so `renderApp` resets what the window
  keeps between tests, and the folder stays open after the first test opens it. The window's
  preferences live in local storage, which every file's page shares, so a file's first
  `renderApp` clears it and starts from its `saved` option, as a launch with those saved does.
  The fake folder's thumbnails are cached from the start, but the tests serve no `media:` URLs,
  so the window first fails to load each one, and the fake worker reports it once it is on
  screen. A file that needs them on a view's first frame mocks the cached thumbnail's URL with
  `servedThumbnailURL`, which gives a URL the tests do serve.
- `renderInLibrary` renders a single component as the library route does, with a fake photo API
  and the keys working.

A test that waits on one of the app's own delays, such as the slideshow's or the idle pointer's,
calls `skippableTimers` and then moves on by that delay with `vi.advanceTimersByTimeAsync`, rather
than waiting it out. Everything else keeps real time.

Vitest runs a package's component test files side by side, a page each, but a file's tests one after
another, so a run lasts at least as long as its slowest file. Split a file that grows past a few
seconds by topic, as the viewer's are, with shared helpers in a module beside them. A file's first
test pays for its page starting up, which on CI can be seconds more than locally; a test that comes
to go first in a split can need more time there than it ever did.

The fake folder's photos are files in `@prism/test-media`, shared with the end-to-end tests.
`fakeFolder` can paint a photo of one colour instead, which is quick for a small one, but
encoding a large one in the page took seven seconds on CI, past the checks' deadline, so give
a large photo a file.

Prefer these to an end-to-end test: they run in a fraction of the time. Keep end-to-end tests
for what needs the app itself: the main process, its menus and native menus, the disk and the
folder watcher, the thumbnail cache, `keybindings.json`, and full screen.

Run one suite across packages with Vitest's project filter, such as
`pnpm turbo test:all -- --project '*(component)*'`.

Benchmarks, `*.bench.ts` beside the tests, time work that must fit in a frame, such as applying
a large library's folder tree, with Vitest's `bench` test context.
`pnpm turbo bench -F @prism/renderer` runs them in Node and in headless Chromium, the renderer's
own engine. They assert nothing, so they are not part of the checks; run them before and after a
change and compare.

`pnpm turbo test:ui -F @prism/renderer` and `pnpm turbo test:all:ui` open the Vitest UI with its
trace view on, where each component test step shows a snapshot of the page, photos included, to
step through. Vitest only keeps those snapshots for the UI, so plain runs leave tracing off.

End-to-end tests live in the `e2e` package and launch the built app with Playwright's Electron
driver, using the fixtures and helpers in `e2e/support`. They run headless: the app keeps its
window hidden, so a run never takes over the screen. Only CI passes `--mode headed`, under Xvfb,
because going full screen shows even a hidden window, so the full-screen tests run there alone
and are skipped locally. When other work shares the machine, run the tests gently from `e2e/`:

```sh
caffeinate -i nice -n 10 pnpm exec vitest run --no-file-parallelism
```

A window opening or going full screen over another app's on the display takes its
hover and drags, so files that go full screen form their own Vitest project, which runs one
file at a time after the rest. List a new one in `ALONE` in `e2e/vitest.config.ts`.

The host sync test runs the built Prism Host as plain Node beside the app. The host finds ffmpeg
for video thumbnails on its `PATH`, so the test puts `ffmpeg-static`'s folder first, as
`pnpm dev:host` does. When it fails, the host's own log is kept as `host.log` beside the app's.

## Debug logs

Every process logs what it does through `debug(namespace)` from `@prism/shared`, built on
[obug](https://github.com/sxzz/obug), the fork of `debug` that Vite uses. The logs are silent,
and cost nothing, until `DEBUG` names them:

```sh
DEBUG='prism:*' pnpm turbo dev                       # everything
DEBUG='prism:worker:*,prism:renderer:views' pnpm turbo dev
DEBUG='prism:*,-prism:*:calls' pnpm turbo test -F e2e  # all but the calls
```

Each line names its process and part, and the main process forwards the window's lines to the
terminal with a `[window]` prefix, so one terminal shows a change as it passes through each
process. The window's lines also show in its DevTools console, at the Verbose level. The
end-to-end tests turn every log on in the apps they launch, and print them with the test's
output when the run's own `DEBUG` names them.

The end-to-end tests also keep every app's logs, and a Playwright trace with a screenshot and
the window's DOM after every action, and keep what a test saw only if it fails: in `e2e/test-results/`, a folder for each failed test holds each
of its apps' trace, `app-1-trace.zip` and so on, the window as the test ended, and the logs from
when the test began. CI uploads the folder as the `e2e-failures` artifact. Open a trace with
`pnpm exec playwright-core show-trace <file>` in `e2e`. An app a test closed itself, as
`relaunch` does, keeps its logs but not its trace.

| Namespace                 | What it logs                                                                           |
| ------------------------- | -------------------------------------------------------------------------------------- |
| `prism:main:calls`        | The main process's calls to the library worker, and their time                         |
| `prism:worker:watcher`    | What the system reported about files, and each time watching starts                    |
| `prism:worker:changes`    | What the watcher saw, the changes sent to the windows, and batches that failed         |
| `prism:worker:views`      | Each view version the worker tells windows of                                          |
| `prism:worker:thumbnails` | Thumbnails queued for what the window has on screen, as they start, and how each ended |
| `prism:catalog:calls`     | The worker's calls to the catalog's reader and writer, and their time                  |
| `prism:catalog:events`    | Views the catalog made again as it changed                                             |
| `prism:renderer:calls`    | The window's calls to the worker, and their time                                       |
| `prism:renderer:changes`  | Changes the window applied                                                             |
| `prism:renderer:views`    | View versions the window took, and the pages and places it read                        |
| `prism:renderer:queries`  | Each query's fetches, results, invalidations and removals                              |

To log something new, add a `debug('<process>:<part>')` at module level and call it with
printf-style arguments, `%o` for objects. Keep calls cheap to skip: arguments are built even
when the log is off, so guard costly ones with `log.enabled`.
