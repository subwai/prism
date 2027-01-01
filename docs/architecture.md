# Architecture

[← Back to the README](../README.md) · [Concepts](concepts.md) · [Development](development.md) · [Releasing](releasing.md)

- [Processes and security](#processes-and-security)
- [React Router](#react-router)
- [Renderer](#renderer)
- [Keyboard](#keyboard)
- [Styling](#styling)
- [Photo API](#photo-api)
- [Thumbnails](#thumbnails)
- [Disk work](#disk-work)
- [Photo index](#photo-index)
- [Ratings](#ratings)
- [Hidden folders](#hidden-folders)
- [Moving to the Trash](#moving-to-the-trash)
- [Showing photos on a Frame TV](#showing-photos-on-a-frame-tv)

## Processes and security

The renderer runs sandboxed with context isolation and Node integration disabled. Nothing in
the window renders a file's name or details as HTML: React writes them as text.

**Content Security Policy.** The page sets a Content Security Policy (CSP), the browser's list of
where a page may load things from, as a meta tag in the root route. The policy is built in one
place in the renderer's `data/` folder. In the built app, served from `app://app`:

- **Scripts** come only from the app's own files, plus the few inline scripts React Router writes
  into the page to start the app. Those are allowed by their SHA-256 hashes, not with
  `'unsafe-inline'`, so a script added to the page some other way can't run. React Router writes
  them only as it builds the page, after the root route has rendered the policy, so its
  `buildEnd` hook in `react-router.config.ts` hashes them and writes the hashes into the built
  page's policy. Without that step the page allows no inline scripts and fails to start, so a
  missed step shows at once.
- **Styles** come from the app's own stylesheets and from inline styles (`'unsafe-inline'`).
  Tailwind's output is a file, and React, Base UI and the virtualized lists set inline styles
  through an element's `style` property, which a CSP doesn't restrict. But react-zoom-pan-pinch,
  the viewer's zoom, adds its own stylesheet to the page as a `<style>` element when it loads,
  which a CSP does restrict. Its text is fixed inside the library, so allowing it by hash would
  break silently whenever the library changed. Inline styles can't run code, so allowing them
  costs little.
- **Images** come from the app, `media:` URLs and `blob:`. Thumbnails and originals use
  `media:`. Vite keeps assets as files rather than `data:` URLs, which the policy doesn't allow.
  **Video** comes only from `media:` URLs.
- **Connections** go only to the app itself. The library's worker is reached over a
  `MessagePort`, which a CSP doesn't cover.
- **Everything else** comes from the app itself, and the page allows no plugins (`object-src`),
  no `<base>` tag and no form posts elsewhere.

Under Vite's development server the policy also allows inline scripts, which Vite adds for Fast
Refresh, and WebSockets to `localhost`, which carry its updates.

Every end-to-end test fails if the window logs that the policy blocked something, since only the
built app runs under the built policy.

The page reaches the rest of the app in two ways:

- **The main process,** through the preload bridge, `globalThis.mainProcess`: folder dialogs,
  menus, settings, updates and the other privileged operations. Add one as an explicit method in
  `MainProcessAPI`, with its IPC handler in the main process, which checks what the window sent.
- **The open library's worker,** straight over a `MessagePort`; see [Photo API](#photo-api).

The page puts the two together as `globalThis.app`, typed `AppAPI`, which the rest of the window
uses. Component tests set a fake `globalThis.app` instead, so they fake the worker at that one
place.

**Handing the page the worker's port.** It follows Electron's pattern for a page with context
isolation. Main sends the preload the port with the library session's ID, and the preload posts
both to the page with `window.postMessage`, addressed to the app's own origin, which main passes
it as an argument. The page takes a port only from a message its own window posted from its own
origin, which no frame or other page can send, and only one port per library session. Each
opening of a library, the same one again or another, is a new session with a new port, which
replaces the last; a worker that stops closes its port, which fails the calls still waiting. A
library's opening resolves only once its port has arrived, so no call goes out before.

**The page can send the worker anything,** so the worker checks every message itself. A message
that isn't a call goes unanswered. A call may name only the window's methods, and each method
checks its arguments before it does anything, so a wrong type or shape fails that call and the
worker carries on. Every entry or folder ID must name a place inside the library, written as the
worker writes IDs: `.` or a normalized relative path, never `..` or an absolute path. A unit test
sends the worker unknown methods, malformed arguments and paths outside the library.

The production renderer loads from a local `app:` protocol. Its handler serves assets and falls
back to the SPA shell for page URLs, so browser-history routes and refreshes work. No HTTP server
runs in production.

## React Router

The renderer uses [framework mode in SPA mode](https://reactrouter.com/how-to/spa), with
`clientLoader` and `clientAction` and generated route types. `ssr: false` removes the runtime
server. The small server entry renders the root shell at build time, so keep initial renders free
of browser-only APIs and reach `window.app` only in client loaders or event handlers.

The renderer's `src/routes.ts` discovers routes with
[remix-flat-routes](https://github.com/kiliman/remix-flat-routes) through React Router's
adapter. Folders ending in `+` group route files, `_layout.tsx` wraps the routes beside it, and
`_index.tsx` is a folder's index route. A leading `_` makes a route pathless.

React Router owns the renderer's Vite config and production build.

[React Compiler](https://react.dev/learn/react-compiler) memoizes the renderer's components and
hooks, so they need no `useMemo`, `useCallback` or `memo` of their own. It runs as the Rust port
`@vitejs/plugin-react` offers, which leaves Fast Refresh to React Router's plugin. Components that
render from TanStack Virtual's virtualizer opt out with `'use no memo'`: it changes in place, so
compiled, they would keep the rows they first rendered. The component tests compile components
the same way. The compiler takes a function for a hook only if it calls one, and skips a hook
that uses TanStack Virtual, so those two kinds keep their own `useCallback` where what they
return must stay the same, as a ref callback must.

## Renderer

### Routes and state

Route modules stay thin, loading and changing data through `globalThis.app`. The view's state,
such as the folder, search, sort and preview, lives in the URL, so Back closes a preview and
every view can be linked to. Router updates apply at once rather than as transitions (the
renderer's client entry sets this), so the previewed photo follows every key press; views that
should hold what they show until the next is ready defer it with `useDeferredValue`. Folder IDs
stay opaque. A page reload closes the library's session, and the window reopens the last library
before its first frame, so the URL shows the same view of it again.

What the window remembers outside the URL:

- **Sizes and playback.** The sizes set with sliders and panes' edges are not part of a view, so
  they are preferences, saved to local storage. The window reads them at once on a reload or the
  next launch, so a view's first frame has them. Whether videos play muted, and how loud, is kept
  the same way.
- **The last view.** The URL is lost when the app quits, so the gallery's loader also remembers
  the view it opens, in the main process: its mode, depth and sort for whichever folder opens
  next, and its folder by the open folder's path. Opening a folder, or reopening the last one on
  launch, reads both before its first frame and starts from that view. The window sends the mode,
  depth and sort only when they change.

  Decided 2026-11-30: the mode and sort moved out of local storage, which had been chosen so the
  first frame had them at once. Chromium writes local storage to disk a while after a change,
  and about one quit in forty lost a change made just before it, even when Electron quit
  normally. The main process writes them with the per-folder files, which a quit waits for, and
  the first frame still has them, as the loader that picks the opening URL reads them. Versions
  that kept them in local storage have them moved to the main process once, the first time a
  library opens, unless it already has some.

- **The open folder.** The main process finds a folder's canonical path once, as it is picked,
  and goes by it after that, in the remembered last folder too. So a launch reopens the folder,
  and its worker its catalog, without looking at the disk, even if the folder is gone or on a
  share that is offline; reads of it then say so.
- **The open library.** The main process remembers the library opened last, whether a picked folder
  or one a paired Prism Host serves, by the host's and the library's IDs. A reload or a launch
  reopens it from this computer's catalog of it, so it doesn't wait for the host either. If the
  host is no longer paired, the start screen shows.
- **The tree's opened folders.** The folders the tree opened or closed by hand belong to the open
  folder, and their IDs are the main process's to read, so it keeps them per folder, the same way
  as the last view.
- **The window's place.** The main process keeps the window's size and place, maximized or full
  screen, and reads it before the window is made so it opens there. Closing to restart into an
  update also keeps the page it showed, its path and query, which the next launch loads instead
  of the start page.

The tree remembers only what differs from how a folder starts: the folders opened, and those
holding the current folder that were closed, since every other folder starts closed. So what it
keeps grows with what was opened, not with the library: **Collapse All** leaves only the current
folder's ancestors, and a change to an earlier session's file drops the closed folders it
remembered. **Expand All** opens every folder known to hold folders, so the tree remembers each
of them; a toggle then takes 1–2 ms to make them anew in a library of 44,000 folders, and 3 ms
for the rows, every one on show.

The window sends the opened folders a quarter of a second after the last change, so opening
folder after folder sends them once, and never in the click's own task. It sends any still
waiting as it closes (`pagehide`). The main process writes the per-folder files, and the last
view's mode, depth and sort, one at a time, and waits for them as the app quits (`will-quit`), at
most 2 s, so quitting at once loses none.
The library layout's loader reads them before its first frame, with every folder the catalog
knows (see [The sidebar's tree](#the-sidebars-tree)), so the tree shows whole at once.

### The sidebar's tree

The window holds every folder of the library the [catalog](#catalog) knows, its **tree
listing**: each folder's ID and name, under the folder holding it, siblings by name, and its
[tile](#folder-tiles), which says whether the catalog has read it to the end. Folders that borrow
covers share them with the folder they come from, so the listing holds each set of covers once,
each cover as what finds its thumbnail. The window reads it once a session, with the opened
folders, into one store that the tree reads with `useSyncExternalStore`, and computes the rows
from it. The store lives in the renderer's tree data folder; the rows are computed beside the
tree's components.

The catalog keeps the listing ready-made ([Catalog](#catalog)), and the worker sends it as text,
which the window parses: the listing of 43,000 folders is 20 MB, and copying it between threads
and processes as tens of thousands of arrays took longer than reading it. Opening and closing a
folder, and **Expand All**, which opens every folder known to hold folders, ask nothing of
another process, however many folders the library has or however slow its disk.

The window applies the listing in one task, before the tree's first frame, so it does as little
as it can there:

- The folders come grouped as the store keeps them, so it only makes their entries.
- Their covers come apart from them, after a line break, each set as a line of JSON that a tile
  points at. A tile parses its own line the first time something reads its covers, as the few
  dozen tiles on screen do. Parsing all 150,000 covers of a library of 43,000 folders, and making
  entries of them, was most of the 51 ms it took.
- The listing is a compact format of tuples, read by position in one module only, named for the
  listing's entries. There a tile is a class, so its covers getter is one on its prototype; a
  getter of each tile's own took as long again.
- Folders are found by ID among the subfolders of the folder holding them, as IDs are paths, with
  no index of every folder, which took 2 ms to make again each time the tree changed.

Applying the listing now takes 4 ms in Chromium, where it took 51 ms. A benchmark times each step
(see [Development](development.md#testing)).

The catalog keeps the folders of earlier sessions, so the listing shows them while the indexer
reads the disk. Three things tell the window which folders' subfolders changed:

- the indexer, when it finds a folder with other subfolders than the catalog had;
- the catalog, when a write added folders to a folder or removed them, once its rows are
  committed, since the catalog's reader sees nothing before. These come in a batch every quarter
  of a second, in the library update's folders. A folder whose row only changed, such as its
  times during a walk, keeps its place, so its parent's list is not read again: that list took
  17 ms for a folder of 1,441 subfolders and 85 ms for one of 7,390, and a walk changes most
  folders' times;
- changes on disk and renames, once the catalog has them.

The window then reads those folders' subfolders again from the catalog and replaces each list
whole, dropping what it knew inside a folder that went. Separately, the catalog names the folders
whose tiles a write changed, or that it marked read, in the library update's tiles. The window
reads those again by ID and puts them in place of those it knew. So a library's first read, as
covers pass up, reads only the folders that changed, not every subfolder of the folders holding
them. Each folder's row says whether it was read to the end, worked out in the same query as the
rows rather than asked once per folder, which took half of a list's time.

The tree is the window's one source of folders: the library layout's and the gallery's loaders,
and the previews, find the folders from the root down to the open one in it, so a launch shows
the folder it showed last with no folder's contents read.

A folder the catalog has not read yet still opens: its row's tile has the worker read it while on
show ([Folder tiles](#folder-tiles)), and its subfolders appear once read. Until something says
such a folder holds folders, its row shows no arrow: the tile of a folder the catalog has not read
says it holds nothing, which says nothing of its folders. An open one keeps its arrow, so it can
be closed. The row's arrow and the arrow keys both ask the same function whether a row can open,
so they agree.

### Source layout

The renderer's README describes how its `src/` is organized: rendering, data and IPC helpers, UI
hooks, and the keymap the whole window shares, each in its own folder, with a folder per screen
or feature. See [`apps/prism/renderer/README.md`](../apps/prism/renderer/README.md).

### Data

Components never load data in effects. A gallery shows a **view** the worker holds of the
library: a folder's entries, or everything inside it, in order and filtered by
the search and filters. The window never holds a view's entries, only the pages of it on screen,
so a library of a million photos costs it what a screenful does. Route `clientLoader`s open the
view and read its first page, and the folders the tree shows. The window follows the view's
state, its count and whether it is still reading, with `useSyncExternalStore`, fed by the
worker's update events. Its rows are TanStack Query data, a page of 256 per query, which the grid,
filmstrip and reader read for the rows they render; a row not read yet holds its place, empty,
until its card fades in from its foot up, and a thumbnail that arrives after its card has shown fades in.

Each version of a view is a fixed order, so pages read at one fit together. The worker makes a
new version as more of the folder is read, as photos' details come in, and as the disk changes,
and the window then reads again the pages on screen, which keep showing until their new rows
arrive. A read that a new version overtakes reads again rather than being cancelled, as a loader
may be waiting for it.

Selection and previews go by ID, so they survive new versions. Where an entry is comes from the
worker, found under its new name if it was renamed in this window, and moving with the keys or
the viewer reads the entry it lands on. A new version's page can arrive before the selection's
new place is known, when the old place holds another entry. So the hook that reads one entry
gives only the entry asked for, and the one it last found until then: the viewer and the status
bar never show another photo for a frame.

The window keeps the last six views open, so going back to a folder, or between grid and
filmstrip, or clearing a search a letter at a time, shows each again at once. A grid's preview
browses a second view of the folder's photos and videos, opened only when a photo is previewed.

What individual tiles show, such as thumbnails and folders' contents, lives in the same
[TanStack Query](https://tanstack.com/query) client, which each open folder's library session
owns. Loaders are per navigation and fetchers keep no data once unmounted, so React Router has
no shared cache for thousands of tiles that come and go as the grid scrolls. Route loaders read
the same queries when a navigation should wait for them, and components read them with
`useSuspenseQuery`.

A loader reads through a small wrapper rather than `fetchQuery`. A change or refresh that
invalidates a query cancels the read under way for a new one, and TanStack Query rejects whoever
had joined the old read with `CancelledError`, which would show the library's error page. The
wrapper waits for the new read instead.

Thumbnails being made and the viewer's originals read theirs with `useQuery` instead: React
holds back a Suspense boundary's content for up to 300 ms after its fallback shows, which kept
thumbnails made in a few milliseconds off screen that long, and the viewer's last photo after an
arrow key held down. A folder's cover and whether it holds anything come with its row, so its
tile asks for nothing ([Folder tiles](#folder-tiles)).

Nothing the window holds is patched:

- Changes on disk invalidate the folders' contents they touch, and those of the folders holding
  them, whose tiles may show them. These are read again from the catalog, and reach views as new
  versions.
- A refresh invalidates everything, and the worker reads the open views' folders again.
- A view's pages, places and facets name the version they were read at in their query keys, so a
  new version is new queries rather than invalidated ones, and each page's last read shows as
  placeholder data until the new one arrives. The worker keeps a view's last two versions. A read
  that finds its version gone asks again at the newest the window knows of, and if that has gone
  too, waits for the worker to tell of the next, so a page never shows empty in between.

Either way, what is on screen stays until fresh data replaces it.

### Pending edits

Ratings and renames show the moment they are made, though writing a rating into a photo or
renaming a file on a network share can take seconds. The library session's pending edits hold
each edit under way by its entry's ID, and every place that shows an entry lays them over the row
it has: the grid, filmstrip and reader as they read a view's rows, the status bar and viewer
through the entries those give them, and the folder tree's rows and the folder preview's stars as
they read one entry or its rating. Trails to a folder, which the breadcrumbs, the gallery's
heading and the folder preview's title show, lay them over each folder too, so renaming the open
folder or one above it shows at once there. A gallery's loader reads its trail once, to know
which folder to open, so the gallery reads it again for the names it shows. Components read them with `useSyncExternalStore`, so the same
edit shows the same everywhere, and nothing patches views' pages or folders' contents by hand.

An edit's answer takes its place, a failure drops it, so the row shows what it had, and the
action returns the error for the place that made the edit to show. Each edit of an entry's
rating or name replaces the one before, and only the latest settles or drops it, so rating keys
pressed in a row end on the last whatever order their answers come in. A rating's answer shows
until what held the entry (views' pages, folders' contents and folders' covers) is read again
from the catalog, which has the rating before the worker answers; then the edit goes, and the
rows show it themselves. A folder's covers carry no rating, so a cover's preview reads its
photo by ID, as a query that a rating reads again too.

A rename changes the entry's ID, as IDs are paths, so the window keeps the renames done in this
session, old IDs to new ones and new names. A row read before the rename keeps its old ID, and
its place in the view's order, and shows the new name, until the view's next version lists it
under its new ID wherever its new name sorts. The catalog moves what is inside a renamed folder
with it ([Catalog](#catalog)), so before the rename settles the tree reads again, under their new
IDs, the subfolders of every folder it knew there: a folder open inside one renamed stays open,
under the new name. The same renames lead views and selections from an old ID to the new one,
until a change on disk says something took the old ID again.

The rename dialog goes as soon as it is sent. A rename that fails is kept as a failure until
seen, and the entry menu shows a dialog for each, with what was typed and why, even if another
rename was started meanwhile. Failures are kept per rename, not per entry, and each carries the
entry as it showed when the rename was asked, so two renames of one entry that both fail each
say why, under the name each was asked of. The dialog sends that entry with its form for this.

### Depth

Whether a view takes in its folder's subfolders is its own choice, apart from its mode: the
toolbar's two buttons, **This folder only** and **Include subfolders**, the View menu's
**Toggle Subfolders**, and Cmd-Shift-G. It lives in the URL as `depth=deep`, the way the sort
does, and a URL without it is direct. The window works out the view's `recursive` and `show` from
the depth and the mode in one place, its URL helpers:

| Mode      | Direct                                  | Deep                                     |
| --------- | --------------------------------------- | ---------------------------------------- |
| Grid      | the folder's photos, videos and folders | every photo and video inside, no folders |
| Filmstrip | the folder's photos and videos          | every photo and video inside             |
| Reader    | the folder's photos                     | every photo inside                       |

Decided 2026-12-01:

- A deep grid shows no folder tiles: everything inside is already there, so a tile would only lead
  to some of it again. Its entries are the deep filmstrip's.
- One depth for every mode. It is remembered with the mode and sort as the last view, and carries
  over to the next folder and the next mode.
- Direct is the default everywhere, also on the first launch after the update, though the
  filmstrip had always been deep. Remembered views from before have no depth, and read as direct.

The catalog reads each scope's order once, a folder's own entries or everything inside it, in
each sort, and a view filters that order to the kinds it shows ([Catalog](#catalog)). So the depth
adds no query: a deep grid or reader shares the deep filmstrip's order, and a direct filmstrip the
grid's. On a read-only copy of a 1.89 million-entry, 44,000-folder catalog, at a load average of
about 4.5, reading the whole library's order took 0.47–0.57 s by name or date taken and 1.1–1.2 s
by date changed, as before, and filtering it to a deep grid's 1.84 million photos and videos or a
deep reader's 1.75 million photos took 16–18 ms, a 7 MB order each. A test checks the query plan
of every sort of a folder, a folder's tree and the whole library.

### Search and filters

Filters share the search field: what is typed searches names, and the field suggests a format
(photo or video, from each entry's kind) and the cameras, lenses and tags the folder's photos
have, which the catalog counts on its views' thread, and which become chips. The field is built
on Base UI's combobox. Ratings and [site counts](#site-counts) offer minimums instead, such as
"≥ 3 stars" or "≥ 10,000 views", each with how many entries have at least that much.

- **Counts.** The counts are of the folder, whatever the search and filters, so each key typed
  opens a new view whose counts the last view's stand in for until counted: an empty list would
  drop Base UI's highlight, which comes back only with the next key.
- **Choosing a field first.** With nothing typed, the list offers the fields with values here
  instead, and choosing one swaps the list for its values, with a row back. These steps are rows
  like any value, so Base UI's keys reach them.
- **The URL.** The URL holds both: `q` the text, and a repeated parameter for each field the
  chips, such as `camera` or `views`. A rating or minimum the app doesn't offer is left out. Values of one field let a photo through if it has any of them, and the
  fields together filter the view.
- **A new view each time.** Search, sort and filters are part of the view, so changing one opens
  another, which shows once its first page is ready, the old one staying until then.
- **Reading details.** While the field is focused, the worker reads photos' EXIF details at full
  speed, as a sort by date taken or a filter by camera, lens or tag does, and the suggestions are
  counted again with each version, so they grow as details arrive.
- With nothing to suggest, the list says why rather than staying closed. The search matches
  photos' tags as well as their names.

The hook that changes the URL's view parameters applies the changes made in one task together.
React Router applies each `setSearchParams` to the URL as it last rendered, so choosing a
suggestion, which adds a chip and clears the text that found it, would otherwise keep only the
second change. A change made in a later task, before the URL of the one before it has
rendered, starts from the URL that one asked for, for the same reason: on a busy machine, the
field taking focus asked for `suggest`, and the key typed next replaced the URL without it. What
was asked is forgotten once the window shows another history entry, so Back starts from that
entry's URL.

### Virtualization

The tree, grid, filmstrip, and reader are virtualized.

- **Visibility.** Intersection visibility separately gates which thumbnails are made, so overscan
  does not generate offscreen images. It also tells the worker what is on show, which drops what
  it was making of entries that left the viewport before their turn ([Disk work](#disk-work)).
- **Originals.** The reader requests an original for every page it renders. They decode in the
  window a few at a time, and those waiting for an entry that left wait until it is shown again.
- **Reader pages.** The reader's pages have no known size until they load, so the virtualizer
  measures each one as it renders and estimates the rest.
- **Stable cards.** The grid and filmstrip put the rows on show in one container rather than one
  each, keyed by entry, so a card that a new version moves to another row stays the same element,
  with its image, rather than mounting again.
- **Resizing the filmstrip.** When the filmstrip's thumbnails change size, it moves its scroll
  offset so the card in the middle stays there, or the strip stays at whichever end it was
  scrolled to, since a fixed offset would land somewhere else in the list at the new size.

Chromium stops an element growing at 16,777,216 px, short of a whole-library filmstrip, a grid
of a big enough folder, or a reader of a few thousand pages, and TanStack Virtual has no answer
for it yet (TanStack/virtual#616). So the grid's, the filmstrip's and the reader's scrollers are
capped at 15,000,000 px, and an offset into one maps onto the whole list in proportion, with both
ends exact, as react-virtualized does. All three use one hook that wraps the virtualizer for it,
in the components' capped-scroll folder, beside the mapping itself.

The virtualizer keeps to offsets into the whole list. The hook gives it an `observeElementOffset`
and `scrollToFn` that map to and from the scroller's, and draws each item less how far the
scroller is short of the whole list. A list that fits keeps its offsets as they are; one over the
cap moves by more than a pixel for each pixel the scrollbar is dragged, and keeps its place in the
whole list as it grows or shrinks.

The virtualizer's own `scrollToIndex` and `scrollBy` stop at the scroller's end, so the hook
scrolls a list itself:

- **By its own pixels.** A wheel or trackpad, and in the reader the arrow keys, Page Up, Page Down
  and Space, move a list over the cap by their own distance: the hook moves the virtualizer's
  offset, scrolls the scroller to where that falls in it, and tells the virtualizer at once. A
  move smaller than one of the scroller's pixels scrolls nothing, so the virtualizer keeps that
  offset for as long as the scroller stays on the pixel it was left at. The browser still scrolls
  a list that fits.
- **To an item.** Selecting a card scrolls it into view, and turning a page scrolls it to the
  top, smoothly, heading each frame for where the page is now, so it lands on it as pages above
  take their sizes on the way. The virtualizer's own corrections for those sizes wait while it
  does, or they would count twice.
- **Never said to be scrolling.** The hook tells the virtualizer a list over the cap is at rest:
  while scrolling, the virtualizer takes an offset past the scroller's end for a bounce past it
  and holds back its corrections, which then landed on top of a page turn. So the hook draws the
  list again itself as its offset changes, and the reader asks the hook, not the virtualizer,
  which page a turn still heads for.

The reader lays out no pages until it has a width and height: pages of no height all fit on screen,
and a reader of a whole library rendered every one of its pages at once.

A gallery's loader waits up to 100 ms for its view's first page and the cached thumbnails it opens
with; the rest appear as the worker makes them.

- A view ready by then, such as a folder read before, commits with them, so the router's crossfade
  goes straight to its photos.
- One that is not commits anyway with a promise, which the gallery shows as the toolbar and a
  spinner until it resolves, and then fades in its contents. The spinner itself waits a moment, so
  a view that arrives soon after shows none.
- The filmstrip's loader also waits for its first photo, as the reader's does for its first pages,
  unless it needs converting, as HEIF, TIFF, RAW and edited photos do: that takes longer than a
  view should wait, so the viewer shows its thumbnail, scaled up, until the photo is ready.
- A re-sort or refresh of the same folder keeps showing it until the next is ready instead, as the
  view defers what it shows.

The router aborts only loaders that have not returned, so the next gallery loader stops the one
still reading after it committed.

### Folder tiles

A folder's tile, in the grid, the filmstrip or the tree, shows what its row says: whether it
holds anything, whether any of it is a folder, and up to four photos and videos as its cover,
the next whenever one has no thumbnail. The catalog keeps them on the folder's row
([Catalog](#catalog)), so a row carries everything its tile needs and a tile never makes a
second call. A cover is only what finds its thumbnail: its ID, kind, size, modified time and
inode, the same in views' rows as in the tree listing. Covers that were whole photos, with their
details, made a 256-row page of folders 240–330 KB, nearly three times a page of photos, and
copying it across the processes took longer than reading it. Without them it is 170–210 KB, most
of it the covers' IDs, which are paths. A cover's preview reads the whole photo by its ID
instead.

A folder whose row may not say all of it has the worker read it in the background while it is on
show. That is a folder the catalog has not read, or one with no photos of its own but folders
inside. The window tells the worker which tiles it shows as part of what it has on show
([Disk work](#disk-work)), and nothing is answered. The worker reads the folder once a session,
while it is on show. For one with no photos of its own it reads the folders inside, in the order
the catalog chooses a subfolder to take covers from, until one has covers, opening at most 256.
Its row then changes as any row does: the views showing it get a new version, and the tree hears
of the folder holding it.

## Keyboard

Two files combine into the keymap, as in VS Code. The defaults ship with the app in
`packages/keybindings/src/default-keybindings.jsonc`; the user's `keybindings.json` rules come
after them. For any key the last rule that holds wins, and a command starting with `-` removes
earlier rules for it. Changes apply when the file is saved.

The renderer resolves every key against the keymap; the menu only shows the keys, except for the
few commands the main process carries out itself, Hard Reload and Pause Background Work, whose
keys the renderer leaves to the menu. A command, from
a key or the menu, goes first to what has focus and what holds it, then to the fallbacks of the
frontmost layer (the open sheet, or else the window), so a sheet's keys work wherever focus is
inside it. Components handle commands on their own element, or for the whole window; `data-keys`
and `data-layer-keys` attributes give the keymap's `when` contexts.

## Title bar and menu

On macOS and Windows the page draws the title bar itself: the sidebar's top and the toolbar, or in
Prism Host its header. The system draws only its window buttons over it, the traffic lights at the
left on macOS and minimize, maximize and close at the right on Windows. The page keeps clear of
both with the theme's `traffic-lights` and `window-controls` spacing. The second comes from what
the system says it covers, so it is 0 where nothing is drawn. Linux keeps the system's own frame.

A window without the system's frame has no menu bar on Windows, though the menu's keys still work.
So a button where macOS has the traffic lights asks the main process to open the same menu, which
stays a native one. Pressing the button leaves focus where it was, since the menu's items act on
what has focus. Prism Host has no menu of its own, so it has no button.

## Styling

Tailwind CSS uses the
[Vite plugin](https://tailwindcss.com/docs/installation/framework-guides/react-router) in the
renderer, with no Tailwind or PostCSS config file. The theme's tokens live in
`@prism/design-system`'s `theme.css`, which the renderer's stylesheet imports alongside Tailwind.

## Photo API

`globalThis.app.photos` exposes folder browsing and on-demand thumbnails, and
`globalThis.app.trash` planning and running moves to the Trash, over the same connection to the
library worker; their types are in `@prism/shared`. Each open folder has its own utility process,
the **library worker**, which stops with its window. Opening a folder gives the window's page a
`MessagePort` to that process, through the preload (see
[Processes and security](#processes-and-security)), so folders' contents, thumbnails, renames and
change events go straight between the page and the worker, and the worker checks every message
and argument it receives. The page makes the calls itself, with the same `WorkerClient` the main
process uses and the worker's `PhotoWorkerAPI` types. The preload holds only the main process's
part of the photo API: picking and remembering folders, menus and original files.

The port used to end in the preload, which passed every answer on to the page through the
`contextBridge`. That copied each answer once more, walking every object, on top of the copy
between processes: a page of 256 folders took 2.5 ms to cross with the catalog's own read taken
out, and 1.6 ms with the port in the page; a page of photos 1.1 ms and 0.7 ms. Answers stay plain
objects.

The worker brings the catalog's tables up to date before it says it is ready, and says first when
it has migrations to apply. Main gives a worker 15 seconds to start, except one upgrading, which
it waits for, and tells the window it is upgrading (see
[Changing the photo index](development.md#changing-the-photo-index)). Main handles the folder
picker, menus, still images of videos from the system's thumbnailer, and the `media:` URLs that
serve thumbnails and originals.

The desktop glue lives in `apps/prism/main/src/photos/`, a folder for each place it runs: one for
the main process (the IPC handlers, the `media:` protocol, the folder sessions and the client that
starts each worker), one for the folder's utility process (messages, open views and what is on
screen), and the messages and their checks, which both share. The worker's
[README](../apps/prism/main/src/photos/worker/README.md) says what each folder there is for.

Three shared packages hold the rest: `@prism/library`, in `packages/library`, is the Electron-free
library engine (opening a folder, indexing, details reading, change tracking, edits, Trash, the
scheduler and every file-system call; see [its README](../packages/library/README.md));
`@prism/catalog`, in `packages/catalog`, is the [catalog](#catalog), which runs on threads of its
own; and `@prism/media`, in `packages/media`, reads photos and videos (file types, thumbnails,
conversions of the photos Chromium cannot show, and EXIF). Tests sit in a `__tests__/` folder
beside the code they cover.

A few rules hold across the API:

- **IDs are opaque** and valid only for the folder session that issued them.
- **The window reads only the catalog.**
  - The window never asks for a whole folder's entries: a folder's grid or list is a view,
    which pages. A folder of 1,441 subfolders took about 26 ms to send whole, and one of about
    7,000 about 110 ms, read again on every change during a walk. What the window asks of one
    folder is its state or one entry, each a single indexed read of the [catalog](#catalog)
    that costs the same however much the folder holds:
    - A folder's state says whether the catalog has read it to the end, or that this session's
      last read of it failed or found it gone. The library layout's loader waits for the
      library folder's state, to show the missing-folder screen. The worker reads the folder
      meanwhile, as on show, and the window reads the state again once the worker tells of the
      folder in a library update.
    - One entry, with its rating, by its ID, as the folder preview rates the folder it shows.
  - The sidebar's tree is answered at once too: every folder the catalog knows, or those inside
    some folders.
  - Changes on disk and renames are told once the catalog has them, so what the window reads
    again for them shows them.
  - Nothing the window waits for asks the disk, so a library on a share that is slow or offline
    opens as fast as a local one.
  - A folder whose last read this session failed lists nothing and says why, rather than what the
    catalog last saw of it, and whether it is missing: nothing is there any more. While the opened
    folder itself is missing, the library layout shows that in place of the tree and the gallery,
    until the watcher's checks find it back and read it again.
- **Galleries are views.** The window opens a view of a folder, or of everything inside it,
  sorted, searched and filtered in the worker. A search holds at most 1,024 characters: main
  turns down a longer one, so the window cuts what the URL holds to that rather than fail the
  view. It then asks the view for:
  - up to 1024 of its rows at a version;
  - where one entry is in it;
  - counts of what to filter by;
  - what could not be read, which a view's state only counts.

  The worker tells of each new version. It keeps the current version and the one before, so rows
  asked for as it changes still answer, and closes the oldest of a folder's views past 16. Views
  are queries of the catalog, so they show what is known at once, and grow as their folders are
  read. Rows and places asked for at a version the worker has let go come back as `null`, not as
  an empty page or -1, and the window asks again at the newest. An entry's place is asked once at
  each version.

- **Folders' tiles are on their rows.** The catalog keeps them as it is written, so nothing works
  them out as they are read. A folder on show whose row may not say all of it has the worker read
  it in the background, opening at most 256 folders to find covers. Nothing decodes pixels.
- **The window says what it shows, not what to read.** A moment after it changes, the window tells
  the worker which entries, folders' tiles and rows of each gallery are on show, whole each time,
  and the worker's scheduler orders every read of the disk by it ([Disk work](#disk-work)). The
  window keeps no queue of its own for the worker's work.
- **Changes on disk are pushed**, batched, from the worker's recursive `fs.watch`.
  - A volume that unmounts, such as a network share whose connection drops, raises no event, and
    a watcher started before it was mounted again stays silent. So each of the share's checks,
    every three seconds, also says which folder is at the library's path, by device and inode,
    and the watcher watches it again, rereading everything, when it is not the same one.
  - The watcher makes no look of its own, so it never waits longer than a check does: a check
    gives up after five seconds, and one that gave up tells the watcher nothing.
  - A folder's contents also drop names the system lists twice, which shares can after
    reconnecting.
- **A change reaches the window once, in order.**
  1. For each batch the worker first tells which entries' contents are out of date, so
     thumbnails and the open original are read again at once.
  2. It then writes the batch to the catalog, makes the open views again, and tells the changes
     and those versions together; versions the catalog makes meanwhile are held back.
  3. The window marks the folders' contents they touch stale, then hands views their versions, so
     a version never arrives before the changes it holds.

  Versions made as folders and photos' details are read come the same way, without changes.
  Making the versions at once costs a change a few tens of milliseconds in a library of 200,000
  photos, and up to a few hundred while one is being read.

The worker also tells the window whether the opened folder is on a network share, which the
sidebar's badge shows. No Electron or Node API says so, so each platform asks in its own way:
macOS reads the `local` flag `mount` lists for the folder's volume, Linux checks the filesystem
type from `statfs`, and Windows takes the UNC paths that mapped drives resolve to as network
folders.

Folder reads skip symlinks and common OS metadata files. The file types Prism shows are listed in
one place, `packages/media/src/kinds.ts`. Sharp's thumbnail support and Chromium's support for
showing the original are separate, and both can vary by platform.

## Thumbnails

### Making a thumbnail

Photo thumbnails are EXIF-oriented WebP images, made by Sharp on a share of the CPU's cores.
They are converted to Display P3 and tagged with it rather than flattened to sRGB, so a
wide-gamut photo's thumbnail matches the original the viewer swaps it for. A photo cut short gets
a thumbnail of what can be read, as Chromium shows such a JPEG.

Sharp runs on libuv's thread pool, which every asynchronous file call shares. libuv is the
library Node uses for its file calls. So the main process starts each worker with
`UV_THREADPOOL_SIZE` set to its thumbnails' reads and decodes, the indexer's file calls and a few
spare threads; the media package works out the numbers. With libuv's default of 4, finding a
cached thumbnail waited behind the decodes. The indexer makes no more file calls at once than it
has threads: libuv's queue is first in, first out, so the thousand `stat` calls it used to queue
while reading a network share kept each cached thumbnail's waiting for seconds. Each decode runs
on one thread, as more threads per image measured no faster.

A photo is read whole into memory before Sharp decodes it, rather than handed to Sharp by its
path. libvips, the image library inside Sharp, reads a file a few kilobytes at a time, each a
round trip to a network share, and a JPEG's thumbnail from a share was made 3–7 times faster read
whole, and no slower from a local disk.

The read and the decode wait for slots of their own in the scheduler ([Disk work](#disk-work)).
A read from a share mostly waits on the network, 70–300 ms a photo, while its decode takes
10–60 ms of a core. So more photos are read at once than decoded, and 16 tiles of a share are
made in about a third of the time one slot for both took, measured with simulated latency in a
test of the slots. A video's still image, and the system's conversion of a HEIF photo, are made
in the decode slot, as both are work for the CPU.

### The cache

Cache keys use the file's inode where the disk reports one, rather than its path, so renaming a
file or folder keeps its thumbnails. They leave out the device number, which the system assigns
afresh each time a volume mounts, so a network share that reconnects or a disk plugged in again
keeps its thumbnails too. Writes are atomic, and the cache is trimmed to a disk budget as it grows.

The cache is one folder, `photo-thumbnails-v4` in the app's user data, shared by every library,
and holds up to 5 GB, about 380,000 thumbnails. Each is kept in the subfolder of the first two hex
digits of its key, so no folder holds more than a few thousand files.

Which to remove when the cache is full comes from its index, `photo-thumbnails-v4.db` beside the
folder: each thumbnail's size and when it was last used, in SQLite through Drizzle, like the
[photo index](#photo-index).

- Pruning reads the index rather than the folder, which at 5 GB would mean listing and looking at
  every file, so the workers prune after every 50 MB they write.
- The index is one file for the one folder rather than a table in each library's catalog, as
  libraries share thumbnails.
- It lives beside the folder rather than in it, so resetting the cache deletes the folder while
  every process keeps its connection to the index, and empties the index in the same step.
- The workers note each thumbnail they make in it at once, so one is counted even if the session
  ends next.
- Uses are noted in memory and written together a couple of seconds later, so nothing a tile asks
  for waits on the index. A thumbnail the worker finds counts as used, and so does every one the
  main process serves, which is what keeps the order meaningful now that the `media:` protocol
  finds most thumbnails without the worker.

The main process looks after the folder in the background each launch. It moves thumbnails that
earlier versions kept in the folder itself into their subfolders. If the index has not been made
from the folder yet, as when it is new or its file was lost or could not be read, it makes it, a
file at a time, taking each file's time as its last use, as pruning did before the index. Until
then, pruning leaves the cache alone, and finding a thumbnail looks a second time where earlier
versions kept it, moving it if it is there, so no thumbnail is made again and none waits for the
move. A file removed behind the index's back counts toward the budget until it is pruned, and one
the index lacks is added when it is next found.

### Showing a thumbnail

The window shows a cached thumbnail without asking for it first. It names it by its entry, as
`media://thumbnail/<session>/<entry>?generation=…&size=…&modified=…&inode=…`, with an
`adjustments=…` that names its edits if it has any. Entries carry their file's inode beside its
size and time, as the catalog listed them, and those name the thumbnail. So the main process finds
the file itself and serves it or answers 404. No call reaches the library worker or its catalog,
where each tile's used to wait its turn behind whatever they were reading, and nothing is asked of
the disk the photo is on.

Only an entry listed before the catalog kept inodes, or on a disk that reports none, is left to
the worker, which looks in the catalog and then at the photo itself; the main process remembers
the key each such URL found. A file that changed where the watcher cannot see keeps showing its
old thumbnail until its folder is read again, as its folder's contents do.

The worker makes a thumbnail that is not cached once its entry is on show
([Disk work](#disk-work)). It tells the window, over the same port as the library's updates, of
each it makes, or could not, or whose video's still the window must take itself.

- The window keeps what it hears of the entries it shows, and of those whose tiles are mounted
  just off screen. The worker makes those ahead of the scroll and does not tell of them again
  once they are on show, as they are cached by then.
- A tile whose cached thumbnail failed to load shows what was told, by its key; one that mounts
  again, as it comes back on show, shows it at once rather than trying the cached one first.
- News no tile reads any more is kept for the last 10,000 entries, a fixed 1–2 MB whatever the
  library's size.

So a tile never shows a placeholder for a thumbnail that exists, and never asks for one. The
query changes the URL as the file changes, as the cache key does, and a refresh raises the
generation, so every thumbnail is read again. An image shows only once it has loaded: until then
the tile keeps its placeholder, such as a sidebar row's folder icon, and an image that fails is
never seen broken.

### HEIF photos

HEIC and HEIF photos are compressed with HEVC, which neither Sharp's build nor Chromium decodes,
so the system's codecs show them. The viewer is given a full-size JPEG, converted by `sips` on
macOS, on Windows by the imaging component, which the `@prism/windows-imaging` addon calls on a
background thread, and on Linux by libheif's `heif-dec`, which Prism Host's Docker image installs
with libheif's HEVC plugin. Their thumbnails are that same JPEG, shrunk by Sharp like any other
photo.

Quick Look's and the Windows shell's still images are quicker but scaled their own way, and Quick
Look's sit about half a pixel lower than the picture, which shows as a jump when the viewer swaps
its thumbnail for the original. `sips` decodes faster than it scales, and each conversion is a
process of its own, so the conversions HEIF thumbnails need run side by side, as many as
thumbnails are decoded at once. The worker keeps the most recent conversions in memory, up to
64 MB, rather than in the thumbnail cache, where full-size photos would crowd thumbnails out of
its budget.

Windows decodes HEIF only with the HEIF Image Extensions and HEVC Video Extensions from the
Microsoft Store, and the viewer says so when they are missing. On Linux, a missing `heif-dec` is
named in the same way. Other platforms list HEIF photos without showing them.

### TIFF photos

Chromium does not decode TIFF either, though Sharp does, so TIFF thumbnails are made like any
other photo's. The viewer is given a full-size conversion from Sharp instead of the file, turned
upright since it keeps no orientation, and in Display P3 like thumbnails: a JPEG, or a PNG if the
photo is transparent, as an alpha channel that hides nothing is common in TIFFs. To tell, Prism
reads only the alpha channel, as Sharp's `stats()` is ten times slower on a large photo.

HEIF, TIFF, RAW and edited originals share one path: `@prism/shared` says which photos need a
conversion, the media package makes it, the worker converts each once and keeps it in the same
in-memory cache, and the `media:` protocol serves it with its media type.

### RAW photos and Lightroom's edits

Sharp can't decode a camera's RAW file, nor apply the edits Lightroom saves beside or inside a
photo, so `@prism/photo-engine` renders both. It applies the crop and straightening, white balance,
tone, tone curves, colors, masks and vignette. It is handed the bytes Prism already read, never a
path, so a photo is still read from the share once.

Developing RAW data takes a fifth of a second for most cameras, and several seconds for a few, while
nearly all RAW files hold a JPEG the camera made. So each size takes the quickest source that looks
right:

| Shown as                          | RAW photo without edits                                                 | Edited RAW, JPEG, PNG or TIFF photo |
| --------------------------------- | ----------------------------------------------------------------------- | ----------------------------------- |
| Thumbnail                         | The camera's JPEG, or else the RAW data at half size                    | Rendered at half size               |
| Preview, 2560 px on its long edge | The camera's JPEG if 2000 px or more, or else the RAW data at half size | Rendered at half size               |
| Full size, once zoomed in         | The RAW data                                                            | Rendered at full size               |

The viewer and the reader show the preview first, and the full size only once zoomed into, in a
folder library as with a host. The camera's JPEG is never shown for an edited photo, as it was made
before the edits.

Once the photo on screen has loaded, the viewer loads one more: the next one in the direction the user
last stepped. It is loaded as it would first show, so the preview where there is one, and videos are
left out. Stepping elsewhere or closing the viewer cancels it, and one that can't be read goes
unmentioned until the user steps to it.

- **Cache keys:** a photo's edits have a hash, `adjustmentsHash`, on its catalog row. A thumbnail's
  key ends with it and with the version of the rendering, so a changed edit, or a renderer that
  shows more of the edits, makes a new thumbnail. A photo without edits keeps the key it always had,
  so no thumbnail is made again for photos nobody edited.
- **On a host:** `GET /api/v1/previews/<entry>` renders the edits, and with `full=1` gives the photo
  at its full size. `GET /api/v1/originals/<entry>` always sends the file's own bytes, which copies
  and pinned originals rely on. With no host in reach, the Mac renders its pinned copy itself, with
  the edits its catalog has.
- **Before and after:** the viewer turns a photo's edits off and on, with `\` or a button. Before,
  the window asks for the photo with `unedited=1`, which `media:` URLs and a host's previews both
  take: a JPEG or PNG then shows from its own file, and a RAW photo or TIFF is converted without the
  edits. That picture is cached under the key of a photo nobody edited, beside the edited one, so
  neither replaces the other. The picture shown stays up until the other has decoded, in the same
  zoomed frame, so nothing flashes. Every photo opens with its edits: moving on turns them on again.
- **Graphics card:** the engine runs a photo's edits, masks included, on the computer's graphics card
  where that is faster: for photos of a megapixel and more, and for those with masks from a quarter of
  one. It also works out the colors of RAW photos there, edited or not. Using it is always optional:
  without one that works, as on most hosts, the processor does the work, and a card that fails once isn't tried again until the process restarts. **File › Use
  Graphics Card for Photo Edits** turns it off for the whole app. The main process remembers the
  choice, and sends it to every library worker as it changes and as each starts, before the worker
  renders anything. Nothing looks for a card at launch. On a host, `PRISM_GPU=off` does the same. Either way a photo looks the same, so thumbnails keep their keys.
- **Info panel:** it lists the edits the catalog has of the photo, and names the ones Prism can't
  show, such as AI masks. The worker sends that list in words rather than the settings, as the
  strokes of a brushed mask can be large, and only while the panel is open.
- **Ratings:** a RAW photo is rated in its sidecar, as Prism never writes into a RAW file; see
  [RAW photos' ratings](#raw-photos-ratings).
- **Not shown:** the edits of HEIF, WebP, AVIF and GIF photos, which the engine doesn't decode.

### Old caches

The thumbnail folder and the photo index are each named for their version, as
`photo-thumbnails-v<version>` and `photo-index-v<version>.db`, and the thumbnail index for its
folder's, as `photo-thumbnails-v<version>.db`. Raise the folder's version in the media package's
`thumbnail-directory.ts` whenever the thumbnail key or the pipeline changes, as the index's
follows its schema version. Builds of different versions, such as the installed app and a
development branch, then keep caches of their own instead of overwriting each other's. As the app
starts, and once a day while it runs, the main process removes the caches of other versions that
nothing has written to for a month, so an older build still in use keeps its own.

Sharp is external to the bundle, declared in both the main workspace and root application
manifests, and unpacked with its native binaries by electron-builder. The root runtime dependency
is needed for packaged dependency collection; pnpm installs both CPU variants for the macOS
release job.

## Disk work

Every read of the disk a library worker makes, of the share in particular, is ordered in one
place, its scheduler, with the policy kept apart in plain functions beside it: thumbnails,
conversions, folder reads and re-checks, tiles, and photos' details. Each job says how much it is
wanted each time the scheduler looks, so the order follows what the window shows as it changes:

1. **On show**: thumbnails of the entries the window shows, conversions the viewer opens, folders
   it lists and the folder a view opens on, and the tiles of folders on show.
2. **Ahead**: thumbnails ahead of a gallery's scroll, and photos' details while a view needs them.
3. **Background**: the re-check of every folder of a view and of the library, and photos'
   details.

### Limits

Each kind of work has limits of its own, as decodes wear on the CPU and folder reads on the disk
or share, and lower priorities fill fewer slots, so what the window shows never waits for one to
free:

| Work               | At once                                                                               |
| ------------------ | ------------------------------------------------------------------------------------- |
| Thumbnails' reads  | 16, of which eight ahead of the scroll                                                |
| Thumbnails' decode | as many as the thumbnail concurrency for those on show, one fewer ahead of the scroll |
| Conversions        | 2                                                                                     |
| Folders' reads     | 16, of which 12 for the re-check                                                      |
| Tiles              | 4                                                                                     |
| Photos' details    | 16 while a view needs them, and 8 otherwise                                           |

Photos' details in the background wait while thumbnails or conversions on show are under way.
They read eight at a time whether or not Prism is the focused app. The share's hard disks, not
the network, set the pace, and reading more at once stopped helping at about four: on a quiet
share, 53–61 photos a second at four, 64 at eight, 61–68 at 12 and 58 at 16. The limit used to
be 12 while a Prism window was focused and four otherwise, so a click into another app cut the
rate by a third or more (120–157 photos a second against 72–101 live) for no gain to that app.
Reading less of each JPEG does not help either: reading its first 16 KB, and more only when its
details run past them, read 52–60 photos a second at eight at once on a quiet share, as reading
128 KB did, though the details end within 16 KB in 326 JPEGs of 355.

Each kind of job has slots of its own, so a re-check that fills the 12 of folders, as each
launch's check of the library does, leaves every read and decode to thumbnails on show. A
thumbnail's job holds its read's slot until its decode is done, so no more than 16 photos are held
in memory, and a photo read already is decoded even once the window no longer shows it, among the
work ahead of the scroll. Up to 256 thumbnails and tiles, and 64 conversions, wait their turn, and
a kind with too many jobs waiting turns more away until some is done; what the window stops
showing is dropped long before. Jobs share their key, as two asking for one thumbnail share its
making, or two reading one folder its read, and a shared job takes the priority of whoever wants
it most.

### What the window has on show

The window tells the worker what it has on show, not what to read:

- the entries whose thumbnails or originals are on show, as their tiles come into view;
- the folders on show whose tiles may not say all they will;
- the rows of its view each gallery shows, from its virtualizer's range without the rows rendered
  past either edge.

It sends this whole, 50 ms after it first changes, so a scroll's frames are one message, and
nothing is answered.

Each photo or video newly on show has its thumbnail made unless it is cached under the key its
folder's contents name, which the window then loads itself. While it is still on show, it is made
again after a refresh, and once its contents change, right after telling the window they are
stale, so the new news never comes before the window forgets the old. Every thumbnail made, ahead
of the scroll too, is told of, so a tile that missed one being made just before still shows it.
One not yet started is dropped once the window says it no longer shows the entry, and made once it
does again; a tile likewise, though the folders a tile's read has opened go on in the background.

### Thumbnails ahead of the scroll

Thumbnails are made ahead of each gallery's scroll, after those on show, nearest to them first,
the row after before the row before. A folder's row stands for its tile's first cover, as the
catalog keeps it on the row, and a photo's or video's for its own.

- The covers of the folders within 500 rows of those on show are made in every view.
- The photos and videos are made only in a view of fewer than 1,000 rows (everything directly in
  the folder, or everything inside it in a deep view), and then all of them.

The worker reads the rows from the catalog's reader, which names each thumbnail from the folder's
contents, so those cached already cost a look in the local cache and no work. A small view is read
whole, and again only once it has a new version, not as the window scrolls; a larger one has only
the rows within 500 of those on show read, each time the plan is made. The plan is made again each
time what the window shows or one of the views it shows changes, and what the last one handed the
scheduler and did not start is dropped. The window learns of these thumbnails as it does of any
cached one, by loading it, or, for a tile already on show, as the worker tells of it.

### While the share is offline

The worker looks at the library's folder every three seconds, a `stat` of it and of its mount
point, so a share that goes offline while nothing reads it, or comes back, is seen within seconds;
no event tells of either. The same check says which folder is at the library's path, which the
watcher follows. Work that fails as if the share went, with an error that says it does not answer
or that nothing is there, has the share looked at at once.

While it is offline the scheduler starts nothing (see [Pausing background work](#pausing-background-work)
for the other reason it holds work back):

- Folders' reads and re-checks, tiles, photos' details, thumbnails and conversions wait their turn
  rather than failing, and a job that failed as it went waits again rather than failing. So
  nothing is marked unreadable or failed and nothing is tried over and over; what the window stops
  showing is dropped as ever.
- Everything the window reads comes from the catalog and the thumbnail cache, so the tree, views,
  sorting, filtering and cached thumbnails work as before, and a photo whose thumbnail is not
  cached keeps its placeholder until the share is back.
- An original is not looked for while the share is offline: opening one fails at once, with an
  error that says so, as a share mounted but unreachable takes a minute to fail each look.

Once the share is back the scheduler starts what waited, and the library runs a launch's check of
every folder, joining the one under way if the launch's waited, for what changed meanwhile unseen.
It looks again at every folder, those read or found unchanged this session too, as the watcher
saw nothing while the share was gone.

The worker says it is offline in its activity, which the window's status bar shows as **Share
offline** after the view's count, in place of what the view waits for. The indicator is still
rather than spinning, and its hint is titled **Share offline · showing the catalog**. A view
with nothing to show doesn't say it is looking either, though its folder's read waits: it says
what the catalog knows, or, for a folder the catalog has not read, that it waits for the share.
In the filmstrip and the reader, which show only photos, a folder holding only folders says its
photos are in the folders inside it and offers to include them; before, a library whose top
folder holds only folders showed **Looking around…** for as long as the share was offline. Only the
parts that show this read it, so nothing else renders again as the work changes. When the viewer
cannot read an original, it keeps the thumbnail on screen and says over it that the share is
offline; only with no thumbnail does the message take its place. Once the share is back, the
originals that could not be read are read again: the one on screen at once, the rest when next
shown. Only those still cached are touched, once per reconnect, so this is no retry loop.

Offline, a library of 1,000 photos with a view open used 29 ms of CPU in six seconds; before, its
details were tried photo by photo and every folder read failed.

### Pausing background work

The user can pause background work, from the status bar's activity popover or **File › Pause
Background Work**. It is one switch for the whole app, held by the main process, which sends it to
every library worker and every window as it changes, and to each worker as it opens; a window asks
for it as it loads. It is not stored, so every launch starts unpaused.

The scheduler holds work back for a set of reasons, the user's pause, the share being offline
and a launch's check among them, so there is one way work waits, not several:

- **Offline**: no job starts.
- **Paused by the user**: no job of background priority starts. That stops the launch's check and
  the weekly full read, which pick up where they stopped, photos' details read in the background,
  and so the re-sorting of views those details cause. Work on show and ahead of the scroll goes
  on: thumbnails, the folder the user opens, originals in the viewer and tiles. So do edits, which
  are not the scheduler's, and the folder watcher's small updates. A job asked again at a higher
  priority, as details a view sorts by now, is no longer background work and starts.
- **A launch's check is running**: photos' details read in the background and thumbnails ahead of
  the scroll wait. As under the user's pause, thumbnails on show, details a view needs now, folders
  the window opens, originals in the viewer and tiles go on. The check is mostly one look at each
  folder's times, about 43,000 looks on the large share, and only two folders had changed when it
  was measured. Beside 12 details read at a time it took 41–47 s; with them waiting, 36–41 s. The
  same lookups alone took 21–36 s that day, at a load average of 5.6–7.7, so the share's own speed
  sets the rest. What waited starts once the check ends, stops or fails. A full read is not held
  this way: it looks at every file, at least 7.5 minutes on the share, and details would wait that
  long. While the share is offline the check waits with all other work and goes on when it is back,
  so it holds details back only while it makes progress. The Photo details row then says **Queued**,
  dimmed, while no details are being read.

Jobs already running finish either way. Once a reason goes, the scheduler decides again at once,
so what waited starts without delay.

The window shows the switch as the main process sends it, not as each library's worker next
reports, which would lag a quarter of a second and could differ between two windows for a moment.
The status bar's indicator then shows a pause sign in place of the spinner or the dot, the
popover's title says **Background work paused**, and the rows of work that waits say **Paused** and
show dimmed rather than as running, as work with no end in sight must always be plain. The
popover's **Pause** or **Resume** button shows the change at once, asks the main process as the
menu item does, and goes back if that fails; the main process then tells every window and rebuilds
the menu, so they stay in step. The menu item's key is handled by the menu, so the window leaves it
alone.

### Activity

The status bar's indicator spins while anything is under way, not only the view's own read, and
pointing at it lists the work, in words with counts, in a popover with the button that pauses
background work. It is a hint popover, as a tooltip is, but the pointer can move into it: the
browser keeps it open while the indicator or the popover is hovered, so a click is never needed
to reach the button. The worker counts it from what already orders
the work, with no query of its own:

- the scheduler's jobs that run and wait, for each kind of job;
- the library's walker: how many folders it has looked at of how many it has found;
- what the catalog is busy with besides answering calls: the entries queued or sent to the writer
  and not yet written, how many photos have their details read, and whether the reader's views'
  thread is rebuilding views, or the writer the tree listing, which each tells as it starts and
  stops.

Each of those tells as it changes. The worker then sends the window its activity a quarter of a
second later, and only if it differs from the last, so nothing is sent while nothing changes, and
tells it again to each window that connects. The page keeps the last one for its listeners, and the window reads it as an external store in the indicator alone, so the gallery
does not render again each time it changes. The words are the window's.

Once no walk is under way, the folders row says how up to date the folders are, from how the
library's last look at every folder this session ended, a launch's check or a full read: when it
ended, and whether it looked at every folder, with how far it got. The row reads:

- **Up to date · checked 12 min ago**, with a full bar, after one that looked at them all;
- **Full read paused · 41% read** or **Check stopped · 41% checked**, with the bar as far as it
  got, after one an error stopped, which the next launch or the share's return takes up again;
- **Not checked yet** before any ended.

While the share is offline it says so, with the bar where the walk waiting for it or the last
check got to. The worker sends only when the end time is new, so the window puts the time into
words itself, against a clock that moves on once a minute, which only the indicator reads. The
hint's title says the catalog is up to date only after a check that looked at every folder.

The walk shown is the library's walker's: the pass over every folder while one runs, which holds
every other lane's folders, else its front lanes together. One walker looks at each folder once,
so the count only goes up; when walks of their own overlapped, the status bar showed the largest,
which fell from 43,431 to 17,050 as a check ended (see [The indexer](#the-indexer)).

#### Counting photos' details

The photo details row shows how many of the library's photos have their details read, of how many
it has, rather than the details jobs, which are only the photos picked to read next. Photos whose
details could not be read count as read, and the row adds how many they are (`· 3 unreadable`).

The writer counts all three once as the library opens, through the partial indexes
`entries_unread`, `entries_unreadable` and `entries_kind`: 57 ms warm on a library of 1.9 million
entries, and 1.2 s from a cold file. It counts into a `TEMP` table of its connection, which `TEMP`
triggers on `entries` then keep current as its writes list, read, move and remove photos. SQLite
works out what each write changed, about a third of a microsecond a row, and no write counts
anything. The triggers need no migration and hear only the writer's own connection, which makes
every write of its library but one: forgetting every photo's details, on a thread of its own,
which ends in a refresh, and a refresh has the writer count again.

The writer tells the count as it changes, beside what it makes, and the catalog keeps it in its
activity. The catalog asks it to count only after it has answered the library's opening, which
starts the reader, so the window's first reads, the tree listing and the root's listing, never
wait for the count. Until it is counted, the writer tells no count, the activity has none and the
row shows the details jobs instead of a wrong number.

Once counted, the writer also tells how many photos are still to read with each write it tells the
reader of, as `TEMP` tables are the writer's connection's own and the reader cannot read them. The
reader gives that number to views of the whole library rather than having it counted again (see
the views' thread below). The window works out the time left from the counts it heard over the
last five minutes, so a moment's burst or stall barely moves it, and shows it while details are
being read, once it has seen half a minute of reading.

Each launch on a share is mostly a walk of every folder and photos' details read in the
background: on a library of 43,000 folders and 1.9 million files, the worker used half to most of
a core for minutes after the window had loaded, a full read of every folder when one was due, and
the status bar used to say nothing of it.

## Photo index

The [catalog](#catalog) of every library, and what was read from inside photos, their EXIF
details, are kept in a SQLite database, `photo-index.db` in the app's user data, through Node's
built-in `node:sqlite`, so there is no native module to rebuild for Electron. It is a cache, never
the source of truth: losing it loses nothing but time. A database that cannot be opened is started
afresh, and one that cannot be written is kept in memory for the session. It lives beside the app
rather than in the user's folders, which also keeps it off network shares, where SQLite's locking
is unreliable.

Every library worker opens the same file in WAL mode (SQLite's write-ahead log), so they read it
at once and take turns to write. Its tables change through migrations, written by drizzle-kit and
applied under the write lock as it opens, so two workers never apply one twice; see
[Changing the photo index](development.md#changing-the-photo-index). An index a newer build
migrated further is left for that build, and the session keeps its index in memory, so the
installed app and development builds of other branches, which share the user data folder, never
undo each other's changes. Files of the versions before migrations, such as `photo-index-v5.db`,
are removed once nothing has written to them for a month.

### Reading photos' details

Photos' EXIF details are read in the background, every photo once, so filters and the sort by
date taken cover the whole library. Videos are read in the same pass, through the same jobs, for
the rating, keywords and [site counts](#site-counts) they keep in their files, their only details; below, a photo stands for
both. `@prism/file-tags` reads a video's box or element headers, 64 KB at a time, and the tags
they lead to, and never its frames: on the share a video took about 86 ms alone and 24 ms each
with four at once, against 190 ms for ExifTool, so the 86,000 videos of a large library add about
half an hour to two hours of background reading, spread among 1.75 million photos, of which about
one in twenty is a video. Every video was still unread when videos joined the pass, so the
migration that added them only made again the two partial indexes of unread and unreadable rows
and the trigger that keeps removed rows' details, which took 4 s on an 890 MB catalog. Photos are
read: those on screen first, then the rest of the view used last, in its order, if its sort,
filters or search read details, then the rest of the library in its own order. The details reader
reads through the [scheduler](#disk-work) in the background, eight at a time, and makes way while
thumbnails or conversions the window wants are being made. While a view needs the details, as a
sort by date taken, a filter by camera, lens or tag, or the search field in use does, it reads 16
at a time ahead of the background and waits for no thumbnails. What it reads goes into the
catalog, so a later session carries on where it stopped, and only photos that are new, or whose
size or modification time changed, are read again.

Any other view is not followed past what is on screen. Rows are numbered as each folder's read
lists them, so the library's order goes folder by folder, and the share's hard disks read the
files of one folder one after another far faster than files of many: at eight at once on a quiet
share, 58–61 photos a second in runs of ten files a folder against 35–38 with each file in another
folder. The details reader used to follow the view used last whatever its sort. Of the large
library's million unread photos, a whole-library view sorted by name changes folder 28 times in
100 photos and one sorted by size 98, against 2 in the library's order. Reckoned from the rates
above, that is about 53 photos a second by name, and 36 by size, against 64 in the library's order.

The reader asks the catalog's writer for about one second's worth of photos at a time, at the
speed it read the last batch: at least 64, which is what the share's speed gives, and at most
1024 on a fast disk. Each ask looks through the open views and sends the writes queued so far, so
asking for 64 at a time on a fast disk meant about 80 asks a second during a first walk, 6% of its
time. It still hands the scheduler 64 photos at a time, because the scheduler looks through every
waiting job each time one finishes: handing it 1024 at once halved the rate details were read at.

Each photo is one job of the scheduler, from its file to its details in the catalog, and the next
photo starts as soon as any finishes, so a slow file holds up only its own slot. The reader used to
read 64 photos as a slice, looking at all of them and then reading all of them, each step waiting
for the slowest file; on the share, a photo at a time read 13% more photos a second at 12 at once
and 28% more at four. The photos being read are still unread in the catalog, so the reader asks it
for that many more and leaves them out. The details are written a photo at a time, and the
catalog's client sends its queued writes together. Details the catalog kept of the same file are
found by the file as its folder's read listed it, before any disk work, with one ask per batch.

A photo takes as few calls to the share as it can, because the share's speed, not the CPU or the
network's bandwidth, limits how fast details are read. Its size and modification time come from
the catalog, as its folder's read listed them, rather than from a look at the file; only a file
that read could not look at is looked at now. A JPEG is opened and its first 128 KB read in one
call, and its details are parsed from those bytes when they reach its image data, as they do for
almost every JPEG; the file is closed without waiting. Given a path, exifr opens the file, looks up
its size, reads 64 KB, often 64 KB more, and closes it, each call waiting for the last. A JPEG
whose details run past 128 KB, and every other format, is read by exifr from its path. So memory
holds at most 128 KB for each photo being read.

A file changed after its folder was read has the details of its new contents stored against its
old size and time. The next read of its folder lists the new ones, which marks the details unread,
so it is read again: on launch for a folder whose times moved, at once for a change the watcher
sees, and at the weekly full read otherwise.

A photo whose file cannot be looked at or read, while the library's folder can be, is kept as
unreadable: its `exif_read` column is 2, at the size and modification time the catalog lists. So it
counts as done, and is tried again once its file changes, as details read are, or with **Reset
Photo Details**. It leaves nothing in `removed_details`, so a file moved is tried again.

A failure while the library's folder cannot be looked at, or one a share gives as it drops
(`ENOTCONN`, `EHOSTDOWN`, `ETIMEDOUT`, `EIO`), marks nothing. A photo of an offline share is not
unreadable, so it stays unread, skipped only for the session; the reader asks the library's share
whether it is online (see [While the share is offline](#while-the-share-is-offline)). These photos
are apart from the folder scan's problems, which list entries a folder's read could not list or
look at.

The status bar of a view that needs them says how many are still to read. A photo a change on disk
or a rename lists afresh has its details recalled or read again in the background, so for a moment
a sort by date taken may show it out of place.

### Keeping details across moves

A photo's details live only on its row in `entries`, as JSON with the camera, lens, date taken and
rating in columns of their own too, which the filters and the sort by date taken read through
their indexes. Before reading a photo, the details reader asks the catalog's writer for details it
kept before, which count only while the file has the size and modification time they were read
at:

- **Of a row removed.** A photo's row that goes leaves its details in `removed_details`, by its
  file's inode, size and modification time, through a trigger on `entries`. A file moved or
  renamed where the app did not see it, or put back from the Trash, is listed afresh, and its new
  row takes them back. The inode leaves out the device, which the system assigns afresh each time
  a volume mounts, as thumbnails' keys do. A file on a disk that reports no inode leaves none. Rows
  that nothing took back for half a year are dropped as the catalog opens. A library that pruning
  drops leaves none either: its own row goes first, and the trigger skips the rows of a library
  that is gone, so a library of a million photos does not fill the table.
- **Of another library.** A photo inside the folder of another library, as when a folder is opened
  as a library of its own, takes the details that library's row has, found by its path there
  through `folders_path` and `entries_name`.

- **Of a hand-over.** Before those, a library whose catalog took a hand-over from another
  connection's catalog of the same library adopts what it brought; see
  [Handing a catalog over](#handing-a-catalog-over).

Renames the app makes move rows in place, so their photos keep their details without either.
Until November 2026, every photo's details were kept a second time, by absolute path, in an `exif`
cache, which took two fifths of the catalog's file.

### Handing a catalog over

The share connection and a Prism Host connection are separate, each with its own catalog. When one
library is reached both ways, one catalog can hand what it read to the other once, so the other
doesn't read every photo again: a Mac's catalog of a share to a new host, or a host's catalog,
which a Mac keeps a copy of, to the share connection.

- **What travels:** each photo's and video's details, with its path inside the library, size and
  modified time, and the key of the thumbnail the sender kept of it. Never rows, entry numbers or
  folder times: each side's own read of its folders stays the only source of what the library
  holds. Details travel in a named format (`DETAILS_FORMAT_VERSION` in `@prism/sync`), and a
  receiver keeps only formats it reads; a photo it didn't keep is read from its file.
- **Kept, then adopted:** the receiver keeps the pages in `handed_over_files` as they come, with
  where the sender is (`hand_overs`), so a hand-over cut off carries on from its last page, and
  another hand-over starts it over. When the receiver's own read lists a photo, the details reader
  (or the host's details pass) first asks the writer to adopt it: a file at the same path with the
  same size and a modified time within 2 s (`MODIFIED_TIME_TOLERANCE_MS`, for NTFS, HFS+ and FAT's
  different precisions) takes the details, never matched by inode, which a share and the host's
  own disk report differently. The row goes either way: a file that changed is read as any other.
  Rows nothing listed are dropped a month after the hand-over's last page, by the host's details
  pass or the Mac's details reader each time it runs out of photos to read.
- **Thumbnails:** adoption returns the key the handed-over thumbnail waits under, and the caller
  keeps it under the key the file has here: the Mac copies it in its cache, as the host library's
  own thumbnail stays there too, and the host moves it into its packed store. One that didn't come is made when it is shown. On the host they wait in
  a pack of their own, `hand-over-thumbnails/` in its data folder, so none is left in the
  library's pack for good: adoption also returns the keys of rows it dropped unadopted, which the
  host deletes, and once no handed-over file waits, as after the monthly prune or when another
  hand-over starts over, the host deletes the whole waiting pack. Up to 1.17M thumbnails, about
  13 GB, may wait there during a hand-over.
- **Share to host:** an owner starts it from the host's panel, picking the share folder that holds
  the library. Main reads the Mac's catalog on a thread of its own, with a connection of its own,
  so neither main's event loop nor the window's reads wait for a page. Each page carries 250
  files with the thumbnails the cache holds of them, about 4 MB, and goes over main's connection
  to the host, one at a time, so an original the window asks for waits behind one page at most.
  The hand-over is named by the host and the share folder, so starting it again after it stopped
  carries on from the host's last kept page. The activity panel shows how many photos and videos
  have reached the host.
- **Host to share:** an owner starts it from the same panel, picking the share folder again. No
  page crosses the network: this Mac already keeps a copy of the host's catalog, and caches the
  thumbnails it fetched of the host's photos under their files' IDs and the host's inodes. The
  hand-over thread opens that copy to read and the share's catalog to keep pages, on connections
  of its own, adding the library to the share's catalog if it isn't there yet; the library
  worker's writer waits for a page as it waits for another library's write. The share's details
  reader then adopts each photo as its walk lists it, and copies its thumbnail from the host's key
  to the share file's key. It is named by the host and the share folder too, and carries on from
  the share catalog's last kept page. A host this Mac has never opened has no copy to hand over.
- **Cost:** on a copy of the installed build's catalog, 1.17M photos with details, at a load
  average of 2.5–3.4: reading them out took 3.4 s in 2,347 pages of 500, without thumbnails (slowest 42 ms) on a
  connection of its own, never the window's reader; keeping them took 3.0 s (slowest page 20 ms);
  adopting them all took 31 s in 3,585 writes of 512 photos, 8.8 ms each and 221 ms at most.

### Resetting photos' details

**File › Reset Photo Details** forgets every photo's details, those of removed rows too, for edits
that keep a file's modification time.

- The focused window's library worker asks its own catalog writer, so no second writer competes
  for the file's lock.
- The writer forgets 20,000 entry numbers at a time, each batch a write of its own, so the
  indexer's writes go in between, and its views update as after any other write. The activity
  panel's Photo details row shows how far it has got.
- The catalog keeps the last entry number done (`forget_progress`), so a forget the app quit
  during carries on when a library next opens, and a second Reset Photo Details starts it over.
  Once it is done, the photos skipped this session are read again too.
- The catalog file is shared, so other libraries' photos are forgotten as well. Their catalog
  threads can't tell, so the worker tells main, which has every other window with a library
  refresh, once, when the forget is done.

### Reading EXIF

Details are read through [exifr](https://github.com/MikeKovarik/exifr) with a fixed set of tags,
so it reads only the start of each file, and closes the file itself, as exifr leaves it open when
a file fails to parse. A photo's tags merge the keywords Windows writes in EXIF (`XPKeywords`),
editors such as Lightroom in XMP (`dc:subject`) and older tools in IPTC, once each whatever their
case; exifr cannot pick fields from XMP, so it reads that segment whole.

### Site counts

Whatever saved a file from a site may write what the site counted of it into the file: its likes,
dislikes, views and share of votes that were likes, and when they were counted. Without a valid
date there are no counts. `@prism/file-tags` holds the format, and one reader for each place:

- **Videos:** `readTags` reads them with the rating and keywords, from the same XMP packet or
  Matroska Tag.
- **Photos:** they are in XMP under their own namespace. exifr merges XMP's properties by name,
  whatever their namespace, so the packet is taken whole from exifr's XMP parser, and
  `readXmpSiteCounts` finds the namespace by its URI, whatever prefix the file gives it. Photos
  whose XMP exifr doesn't read, such as HEIC, AVIF and WebP, give them with their rating, in one
  read by `@prism/file-tags` or ExifTool. What a photo is comes from its contents, not its name.

So the counts come with the details read the app already makes of each file, at no extra read.
They go into the details' JSON with when they were counted, for the window, and the likes, views
and approval into columns of their own (`like_count`, `view_count`, `approval_percent`), for
sorting and filtering. Dislikes are read but not kept.

Views sort and filter by likes, views, approval, and likes per view, which is likes ÷ views and
exists only where both do and views are more than 0. A filter keeps what has at least the lowest
of its minimums, read through the count's own index: on a copy of the catalog with every one of
1.8 million files counted, 24–91 ms at the library's root, and counting how many have each
minimum, for the search field's suggestions, 186–230 ms a count on the views' thread. As a sort
by date taken does, a sort or filter by a count has the details read at full speed, and the view
waits eight times as long as it took between rebuilds while only details come in.

Counts are usually written into a file the catalog has already read, later on. The catalog learns
of the new counts as it learns of any change to a file, by the file's size or modification time,
which reads that one file's details again:

- **A tool that writes a new file and renames it over the old one,** as ExifTool does, changes the
  folder's times, so the next launch's check reads the folder, or the watcher sees it at once.
- **A tool that writes in place,** as `@prism/file-tags` does, changes the file's size or time
  but not its folder's, so the catalog learns of it when the window shows the folder, the watcher
  sees it, a refresh reads it, or the weekly full read does, which lists every file again. Only
  the files whose size or time moved are read again.

A tool that writes counts and then sets the file's modification time back, with the size
unchanged, leaves no trace for the catalog, and only **Reset Photo Details** reads it again. That
reads the whole library again, which on a share takes days, so nothing does it for counts.

### Reading a file's info

The viewer's Info panel shows everything a photo's or video's file holds, which the catalog does
not keep: the catalog's rows carry only what tiles, sorting and filters need, and a few hundred
fields for each of two million photos would grow it many times over. So the panel reads the file
when it shows a photo, with ExifTool, grouped by where each field is (`-G1`), and the summary at
its top shows what the catalog has meanwhile, offline too. So does a section of what the site the
file was saved from counted of it, with how long ago, for a file that has
[site counts](#site-counts); its age moves on once a minute while the panel stays open.

- **It reads the file at once, not through the scheduler.** It is one read the user asks for, of
  the photo on screen, like opening its original. While the share is offline it fails at once,
  as an original does, and the panel says so; it is read again once the share is back.
- **ExifTool runs a process of its own for it,** apart from the two that read ratings. The
  background reads of photos' details use those for the photos whose XMP neither exifr nor
  `@prism/file-tags` reads, and on a share can keep both busy for seconds, which the panel would
  otherwise wait behind.
- **It reads the whole file** (no `-fast`), as some cameras keep data after the image in a JPEG.
  The viewer has just read the same file to show it.
- **Videos are read with ExifTool too.** It only reads them; their ratings and keywords are still
  written only by `@prism/file-tags`.
- **The window reads one file at a time,** and drops a read whose photo was browsed past before
  its turn, so holding an arrow key with the panel open reads only the photo it stops on. What it
  read is kept with the session's other queries, and read again when the file changes or is rated.

### Catalog

The catalog is every entry of every library the app has read, a row each in `entries`, so a view
is a query rather than a list anything holds. Its tables are the index's own, and it lives on
three `worker_threads` threads of its own in each folder's worker, each with its own connection,
so a view of a large library never holds up the thumbnails the worker's own thread answers:

- **The writer** applies what the indexer and details reader send, and edits such as ratings, and
  answers their own reads (a folder's contents, the folders inside a scope, the photos to read
  next) in the order they arrive, so each sees every write before it. Writes queue up and go in
  transactions of up to 4096 entries, every quarter of a second, and checkpoint the WAL less
  often, which writes a library several times as fast as a transaction a folder would.
- **The reader** answers everything the window reads, and keeps the open views. Its connection
  only reads, and the index is in WAL mode, so it reads the last write committed while another is
  under way: a page of a view, a folder's entries or the tree's folders never wait for a write, or
  for the indexer and details reader queued at the writer. During the first read of a library of
  1.5 million files, those reads waited behind the writes when one thread answered both.
- **The views' thread**, which the reader starts, makes the views' orders, counts their photos
  still to read and what to filter by, and plans bulk Trash moves so they never hold up window
  reads. See [The views' thread](#the-views-thread).

The threads run the main process's `catalog-thread.ts`, a build entry of its own, whose path the
worker hands to the catalog as it opens it.

A library opened through Prism Host keeps, beside its copy of the host's catalog, an _outbox_ of
the edits and added files this Mac made that the host's catalog doesn't hold yet. Every connection
of the three threads attaches it, so the reader, the views' thread and the writer lay it over the
catalog in the same queries, and an edit shows at once in rows, views, filters, search, the tree
and Trash plans, and after a restart, until the catalog catches up with it. Outbox writes go
through the writer like any other write and are reported the same way, so views are made again
rather than patched. The [catalog's README](../packages/catalog/README.md#the-outbox) says how it
is kept and what it costs.

#### The views' thread

Counting a whole library's suggestions takes 130–600 ms; on the reader's thread every read the
window made meanwhile waited for it. A view of the whole library takes its photos still to read
from the writer's count, which it tells with each write (see
[Counting photos' details](#counting-photos-details)), as counting 1.6 million unread photos takes
30–650 ms and the writer already keeps the number; until the first write, and for a folder, they
are counted here.

Making a view of everything inside a library of 1.5 million files is one query, which SQLite runs
to the end once started, sorting the whole scope for most sorts, and during a library's first read
it is made again every few seconds. On the reader's thread, every page, tile and tree row the
window asked for meanwhile waited for it.

The reader keeps the views' versions, so their pages are read there at once, and has the views'
thread make one order at a time:

- Each view waits once however many writes come in while it waits.
- The one used most recently goes first, so a view just opened is made next.
- A view made again as the catalog's rows change waits at least half a second, or twice as long
  as it took, after the last.

Photos' details come in all the time while they are read in the background, and the writer says
when a write held nothing else. A view whose sort, filters and search read no details keeps its
order for those, and only its photos still to read are counted again, as a new version whose rows
show the details: on the views' thread for a folder, and from the writer's count for the whole
library, where counting took 25–40 ms for 1.8 million about twice a second. The others wait eight
times as long as they took, at most 30 s, which keeps them to about a ninth of a core, while a
small view still keeps up at once.

A view of everything in a library of 1.8 million photos takes about 0.6 s to make by name or date
taken, and 1.3 s by date changed. With 12 photos' details coming in a second, making it took a
third of a core by either sort; now one by date taken is made every 5 s or so, about a tenth of a
core, and one by name is only counted again, about 4%. A change of rows, a refresh or a new sort
or filter, which the window waits for, keeps the short rebuild delay.

Each order is asked for at the reader's count of the writes it has heard of, and is in memory
every thread shares, so handing it over copies nothing. Closing a view drops what was to be made
of it; closing the catalog lets the views' thread finish the query under way and close.

#### How writes reach the views

The writer tells of each write that changed a row as it commits, before answering it, and the
worker passes that on to the reader, which has its views made again from it. A write that changed
none tells nothing, so views keep their versions: SQLite counts the rows a write changes
(`total_changes()`), and an entry listed just as the catalog has it updates no row. So the
re-check each launch, which mostly finds nothing new, makes no view again.

A read sees every write whose caller has heard back, such as a rating, and a read of what was only
queued waits for those writes to commit first: the indexer settles a folder's read for the window
once its rows are in, and a batch of changes is told with the versions that hold it once it is in.
The reader in turn tells the writer of the views' orders as they change, which the details queue
reads photos in; the orders are in memory both threads share, so that copies nothing. An index or
ratings file kept in memory, which only the connection that made it reaches, has one connection
that the reader, writer and views' orders share, on one thread.

#### How the code is organized

Its code, in `packages/catalog/src/`, is in four layers: opening the database, the SQL of each
table, the services that compose those queries into what the threads do, and the threads that put
the services together. The [catalog's README](../packages/catalog/README.md) says what each layer
is for, the rules each keeps, and where new code goes.

#### How the tables are shaped

- **Views are orders of entry numbers.** Each version is an `Int32Array` of `entry` numbers, 6 MB
  for 1.5 million entries, and a page of rows is a lookup by number. Asking SQLite for rows deep
  into a sorted query with `OFFSET` takes a second at that size; a lookup takes milliseconds.
- **Paths are kept once, a folder's each.** `entries` keeps an entry by its folder's number and
  its name (`entries_name`), and `folders` keeps each folder's path, which is its ID, and its key
  for the sort by name: every folder with a row, the library's own folder, `.`, and any other an
  entry is in whose row is not in yet. An entry's ID is its folder's path and its name joined,
  which the repositories work out as they read, so everything outside them keeps IDs that are
  paths. Triggers on `entries` keep `folders` as rows come, go and change kind: a folder's path is
  its parent's and its name, joined by `/`, and a folder whose row goes keeps
  its number until the last entry in it goes too. Kept in every row's columns and indexes instead,
  paths took two fifths of a 1.8 million-entry catalog; this way it is nearly a third smaller.
- **IDs join names with `/` on every system.** A catalog a Windows build writes holds the same
  IDs a Mac's would, so a host's catalog and notes read the same everywhere. Builds before
  December 2026 joined a Windows library's folder paths with `\`; a migration rewrites them once,
  only in libraries whose own path doesn't start with `/`, so a Mac's catalog pays nothing and a
  `\` inside a Mac name stays part of the name. Only folders' paths and the few tables keyed by
  them change, never the entry rows: on a synthetic catalog of 2.04 million entries in 40,821
  folders it took 195 ms and grew the file by 0.2 MB, and 2 ms, with no growth, on a Mac's.
- **Sorts read straight from an index.** Each scope's order by name or date taken comes from an
  index, gathered with `json_group_array`, in about 100 ms for 1.5 million entries; the other
  sorts sort what they read.
  - `grp` leads each index so folders come first, names sort by `name_key`, which folds case and
    accents and pads each run of digits so plain comparison sorts them as people read them, and
    ties go by entry number.
  - The sort by name of a folder's tree goes folder by folder: the folders by `key`, the keys of
    the folder's path joined by a character that sorts first, through `folders_key`, and each
    one's entries by name through `entries_parent`. So a view of a folder's tree shows each
    folder's entries together, the folder's own before those of the folders inside it, rather
    than every folder's `1.jpg` side by side.
  - The sort by date taken of a whole library reads `entries_taken`.
  - A sort by a site count puts the folders first, by name, then the files with the count, by it
    and by name where it is equal, then the files without it, by name, which stay last whichever
    the direction. It is made from the scope's order by name, which views often have already, and
    the files with the count, read in order of it through that count's own index
    (`entries_like_count` and so on). The index holds only the count and the entry's number, and
    files with equal counts take their order, and their kinds, from the order by name.
    - On a copy of a library of 1.9 million entries, sorting by the count in one query took 1.7 s
      with no counts, and 2.5 s with every file counted, as SQLite sorted every entry.
    - Made this way, it takes 8–14 ms with no counts and 0.22–0.37 s with every file counted, or
      0.53–0.91 s when the order by name has to be made too.
    - Indexes that held each file's name key and kind as well, in the order the sort reads them,
      took 0.20 s with every file counted, but were 454 MB in all against 125 MB: about 60 bytes
      a counted file and count, against about 17.
  - A descending view reverses each group of its ascending order.
  - The queries name their index, as with one library every index looks alike to SQLite, and it
    picks one that leaves everything to sort.
- **A folder's own entries are read through `entries_parent`.** The queries behind a folder's
  contents, its tile and its covers name that index too, and a folder's tree is the entries of
  each of its folders, found by path in `folders`. Left to choose, SQLite read the whole library
  through `entries_kind` to spare itself a sort of one folder's rows: a fifth of a second a query
  in a library of half a million entries, and seconds for the covers of a folder of folders. The
  reader answers in order, so every other read waited behind them, the rows of the view on screen
  among them.
- **The tree's folders are read folder by folder.** Folders alone make up the first group of
  `entries_parent`, so every folder of a library comes from the folders by key and each one's
  folders by name, with nothing to sort, and the subfolders of one folder through
  `entries_parent`.
- **Searches and filters apply to a cached order.** Each scope's order is read once per catalog
  change and shared by its views, which filter it to the kinds they show and to the entries each
  search and filter lets through, a set read from an index of its own (`entries_camera`,
  `entry_tags` and so on), rather than one query per combination, which SQLite plans badly.
- **Unsupported files are kept, and counted.** A file of a format the app cannot show is still an
  entry, of kind `file`, which no view shows. Each version counts those of its scope from the same
  order, whatever its search and filters, and the status bar shows how many there are, so a file
  the app cannot show is never there unnoticed. System files such as `.DS_Store`, links and
  repeated names are left out of the read, so they are not counted.
- **A folder's tile is kept on its row**: `has_entries`, `has_subfolders` and `covers`, the
  numbers of up to four entries, photos first, as JSON. See
  [Folders' tiles in the catalog](#folders-tiles-in-the-catalog).
- **The tree listing is stored**, as text in `tree_listings`, a row a library. See
  [The stored tree listing](#the-stored-tree-listing).
- **Views are made again as the catalog changes**, at most every half second, or twice as long as
  making one took, so a large one is not made over and over while the library is read; as photos'
  details come in, only views that read them are, and eight times as long apart.

#### Folders' tiles in the catalog

A tile keeps the covers' numbers rather than copies, so a read looks the covers up by key, with
their files as they are now. A folder with no photos or videos of its own borrows the
covers of its first folder by name that has any, own or borrowed. One function makes that choice,
and everything that needs it calls it.

The writer works out the tiles a write changes in the same transaction:

1. It starts from the folders an entry came to or left, and any folder listed or marked read,
   deepest first.
2. It passes covers up a folder at a time, stopping at the first whose covers stay as they were.
   A folder borrows only what its subfolders have stored, so a write never reads further down. It
   finds the first with any through `entries_folders_with_covers`, which holds only folders with
   covers, by name, so it reads one row however many folders it holds.
3. A cover whose file was replaced is the same entry, but its thumbnail changed, so it is passed
   up as a change too.
4. The writer then tells which folders' tiles changed, or that it marked read, as the tree shows
   that with the tile, which the tree reads again, as views do with their new versions. Apart from
   that it tells which folders it added folders to or removed them from.

The tree reads those folders again 64 at a time, one call after another, and shows them all in
one change once the last call answers. The reader answers one call at a time, so the window's
other reads get their turn between those calls. On a copy of a 43,000-folder catalog, the
longest tile read while every folder came in went from 30–34 ms to 7 ms. A call's time follows
the folders it returns, so reading the subfolders of one folder that holds 7,000 still takes
about 90 ms.

The library's own folder has no row in `entries`, as no folder holds it, so the library's row
keeps its tile in the same three columns. The writer works it out last, after the folders inside
it, by the same rule, and tells of the library's folder when its tile changed; every tree listing
carries it, so the tree's root row is read from the disk no more than any other folder's. Rows a
build before tiles wrote have `NULL` there and keep no tile: nothing fills them in, so such a
catalog is deleted and read again rather than kept.

#### The stored tree listing

Built from the folders' rows, the tree listing reads every folder and every cover's file, rows
spread through the whole of `entries`. That took four seconds from a cold disk for a library of
39,000 folders, with the window's reads waiting behind it; the stored row reads in milliseconds.

- A write that changes what it shows deletes it in the same transaction, so a stored tree listing
  is always the catalog's: a folder that comes or goes, one read to the end, or a tile that
  changes, which a cover's file rewritten or removed does too, as its size, time and inode name
  its thumbnail. Photos' details and a library read again as the catalog has it leave it.
- The writer makes it again once such writes stop for five seconds, and as the catalog opens
  without one, so the reader only reads it.
- As the app quits, each library worker has its writer make it at once, in the same wait of at
  most 2 s that the per-folder files get. A quit 1.6 s after a walk of 43,000 folders ended had
  lost it to the five seconds, so the next launch built it, 3 s from a cold disk, and the tree
  took 4.7 s to show rather than 1.2 s.
- The window asks the reader for the one kept, and without one the writer, which makes it from
  the folders' rows. The reader answers the window's reads one at a time, and a launch's first
  read of the library's folder waited behind making it, a third of a second for 44,000 folders
  even from a warm disk.
- Each is kept with a number for the shape of its text, as builds that share the index may send
  it otherwise; one in another shape is made again.

### The indexer

The indexer keeps the catalog true to the disk. It writes only what differs from what the catalog
holds, so reopening a library is a walk of looks at folders' times that writes almost nothing,
while its views already show it. Nothing inside a folder that cannot be read is tried, so an
offline share costs one failed read.

**Folder states.** What the indexer knows of each folder this session is one record per folder,
never per photo: its state, and the folder times and read time the catalog keeps. A folder is _to
check_, _to read_, _checked_ (its times held), _read_ (to the end this session) or _failed_. On a
library of 43,457 folders the records take 16.4 MB, about 380 bytes a folder. Each walk used to
hold a list of 15.6 MB of its own while it ran, so a launch's check and the filmstrip of the whole
library together held 31 MB.

**One walker.** Nothing walks the library's folders but one walker per library. Whatever needs
folders looked at marks them due, _to check_ or _to read_, and hands the walker a **lane** of
them. The walker takes the due folders in turn, shallowest first, 16 at a time through the
[scheduler](#disk-work), in the background, so the user's pause holds them. A folder another read
got to first, or that another lane holds too, is passed over without a call, so each is looked at
once. A folder a read finds is added to each lane it belongs in. There are two kinds of lane:

- **Front lanes**, taken first, newest first: the folders inside a deep view of a folder, and
  those inside a folder the watcher saw come or a refresh reads again.
  The folder the view opens on is read at once, as on show, apart from the walker, and its lane
  is the folders inside it that are due. A view that opens soon after the launch's check has
  looked at every folder has none, so it looks nothing up: before, opening the filmstrip of a
  library of 43,000 folders looked them all up again, and one opened during a full read looked up
  9,000 of them just before the full read read them. A folder found unchanged over 10 minutes
  before is due again for a view that opens: the watcher may not hear of what another computer
  changes on the share, and a view opened hours later would otherwise show it only at the next
  launch. The 10 minutes count from when the pass that checked the folder ended, and a folder a
  pass still under way checked counts as fresh: a check of every folder took 32 minutes on a slow
  share, and counted from each folder's own look, a filmstrip opened just after it began to look
  up 29,573 of them again. A folder a view's own lane checked counts from that look. A view's lane lists the catalog's folders in its
  scope as it begins, and once more as it runs dry, for folders the window's reads wrote meanwhile.
- **The library lane**: the pass over every folder under way, if any (see below).

A folder the window or a tile read already read this session is not read again. A folder found
unchanged this session is not looked at again by a walk, but the window still reads it when it
opens it, as a file rewritten in place moves no folder's times. No walk asks the catalog anything
per folder: asking for each skipped folder's subfolders came to 3,300 calls a second on the
window's side of the catalog as a walk skipped a library of 43,000 folders.

**Passes over every folder.** Each launch makes one pass over the whole library, so the catalog
catches up with what changed while the app was closed, folders gone included, and it stops as the
library closes. A pass reads the library's own folder in full first and alone, as on show, and
then hands the walker the rest as the library lane:

- A check marks every folder _to check_, so of the folders inside, only those that changed are
  read. A refresh, a full read and a folder the watcher saw come read every folder in full.
- A pass lists the catalog's folders, with their folder times, once as it starts, and once more
  each time its lane runs out, for folders the window's reads wrote meanwhile.
- What the user or the share asks for while a pass runs changes the pass under way rather than
  starting another: Read Library Again marks every folder to read, and the share's return marks
  every folder to check. A read under way of a folder marked again is shared but may miss what
  changed, so the folder is read once more.

#### Folder times

One `lstat` of each folder compares its modification and change times and its inode with its
**folder times**: those a read that got to the end with nothing failing found as it began, kept in
`indexed_folders`. An entry that comes, goes or is renamed moves its folder's times, and a tool
that sets them back still moves the change time. So a folder whose folder times are as kept holds
what the catalog has of it, and the walk takes its subfolders from the catalog. A folder the walk
finds that the catalog did not know has no folder times, so it is read without them being looked
for, as every folder is on an empty catalog.

On a share of 43,000 folders and 1.9 million files, that makes a launch's walk of an unchanged
library 43,000 `lstat` calls instead of a `realpath`, a `readdir` and a `stat` of every entry.

The walk gets each folder's folder times, and when its last read began (see
[Full reads](#full-reads)), with the list of folders it walks: one call to the catalog's writer, a
query of `folders` joined with `indexed_folders` that takes about 25 ms for 43,000 folders, and
about 55 ms with the trip to the writer and back. It then asks the catalog nothing more per
folder, but for the contents of each folder it reads, as asking for each folder's times took up
to 27,000 calls in 5 s from the window's side of the catalog. The list holds a few short fields
per folder of the scope, never per photo: about 6 MB for 44,000 folders, kept until the walk
ends. A folder whose read failed this session is read again rather than judged by the times
listed before it failed.

The folder's own row, which the read of its parent's contents writes, is no record of its folder
times: it can be written after the folder changed and before it is read.

Some cases:

- A folder never read, or whose last read failed or could not look at every entry, has no folder
  times and is read in full.
- An entry its folder's contents name but that `stat` finds nothing at (`ENOENT`) is listed
  without details and its failure told, but leaves the read complete. Over SMB on macOS, names
  that end in a dot or a space list but cannot be looked at, and an entry really gone since the
  read of its contents moved the folder's times after the folder times were taken.
- A folder with such a name cannot be looked at or read by its path at all, so it never has folder
  times. When its own `lstat` finds nothing there, it is left unread if its parent's folder times
  hold, as the parent then still lists it and a read could only fail again. Its parent is looked
  at after it, so one gone in between is read and found gone.

#### Full reads

A file rewritten in place moves neither time, so the catalog learns of it only as its folder is
read in full otherwise: by the window opening it, a refresh, the watcher, or a **full read**,
which reads every folder of the library in full, those read this session included.

- A launch's check is a full read instead when none ended in the last week, and **File › Read
  Library Again** starts one at once, from the main process, unless one this session began is
  under way.
- A full read notes when it began in `libraries.full_read_started_ms` before it reads any folder,
  and one that gets to the end with the library's own folder read notes when in
  `libraries.full_read_ms` and clears the start.
- One the library closes during leaves its start, and the next launch's check takes it up again:
  every folder is still walked, but one read to the end with nothing failing since it began, by
  the window, a check or the full read itself, is not read again. `indexed_folders.read_ms` notes
  when each folder's last such read began, beside its folder times; its subfolders come from the
  catalog. Noting it changes no row a view shows, so it makes no view again.
- A start over a week old is too stale to take up, so the read starts afresh.
- Read Library Again always starts afresh and reads every folder. A launch's check or a full read
  taken up again that is under way becomes the new read: the walker marks every folder to read
  and goes on, so only one pass walks the share at a time. Both would have left folders unread:
  the check those whose times didn't move, the taken-up read those read before this launch.
  Letting them run beside the new read cost the share their reads twice, and the status bar showed
  the larger walk's count, which fell from 43,431 to 17,050 as the check ended. With one walker,
  the count shown belongs to one pass and only goes up, from nothing as the full read begins, and
  a call waiting on the check settles once the new read has.

#### What the window sees of the indexer

A view opens on what the catalog has, never waiting for its folder, and gets a new version as rows
arrive: a folder read for the first time opens empty and fills in. The indexer remembers which
reads failed this session, which reads of a folder's state answer with, and tells the window of
each folder whose read failed, read it to the end for the first time, or found other subfolders.
Changes the watcher sees are written to the catalog in place, and a folder that comes, as one
moved in does, is read in full. A folder whose rows the catalog could not write is read again when
next asked for, rather than counted as read.

### When the share goes away

Nothing the catalog has of a folder is lost because the volume it is on went away, as a network
share does when its connection drops or the Mac sleeps. The worker's share check looks at the
library's folder, and, for one in `/Volumes` (or `/media`, `/run/media` and `/mnt` on Linux, or a
drive or share on Windows), at its volume's mount point and the folder holding that. It tells
whether the folder is:

- **online**;
- **offline**: the mount point is gone, is an empty folder on the disk holding it, as an unmounted
  volume leaves, or a look says the volume does not answer, as `ETIMEDOUT` and `EHOSTDOWN` do, or
  takes over five seconds;
- **gone**: its volume is there but the folder is not.

How reads use it:

- A read that would remove entries, as its contents name fewer than the catalog has, first looks
  again, after reading the contents, and removes nothing unless the volume is there; nor does a
  change the watcher saw that finds nothing at its path.
- A read that fails looks again too, and if the volume is offline fails with an error that says
  so, which has the [scheduler](#disk-work) hold it until the volume is back. The folder is not
  missing, keeps its folder times, and lists what the catalog has meanwhile.
- An entry listed but not looked at, as when the volume goes between a folder's contents and its
  entries' `stat`s, keeps the size and times the catalog has, and with them its details.

Without this, a volume that went during a walk took the details of the photos the walk had listed
but not yet looked at, a change seen just before it went removed its entry, and a library whose
folder was the mount point itself lost its whole catalog as the empty mount point was read.

### Renames and moves the app makes

A rename or move the app makes itself, in the window or as a move to the Trash rescues entries or
Undo puts them back, moves the catalog's rows with it once the disk's rename succeeds. It does not
remove them and read the folder again from the disk, which for a folder of 237,000 photos on a
share took minutes.

- The entry's row takes its new name and folder.
- The `folders` rows of it and of every folder inside it, and what `indexed_folders` keeps of
  them, take the new path and key in place, two statements each.
- The entries inside keep their numbers, so their details, tags, covers and views' orders need
  nothing, and their thumbnails, named by inode, are found again. Kept ratings move by path, as
  before.
- The tiles it left and came to are worked out again, the covers it gives its parent passed up as
  changed, as covers show their entries' IDs, and the tree reads again the subfolders of every
  folder moved, so the stored tree listing goes as for any write that changes the tree.
- No trigger is involved: those on `entries` fire as rows come and go or change kind, not as they
  are renamed.

The indexer keeps what it read this session under the new IDs, so a view of the moved folder's
tree reads nothing, and reads the moved folder itself again, to confirm; the folders inside keep
their folder times, so the next launch's walk reads none of them. The watcher's reports wait for
moves under way, then find the catalog as the disk is, and say nothing of them. A move the catalog
cannot make so, as when it still has something at the new path that has gone from the disk, or has
nothing at the old one, is described as any change on disk is instead, and what came is read in
full.

**A photo's sidecar goes with it.** Lightroom keeps a RAW photo's edits in an `.xmp` file beside
it, paired with the photo by name, so a photo moved alone would lose them. Every rename and move of
a photo takes its sidecar along, named after the photo in the style it had: `a.CR3` renamed to
`b.CR3` takes `a.xmp` to `b.xmp`, or `a.CR3.xmp` to `b.CR3.xmp`. The photo moves first and the
sidecar second, neither replacing another file. If the sidecar can't move, as when its new name is
taken, the photo goes back and the rename fails, naming the sidecar. A rename asks the catalog for
the sidecar and, if it knows of none, looks for the two names on the disk. A run to the Trash asks
only the catalog, as two more looks for each photo would add minutes to a large run on a share, so
a sidecar the catalog hasn't heard of yet stays behind.

The watcher's events are compared with what the catalog holds of each path, which leaves out
writes that changed nothing. The worker remembers only which files' contents the window was shown,
and as what, so a rewrite of one of those also reads its contents again.

### Pruning

As the index opens, libraries other than the one opening are dropped, those used longest ago
first, past five million entries in all; the one opening is never pruned.

## Ratings

An entry is rated from one to five stars, kept where it travels with the entry if it can be;
`@prism/shared` says which kinds can keep it in their file. Photos and videos keep theirs in their
files: a photo's goes through the library's [safe writer](#safe-writes-to-originals), and a
video's through the media package's `writeVideoRating`. A RAW photo's goes into its
[sidecar](#raw-photos-ratings).

A photo's rating is XMP's `xmp:Rating`. A write never rewrites the photo where it is, since a
power cut or a dropped share partway through could leave it cut short:

- **In place, where it fits.** `@prism/file-tags` works out how a JPEG's rating fits into the
  whitespace its XMP packet leaves for edits, which most apps and ExifTool leave, and the safe
  writer writes it, along with taking out a rating Windows wrote in EXIF, which keeps its length
  too. It changes only the bytes that differ, usually one, keeps the file's length, file ID, Finder
  tags and creation date, and moves its modified time forward. Everything is read and written
  through one open handle, and the bytes about to change are checked just before the write, so
  another writer's change is never written over and a file swapped in meanwhile is left whole: the
  edit is lost, never the photo. Two writers rating one photo at once change the same byte, which
  leaves one of the two ratings. The write returns the bytes it changed, for mirrors' patches.
- **Through a new file, otherwise.** Any other photo, and a JPEG with no XMP or no room left in it,
  gets a new file under a hidden name beside it. `@prism/file-tags` writes it, for every format of
  photo Prism shows: a copy of the photo byte for byte but for its metadata, with the rating in XMP
  and the ratings Windows writes in EXIF and XMP taken out, so no app finds an old one. For a photo
  laid out in a way it refuses, the package runs [ExifTool](https://exiftool.org), which comes with
  `exiftool-vendored`, to do the same. Either way the rating is read back, and the safe writer
  swaps the new file in. Before the swap it takes the photo's creation time and extended
  attributes, where Finder keeps its tags, through `@prism/fs-native`, so only its file ID differs;
  Linux can't set a creation time, so there a swapped photo has a new one. Both leave room in a
  JPEG's XMP, so its next rating is in place. Writing the new file of a 10 MB JPEG took about 3 ms
  with `@prism/file-tags` (a Mac's SSD, before the flush, load average 4 to 5). ExifTool takes about
  150 ms for even a small photo, most of it to start, as it runs anew for each new file: so few need
  it that a process kept running isn't worth it.

ExifTool is a Perl script, with a build of its own on Windows; both are unpacked from the app's
archive, and the main bundle leaves the package external so it finds them. A photo's rating is read
with the rest of its details: by exifr for JPEG, PNG and TIFF. For the formats exifr reads no XMP
from, such as HEIC, AVIF and WebP, `@prism/file-tags` reads it, and for a photo it
refuses, one of two ExifTool processes that keep running, as the background reads go through every
photo of a library.

A video's rating and keywords are read and written by `@prism/file-tags`, a package of plain
TypeScript that depends on nothing else in the repository, so it can be copied and reused as it
is; its README says what it writes where. It never uses ExifTool for them, which writes a whole video again
to change its tags, and copies it twice to keep it in place: a 1 GB MP4 took 4–6 s on a local
disk, and on a network share it would send four times the file across the network and need room
for a second copy. The package changes a few KB instead, rewriting tags at their own length or
appending them at the end of the file, and never moves the frames, which a video's index points at
by their place in the file. It writes what replaces a box or element before it turns the old one
into a `free` box or a `Void` element, so a write that stops partway leaves a video that plays.
Rating a 1 GB MP4 took 5–16 ms on a local disk and a 1 GB WebM 2–12 ms; an MP4's first rating may
copy its `moov` box, a few KB to a few MB, to the end of the file, once. A video it can't write
safely, such as one whose box sizes don't add up, fails as any failed write does: the stars revert
and the window says why.

- **MP4, MOV, M4V:** `xmp:Rating` in XMP, in a top-level `uuid` box or `moov/udta/XMP_`, and
  Windows' `WM/SharedUserRating` in the Xtra box, which Explorer shows as the video's stars.
  Rating takes out `MicrosoftPhoto:Rating`, ExifTool's `XMP-microsoft:RatingPercent`, which the
  marks a rating as a site's. Keywords are read from XMP's `dc:subject` and the
  Xtra box's `WM/Category`.
- **WebM:** the Matroska SimpleTags `RATING` and `RATING_SOURCE`, the mark of a site's rating,
  which rating takes out, in the Tag for the whole file. Keywords are read from the same Tag's
  `KEYWORDS`: one each if there are several, and a list split at commas if there is one.

A video's rating and keywords are its only details, read in the same background pass as photos';
see [Reading photos' details](#reading-photos-details). The rating goes into `entries.rating`,
cleared as the file changes like the details, so a rating another app saves is read again with the
file.

Folders have no file to keep a rating in, so the app keeps theirs itself, in `ratings.db` beside
the index, by absolute path. Until December 2026 it kept videos' ratings too; those rows count for
nothing now, as a video's rating comes only from its file. Unlike the index it is
the only copy of what it holds, so it is never started afresh: a file that cannot be opened, or
that a newer build migrated, leaves this session's ratings in memory. The catalog's reader and
writer each open it beside the index, and a catalog service joins the two: rows, folders' contents
and covers carry these ratings, and views filter and count by them. A rename in Prism moves the
ratings of what it renames, and everything inside a folder; a move in another app leaves them
behind.

Rating a photo or video writes its file, reads its details again and stores both, and notes the
rewrite as seen, so the watcher's report of it reads nothing again; its thumbnail, a video's made
from its opening frame, is copied to the new file's key, as its pixels are the same. The watcher can
see the new file before all that is done, so its report waits for a rating under way of the same
entry: told earlier, the window would ask for a thumbnail not copied yet, and show an icon in its
place. Ratings of the same entry wait for the one before. The window rates through the library's
`clientAction` with a fetcher per entry, which says why a rating did not take. It shows the chosen
stars at once as a [pending edit](#pending-edits), then as answered until what showed the entry is
read again.

A rating filter's values are defined once, in `@prism/shared`: `rating=min3` keeps three stars or
more, `rating=max2` two or fewer, leaving out what has no rating, and `rating=unrated` only that; of
several, an entry passes any. The views' filtering makes the set from every entry's stars, from
both places ratings are kept, so unrated is what neither rates. Unlike the other filters it keeps
folders. Its facets count what each value lets through, unrated folders included, and the search
field lists them under **At least** and **At most**, with **Unrated** apart.

### RAW photos' ratings

No byte of a camera's RAW file is ever changed. Its rating is kept as Lightroom keeps it, as
`xmp:Rating` in the `.xmp` sidecar beside it:

- **Writing:** `@prism/xmp-adjustments` changes only the characters of the rating, and reads the
  result back to check it, so every edit Lightroom made stays byte for byte. A sidecar it can't
  change safely, such as one that isn't valid XMP, is left alone and the rating fails with the
  reason. The safe writer swaps the new sidecar in, or adds one to a photo that has none.
- **A new sidecar's name:** `a.xmp` for `a.CR3`, as Lightroom names it, or `a.CR3.xmp` if `a.xmp`
  would belong to another photo, such as an `a.ARW` in the same folder.
- **Clearing:** takes the rating out of the sidecar, and makes none where there is none. A photo rated
  in the camera then shows that rating again.
- **After a write:** the catalog takes the sidecar in as written, with its size and time, so nothing
  reads it again. The watcher's report of it waits for that, as for a photo's own file.
- **On a host:** the operation log gets the sidecar's add or change, so mirrors copy it, and nothing
  for the RAW file. In Prism's Trash a RAW photo can't be rated, so such a note is set aside.

**Reading:** a photo's rating and keywords can be in its file, in its sidecar, or in both. The
sidecar's count for a RAW photo, and the file's own for any other, since those are where Prism and
other apps write them; either way the other fills in what the first doesn't say. Keywords come whole
from one of the two, never mixed. The details in the catalog keep what the file itself says apart, so
when a sidecar changes or goes, the photo isn't read again. They don't count as edits, so they change
no thumbnail.

### Safe writes to originals

Every write into a photo or video goes through one engine, the library's safe writer in
`disk/safe-write/`, which the share connection and Prism Host share. It has two paths, each a short
list of steps written out at the top of its module:

- **A change that keeps the file's length** is written in place, through one handle opened under
  the narrow write lock. The file's size and modified time, and the exact bytes about to change,
  are checked through that handle first; never a hash of the whole file, which would take seconds
  for a video. Then the new bytes are written and flushed, the modified time moves forward, and
  the bytes are read back.
- **A change that alters the length** is written as a new copy beside the file, under a hidden
  `.prism-new-…` name the library never lists, flushed and checked, taking the original's creation
  date and extended attributes (where Finder keeps its tags). Just before the rename, the file's
  size and modified time are checked again, and the swap is called off if anyone wrote it since it
  was read. The new copy is then atomically renamed over the original (`rename`), and any leftover
  temp file is removed if a step fails. A swap gives the file a new file ID, and the result says
  which, so whatever keeps files by ID can follow.

**The narrow write lock.** On Windows, `@prism/fs-native` opens the file sharing only reading
(`FILE_SHARE_READ`) for the length of one write, about 10 ms: others can read it but not write it,
and Windows first makes a Mac's SMB client send the writes it still holds in its cache. macOS and
Linux have no lock other writers must respect, so there the same call is a plain open. A write that
finds the file in use tries again 50 ms later, up to five times, and then says the file is busy;
it never drops a write quietly. Video tag writes, which append a new box and free the old one, run
under this lock too.

**Pacing and room.** Writes take turns at 20 a second, so a run of thousands never floods the
share's spinning disks: an in-place rating costs 3 or 4 small disk operations, and more on a
parity pool, so 20 a second is roughly one disk's worth. A new copy is refused while its disk
would be left with less than 1 GiB free beyond the copy; a change in place needs no room. Rating
5,000 JPEGs in place through the safe writer is paced at 20 writes a second, about 4 minutes for
5,000.

### Files added through a host

A photo or video added on a Mac through Prism Host travels to the primary host as an upload, and
the primary files it into the library when it applies the add's note. Only a primary takes
uploads, and only from an owner's or a member's device; a read-only host writes nothing into its
library, so it refuses them. The pieces live in `apps/prism-host/service/src/notes/uploads/`, each a short list of
steps written out at the top of its module.

**Staging.** An upload is named by its content hash (`sha256-4mib-blocks:<hex>`, the SHA-256 of the
SHA-256s of its 4 MiB pieces) and its size, not by the device or the add, so an upload cut off
midway carries on where it stopped, and two devices adding the same file send its bytes into one
upload rather than two. A device asks how much the host holds and sends the rest, saying where its
bytes start; bytes that don't start there are refused with the place to carry on from. The bytes go
into one file per upload in `.prism-uploads` at the library's root, on the library's own disk, so
filing it later is a rename, not a copy, and every connection and the indexer ignore the folder, as
they ignore the Trash. The hash is worked out as the bytes arrive, each write given to the hasher
only once it is in the file, and a request that fails is cut back to its last whole write, so a
resumed upload's hash carries on without a second read; after a restart, the hash of what arrived is
worked out again from the file once. A complete upload whose hash doesn't match is dropped; one that
matches is flushed and renamed complete. Requests for one upload take turns, an upload is refused
while the disk would be left with less than 1 GiB free beyond it (the safe writer's minimum), and an
hourly sweep, which also runs at start, removes partial uploads left a day and complete ones left a
week unfiled, as their devices still hold the files.

**The duplicate check.** Before filing, the primary looks for the same file in the library in
three steps, each run only on what the step before let through:

1. Its size, through the catalog's `entries_size` index: nearly every size is held by no file or
   one. Read a page of 256 at a time, as uncompressed scans of one size can share it by the
   thousand.
2. The first and last 64 KB of the upload against each such file's: two short reads each.
3. The full hash of each file whose ends matched, which reads the library's file whole. Nothing
   keeps it: ends that match nearly always mean the same photo, sent twice, so it is rarely read
   again.

If the library holds the file, the upload is dropped and the device told where the file already
is, and as which entry. Measured on synthetic data on a Mac's SSD, with a load average of 9 to 28
from other work: the size lookup takes 0.004 ms against an index of 1.85M files; comparing the ends
of an upload and one library file took 1–2 ms, and a full hash 2 ms for a 2.2 MB photo and 84 ms
for a 185 MB video. On the host's spinning disks the reads set the cost instead: about 20–25 ms of
seeks for the ends of each same-size file, and for a duplicate about 15 ms for a photo and 1.2 s for
a 185 MB video at 150 MB/s. The size index takes 24 MB for 1.85M files on the SSD, with no memory
beyond SQLite's page cache. On a copy of the installed app's catalog (1.89M entries, 900 MB) the
index added 26 MB and took 2.6 s to build, once, at a load average of about 4.

Files sharing one size cost one look at their ends each, and those reads aren't paced. On the
installed app's catalog a file shares its size with 2.2 files on average, and the most shared size
is held by 700 files. Filing one upload against 5,000 files of its size took 448 ms on a Mac's SSD
with the files in memory; on spinning disks that is about 10–20 ms of seeks a file, so about 7–14 s
for 700 and 50–100 s for 5,000, during which other filings wait.

**Filing.** The filer makes the add's folder if the library lacks it, moves the upload in under
its own name or the first free one like it (`IMG_0001 (2).jpg`, with names compared ignoring case
and Unicode form, and Prism's own folder names never taken) through `moveWithoutReplacing`, never
over another file, and flushes the folder, so a power cut can't undo the move. On Windows the
flush is `@prism/fs-native`'s `flushFolder`, as NTFS keeps renames in a log it writes out only
seconds later and Node can't flush a folder there. It then writes the new folders and file into the
catalog, and answers with the catalog's epoch and change number that hold it: the device's outbox
drops its own copy only once the file is in the library and its own copy of the catalog has caught
up to that change.

The move and the catalog write are two steps, and a host that stops between them would leave a
file the catalog, and so the duplicate check, doesn't know of, and the device would send it again
and have it filed twice. So the filer records each move in `host.db` before it starts, by the
upload's file ID, which a rename keeps, and deletes the record once the catalog holds the file.
Before each filing it finishes any record left behind: it looks for that file ID in the record's
folder, through one folder listing, and writes the file into the catalog if it is there. Adds are filed one at a time, so two of the same file can't both miss each
other, and at 10 a second, about half of one spinning disk.

### Edits applied by the primary

A Mac editing through Prism Host doesn't write into the photo. It sends a signed note (see
`@prism/sync`'s README), and the primary host applies it. Only a primary takes notes, and only
from an owner's or a member's device: a viewer's are refused, and a read-only host takes none. The
pieces live in `apps/prism-host/service/src/notes/`: receiving, applying, and the uploads above.

**Receiving.** A device sends its notes in order, up to 256 a request. Each is checked to be
signed, unchanged, by the sending device's own paired key, in a note format this host reads, and is
committed to `host.db`'s `notes` table before the device hears it was kept. Each device numbers its
notes 1, 2, 3… with no gaps, and the host keeps a device's highest applied number, so a note sent
again counts once, and a second note with a number already taken, as a copied device would send, is
refused.

**Applying.** The host applies each device's notes only in an unbroken run, one note at a time,
with devices taking turns. However many items a note moves or renames, it waits for no one's word,
as what it sends to the Trash stays in Prism's Trash and can be put back. A note is held only:

- while the library's folder can't be reached, or an add's upload hasn't arrived whole;
- after a turn failed in a way the host didn't expect, such as a stored note that no longer reads.
  Only that device is held, with the reason, which it shows, and the other devices' notes go on; the
  note is tried again at the next look.

A held note holds the device's later notes behind it, as notes apply in the order they were made.
Then the merge rules apply ([Concepts](concepts.md#prism-host-and-sync)): a file that no longer
matches what the note saw, by size and modified time, is set aside if it changed outside Prism,
and merged by clock if another note changed it; the later of two edits of one value wins.

An edit counts as made when its device's clock says, but never later than the host received it, so
the edits of a device whose clock is ahead count as made when they arrived, in the order the device
made them. A wrong clock then neither holds a device up nor beats every later edit until its time
comes.

A file that isn't at its path may have gone to Prism's Trash since the note was made, as when one
Mac trashes photos that another, offline, rated. A batch keeps each file at the path it had in the
library, so the host looks at that one path in each batch: 6 ms for a Trash of 1,000 batches, on a
Mac's SSD at a load average of 16, however many files they hold. The file must match what the note
saw, as outside the Trash. A rating is then written into it where it lies, so Put Back brings it
back with the edit, and is logged at its path in the Trash, where mirrors have it too. The edit's
clock and the file's state are kept at the path it goes back to. The note is set aside if no file
there matches or more than one does. A RAW photo's rating is set aside, as its sidecar would have to
be changed or added in the batch. A rename is also set aside, as Put Back goes by the names the
Trash recorded, and so are edits of a folder that is gone: a note tells a folder only by its path,
and a batch has a folder there too when only files inside it were trashed.

A Trash note's scope is planned again from the host's catalog, and the note is set aside if the plan
now sends other entries, or if a planned file changed since. The host has no views' thread, so the
plan is made on the catalog's writer thread, never its reader, which serves clients' reads such as
the change feed. Measured on a copy of the installed app's catalog (1.89M entries) at a load average
of about 4: a folder of 361 entries took 20 ms, and the whole library 15 s, during which 2,435 reads
on the reader took at most 0.5 ms (69 s and 6 ms at a load average of 11.5). Writes wait meanwhile;
on a host they are background work. A rename to a taken name takes the first free "name (2)", for
which a photo's sidecar has to find its own new name free too. The log gets the sidecar's move, or
its move to the Trash, as an entry of its own after the photo's.

Every write into an original goes through the safe writer ([Safe writes to originals](#safe-writes-to-originals)).
A note's row is marked just before its write starts; a note found marked after a crash may have
reached the library already, so a file that changed is taken as its own write rather than set
aside, a rename already made counts as done once the photo's sidecar is renamed too, and a Trash
run goes on with what it planned and is still there.

The note's result, its outcome and the host catalog's epoch and change number that hold it, is
kept in `note_results` in the same transaction that ends its turn and deletes it. Kept with it are
what the merge rules need later: the clock of the last note applied to each edited value
(`last_edits`), and how the last note left each file it wrote (`edited_files`), both moved along
when a note renames. These grow with what was ever edited, not with the library or the edits. A
device asks for its results after the last one it has, which tells the host to forget those, and
drops each note once its own catalog has caught up to the result's change point, as the outbox's
confirm and drop steps expect.

Measured on synthetic data on a Mac's SSD (December 2026, load average 2.5 to 9 from other work):
taking in 1,000 rating notes took 82 ms. Applying them took 106 s for photos with no room for a
rating in their XMP, each rewritten whole by ExifTool and swapped in (about 108 ms each), and
about 50 s for photos rated in place, 49 ms each, which is the safe writer's pace of 20 writes a
second; the host's own steps, the checks, catalog write and result, add under a millisecond a
note. `@prism/file-tags` has since taken over most such JPEGs; the 108 ms hasn't been measured
again. A Trash note of 500 photos took 221 ms, planning its scope again, checking it, moving the
photos into Prism's Trash and writing the catalog. On the host's spinning parity disks the writes
and moves cost more, while the pace keeps a run to about one disk's worth.

### The operation log

A primary logs every change it makes to its library's files, so a mirror can replay them in order
and stay an exact copy. The log lives in `host.db` on the host's SSD, in `@prism/sync`'s format:
a plain, numbered list of what changed, each entry kept as its exact JSON text. The pieces live in
`apps/prism-host/service/src/operations/`.

**The first primary record.** A host only logs once it holds a signed primary record naming it.
Making a host primary sends record number 1, signed by the owner's device that asks, naming the
library and this host's key. The host checks it and keeps it in `primary_records` in the same
transaction that makes it primary. Someone at the host can also make it the primary, in Prism
Host's own window. No owner's device takes part then, so the host signs the record itself. Being at
the host is enough there, as it already is for choosing who the owners are. Each entry carries the record's number and epoch, so a mirror
can tell which primary wrote it. Development builds could make a host primary before records
existed; a migration returns such a host to read-only, so an owner makes it primary again
with a record, and no primary ever changes files it can't log.

**Logging without reading files.** An entry says what happened to a file and what size and modified
time it had after, which is how Prism knows a version of a file everywhere else. It holds no hash of
the file's bytes, so logging a change reads nothing from the disk: each kind of note returns the
files it added, rewrote, moved or sent to the Trash, and the applier writes their entries straight
into the log, in the transaction that ends the note's turn. A crash keeps both or neither.

**Changed bytes.** When Prism edits a file in place, such as rating it, the entry also
names the byte ranges it wrote, at most 4,096 of them. A mirror that has the version from before
asks for only those bytes, so rating a 4 GB video sends a few KB. Any other change, such as one made
in another app, has a mirror copy the whole file again, however large it is.

**A Trash run cut short.** A Trash run moves its items one by one, so the library can go offline
partway. The note then waits, to run again on what is left, and what the run moved so far is
logged at once, in its own transaction. The next run moves only what is left, so each move is
logged once.

**Outside changes and quiet time.** Files added, changed or deleted on disk outside Prism (for
example copied in through Finder or edited in another app) are caught by the host's folder
watcher. Before updating the catalog for each watcher batch, a primary snapshots the affected
paths from the catalog (counting files inside any folder that disappeared while its rows still
exist), then compares against `describeChanges` — Prism's own edits have already updated the
catalog, so they produce no outside entries. Outside changes wait in a bounded quiet-time buffer
(10 s per path, capped at 10,000 buffered paths) that coalesces growing copies into a single
`add-file`, merges repeated writes, turns delete-and-recreate saves into one `change-file`, and
drops temp files created and removed within the window before logging the rest with
`source: 'outside'`. A primary that stops logs what still waits. Before it logs a change of its own,
it logs any that wait at the same path, above it or inside it, so the log says things in the order
they happened. A file that changes again after it was logged is logged again.

**Trimming.** The log keeps an entry while any paired mirror still needs it, but never past 90
days or 1 GB of entry text. Once an hour the primary walks the oldest entries 1,000 at a time and
drops each one that every mirror has confirmed, that is older than 90 days, or that leaves the log
over 1 GB. It reads only the sizes and times of the entries it looks at, and stops at the first
one it must keep. The log's head, in `operation_log_head`, holds the last sequence, the bytes
kept and the last entry's hash, so appending and trimming never count the table. The hash is only a
name: a signed primary record names the entry the next primary carries on from by it.

**Pulling.** A mirror asks for a page of entries after the last sequence it has (`POST
/api/v1/operations`): at most 1,000 entries and 4 MiB of text, and always at least one, so one large
entry never blocks the log. Asking after sequence N confirms N for that device, as note results do,
and trimming goes no lower than the lowest confirmation of a device that is still paired. A mirror
that asks after entries the log has already dropped hears `trimmed` with the oldest sequence kept,
and must catch up from a full copy instead. `GET /api/v1/operations/primary-records` lists the
signed records, so a mirror can check whose entries it is replaying. `POST /api/v1/operations/bytes`
streams one or more requested byte slices of a library file (for the bytes an edit changed, or a
whole or resumed file) in 8 MiB background scheduler chunks, paced to 20 MB/s while live clients
recently read the disks and unthrottled when idle. Any paired device may pull; a host that has no
log, such as a mirror, answers 409. A host that was the primary until an owner moved the role still
answers, so the next primary can finish.

Each chunk is a `mirror` job of the library's scheduler, one at a time. It waits while thumbnails,
conversions or details a device wants now are waiting or running, and pauses with the rest of the
background work and during a launch's check of every folder. A Mac showing a host's library lists
these jobs in its activity panel as the Mirrors row.

**Costs at scale.** An entry is about 300 bytes of text, so 1 GB holds about 3.5 million changes.
Logging takes 0.2–1.4 ms for one change, 9 ms for 500 and 112 ms for 10,000 (on a Mac's SSD,
December 2026, load average 7). A Trash run of 200,000 files, the most one note may hold, takes 2 s.
Moving or sending a folder to the Trash counts the files inside it on the catalog, with the
`folders_path` and `entries_name` indexes: on a read-only copy of the installed catalog (December
2026, load average 3.5), 136,000 files in 8,000 folders took 30 ms, and all 1.85 million files 2.9 s
from a cold cache. The disk's reads are only those the mirrors ask for: nothing without a mirror,
and a whole file for each mirror when another app changes it.

### Keeping a mirror up to date

A mirror is a host that keeps its own copy of the primary's library, one way: nothing that happens
in the copy goes back. The code is in the host's `mirror/` folder. Apart from that the host runs
the same library code on its copy as any read-only host, so it makes its own catalog and
thumbnails, and nothing of either is sent between hosts.

**Making a host a mirror.** In Library Hosts, an owner of both hosts picks where on the new mirror
its copy goes. Prism then opens a pairing window on the primary, for a viewer, and sends its code to
the new mirror with the primary's key, every address it knows the primary by, and a name for the
copy's folder. The host takes the first address where the primary's key answers, so a mirror at home
uses the local one and a mirror elsewhere the public one. It pairs there as any device does, checks
that the host is a primary, makes the folder, and opens its library again as a mirror's. A folder of
that name that already holds files is refused. Someone at the new mirror can do the same in Prism
Host's settings, by typing in the primary's address and a code from its pairing window. That host
doesn't know the primary's key beforehand, so it connects only to the address it was given, and the
code vouches for the key: pairing fails unless both hosts know the code and see the same key.

**Starting from a copy made by hand.** A mirror away from home would take weeks to download a large
library, so it can start from a copy that someone carried there on a disk. How to make one:

1. Do the copying on the host computers themselves, with Finder, Explorer or `robocopy /E`. Use a
   disk in the system's own format: NTFS between Windows computers, APFS between Macs. Other formats
   round files' times, and a disk used by both a Mac and Windows can change the spelling of names
   with accents and add hidden `._` files, which the mirror then takes for other files.
2. Copy the whole library folder to the disk. At the new mirror, copy it on to its own disk, or use
   the disk itself. If copying was cut off, the mirror downloads the rest.
3. If the copied folder has a hidden `.prism-mirror` folder, because it came from a mirror or from a
   primary that was one, delete that folder from the copy.
4. Make the host a mirror, pick the copied folder itself, and tick the box that says it is already a
   copy. Prism then says what will happen to it.
5. If the mirror stops before replacing many files, the copy probably lost its files' times. Don't
   allow the change, as those files would all be downloaded. Copy them again into the same folder, in
   a way that keeps the modified times. The mirror looks again within 6 hours, or when Prism Host
   starts again.

The host can't tell a copy from the library itself, or from any other folder, so it takes a folder
with files in it only if the request says that it is a copy the owner confirmed. It refuses one that
another host's mirror marked as its own. From there it is a mirror like any other: its first
comparison leaves alone the files that match, and what the primary lacks goes to the kept files, or
waits for an owner if there is much of it. The one difference is that this first comparison allows
a file of the right size to be up to 2 seconds off, as disks round times by up to that, and then
gives it the primary's exact time. An edit is missed only if it left the size as it was, came within 2 seconds of the one
before, and the file was copied between the two. Finding those would mean reading every file on both
hosts. An old primary's folder gets no such allowance, as it wrote its files itself.

A mirror's own disk has to keep times exactly, since it tells by them which files changed. So as a
host marks a folder as its mirror's, it gives the mark a time and reads it back, and refuses the
folder if the disk rounded it.

The mirror keeps the one address it paired at. When nothing answers there with the primary's key,
Library Hosts offers an owner to update it: Prism asks the primary for its public address, sends the
mirror every address it knows, and the mirror keeps the first that answers with the key it already
trusts, so this can never point it at another host. The Status tab of the mirror's own Prism Host
takes a new address too, under the same rule.

A mirror trusts the primary's signed records only if they are signed by an owner paired with the
mirror itself, so an owner must be paired with both hosts. The one exception is a first record that
the primary signed for itself: the mirror was given that primary's key by whoever made it a mirror,
and no record after the first is taken without an owner's signature. It then keeps the folder it was
given: choosing another library folder is refused.

Every 30 seconds the mirror connects to the primary and makes one check:

```mermaid
flowchart TD
  Start[Is the folder there, and this mirror's?] --> Records[Is this host the primary the owners signed?]
  Records -- never compared --> Compare[Compare with all the primary holds]
  Records --> Log[Apply the new log entries, in order]
  Compare --> Log
  Log -- the log isn't enough --> Compare
  Compare -- files still to copy --> Missing
  Log --> Expire[Delete kept files past their time]
  Expire --> Copy[Copy missing files until the next check is due]
  Log -- the change to the files --> Library[(The library's copy)]
  Log -- files still to copy --> Missing[(missing_files)]
  Missing --> Copy
  Copy --> Library
```

**Comparing with the primary.** The log starts when the host became the primary, so it doesn't name
the files that were there before. A new mirror first asks for every file and folder in the
primary's catalog, with photos' sidecars, up to 4,096 at a time, and puts those it lacks, or has at another size or modified
time, in `missing_files`. It then follows the log from where that was at the first page, which
covers what changed meanwhile; an entry the listing already showed is left alone. The primary keeps
the log from that point on, and answers only once it has checked its own folders since it started.
A mirror compares again when the primary has dropped entries it lacks, or moves a folder it never
had, and once a week, as changes made while the primary was off never reach its log. A comparison
that is cut off starts over.

Before that listing, the mirror walks its own copy and asks the primary, 1,000 paths at a time,
which are gone there. The primary looks in its catalog, and on its disk for what the catalog
doesn't have, such as files in Prism's Trash; while its disk is offline it doesn't answer. What is
gone goes to the kept files. So a file someone puts into a mirror's folder by hand is taken out
again. A comparison that would delete, or replace, more than 500 files stops for an owner like the
log does, before the first file goes. The two counts are confirmed separately, as an owner who
allows the deletes hasn't seen how many files would be replaced. The comparison also stops, with
nothing removed, when a folder the primary lacks can't be read, since nobody knows how many files
it holds. A comparison that stopped is tried again every 6 hours, in case the files are back.

**Moving the primary to a mirror.** An owner's device signs the next primary record, a `handover`
that names the mirror and the last log entry the mirror says it applied, once the mirror has every
file. The device has to be an owner of both hosts: the mirror takes the record only from an owner
paired with it, so Prism has the mirror check that first, and that it can reach the primary, before
anything stops. It then sends the record to the primary, which alone decides:

```mermaid
sequenceDiagram
  participant Owner as Owner's device
  participant Old as Old primary
  participant New as Mirror
  Owner->>New: How far are you?
  New-->>Owner: Every file, up to entry 1,204
  Owner->>Old: Signed record: the mirror is next, after entry 1,204
  Note over Old: Is 1,204 my last entry, with nothing waiting?<br/>Keep the record and stop writing for good
  New->>Old: Next check: any new records?
  Old-->>New: The record that names you
  Note over New: I have everything up to 1,204:<br/>become the primary, and log from 1,205
```

- The primary refuses while an edit, an upload or a change to log still waits, or if its last entry
  is a later one. Nothing changes then, and the owner tries again.
- Otherwise it keeps the record and becomes read-only in one transaction, with no wait between the
  checks and that, so no edit slips in. It never writes again, even after a restart.
- The mirror reads the record on its next check and becomes the primary in one transaction. Its log
  carries on from the old one's last entry, so other mirrors see one unbroken log. Prism has
  it look at once, and waits up to 30 seconds for it to take over.

So the two hosts never write at the same time, and nothing is left half done if the owner's device,
or either host, goes away in between: until the mirror is back, the library has no primary and takes
no edits. The old primary keeps its files and stays readable, but no longer changes. A file put into
its folder by hand in the last seconds, before its watcher reports it, isn't carried over.

**Moving a primary's library to another folder.** An owner can put the library on a new disk and
choose its folder there. It stays the same library, with the same ID, so its devices, mirrors and
primary records all carry on. But a mirror deletes what its primary no longer has, so a wrong
folder would cost the mirrors their good copies. A primary therefore takes a folder only if it is
the library's own, renamed or moved on its disk, or if it holds every file the catalog lists, with
the same size and modified time. Any other folder, such as an empty one or another library's, is
refused, and the reason names the first file that is missing. This holds with or without mirrors.

- The check lists each folder of the new place once and opens no file, so 40,000 folders cost
  40,000 listings. It holds one folder's files in memory at a time.
- No edit is applied while it runs, as it would only reach the folder the library leaves. Edits
  that arrive wait, and are applied in the new folder, or in the old one after a refusal. The
  library can be browsed throughout.
- After the switch the primary drops its log's entries and skips one number. Each mirror then hears
  `trimmed` at its next check and compares, instead of up to a week later, and the limit of 500
  files still applies.

A host that only shares a library takes any folder, as another library with a new ID.

**Following the new primary.** The other mirrors, and the old primary itself, follow the new primary
once an owner says so in Library Hosts, since each has to pair with it: Prism passes on a code from
the new primary's pairing window, as when it makes a mirror. A mirror's status names the key of the
host it copies, so Prism can tell which mirrors still copy another host than the primary.

- Another mirror carries on at the entry it was at. If the new primary's log starts later than that,
  it compares the two instead.
- The old primary becomes a mirror in the folder it has, after an owner types its name to confirm.
  The host first checks that the library's own disk is there, marks the folder, and drops its log, as only a primary gives one out;
  a mirror that still lacked some of it compares instead. The old primary then compares like a new mirror, so files only it has go to the kept files, and more than 500 of
  them wait for an owner. That covers what was in Prism's Trash before the new primary got its first
  copy, since a first copy leaves the Trash out.

Neither changes a file until the owners' signed records name the new primary. Once the old primary
is a mirror with every file, the primary can move back to it the same way.

**A copy opened directly is read-only.** A Mac can also have the library's folder open as a plain
folder, usually over a network share, and that way knows nothing of hosts. Once another host is the
primary, its edits there would never reach the library. So whenever a host opens its library, it
leaves the copy note in the folder if it is a mirror or a primary that was replaced, and takes the
note out if it is the primary. A host that only shares a library writes nothing. Prism takes no
edits in a folder that holds the note:

- It looks for the note after each of its checks that the folder is there, every 3 seconds, which
  costs one more file lookup. The window then grays its editing out, or brings it back, within
  seconds, and the sidebar's Read-only badge says why when pointed at.
- The worker looks again before each edit, and refuses it if the note is there, so none slips in
  before the window has heard.

Only Prism heeds the note. The host never locks the folder or changes the share, so other programs
can still write there. Prism looks only in the folder that was opened, so a folder inside the copy,
or one that holds it, still takes edits.

**Replacing a primary that is gone.** When the primary is broken or lost, an owner can still make a
mirror the primary from its settings in Library Hosts. What the mirror never got is then lost with
the old primary, so the dialog says when the mirror last had every change, how many files it knows
it lacks, and names a few. The owner types the old primary's name to confirm. Prism refuses while
the old primary still answers this Mac, and the mirror refuses unless its own last check couldn't
reach it, as the primary can be moved then with nothing lost.

```mermaid
sequenceDiagram
  participant Owner as Owner's device
  participant New as Mirror
  participant Old as Old primary, gone
  Owner->>New: How far are you?
  New-->>Owner: Up to entry 1,204, lacking 3 files
  Owner->>New: Signed record: you replace the primary, after entry 1,204
  Note over New: Become the primary, and log from 1,205 in a new epoch
  loop Every 30 seconds, until it hears
    New->>Old: The owners' signed records
  end
  Note over Old: Back again: the records name another host,<br/>so stop writing
```

- The record is an `emergency-promotion`, which raises the log's epoch: the old primary may have
  logged entries past 1,204 that the new one never saw, so the same numbers can mean other changes.
- Nobody can tell the old primary while it is gone, so it still takes itself for the primary when it
  is back. The new primary keeps trying to reach it, and the old one stops as soon as it reads the
  records, which it believes because an owner signed them. Until then, usually under a minute, it
  would take edits, which stay on it.
- Each try starts with the address the new primary used to copy from. The old computer may have been
  given another one while it was off, so the new primary also listens for hosts that announce
  themselves on the local network (mDNS), and tries the one that announces the old primary's key. It
  sends the records only once the host there has proved it holds that key.
- An old primary that comes back at another address isn't told while the new one can't hear it
  announce itself: when it is in another home or on another part of the network, when its announcing
  is switched off, or when either host can't use mDNS, as in a Docker container without the host's
  network. It then goes on taking edits until it is back at the address the new primary knows, or on
  its local network.
- Its files stay as they are, for an owner to copy what's missing from. It can then become a mirror,
  as after a move.
- Another mirror that got further than the new primary holds entries the new log lacks. Once an
  owner has it follow the new primary, it compares the two, so what only it has goes to its kept
  files, and more than 500 of those wait for an owner.

**Two steps.** Applying an entry makes its moves and deletes in the copy at once, but only notes a
new or changed file in `missing_files`. Copying it comes after, so a 4 GB video never holds up the
changes behind it. A missing file that the log moves or deletes moves or goes in the table too. That
is also how a file is found again when it changed before the mirror got to it: the primary answers
that it no longer has that version, the file stays on the list, and a later entry corrects it. The
newest entries' files are copied first, and those of one entry folder by folder.

**Copying a file.** Files come one at a time into `.prism-mirror/incoming`, and are moved into place
once they have the length the log gives, so the library never holds half a file. A download that was
cut off carries on where it stopped, unless Prism Host was started again since: a power cut can
leave a file with its length but not its bytes. A file that can't be copied stays on the list and
the rest go on. A small change, such as a rating, is written straight into the copy when that is
exactly the version from before the change and at most 16 MiB is written; otherwise the file is
copied whole.

**Stopping in between.** An entry is recorded as applied, with its change to `missing_files`, in one
transaction after its change to the files. After a crash the entry is applied again, which leaves
alone what is already done.

**Kept files.** What a mirror replaces or deletes goes into `.prism-mirror/kept`, in a folder for
the day, for 30 days unless an owner chooses 7, 90 or 365 in Library Hosts. A mirror always keeps
them for some time, as it may be the only copy left. A small change written into the copy keeps only
the bytes it replaced. Days that are over are deleted only after a check that followed the log to
its end, so while a mass delete waits for an owner the good copies stay. Low disk space stops the
copying, never the log, and never deletes kept files early. A mirror that becomes the primary keeps
no new ones, and looks once an hour for days that are over until none are left.

**In order, or compare.** The next entry must have the number right after the last one the mirror
applied. For anything else, such as an entry that was dropped, one that can't be read as an entry,
or a log that ends before the mirror's last entry, the mirror compares itself with the primary,
which puts right whatever the log can't. It then follows the log from where that was. One case shows
no gap: a primary whose own database came back from an old backup, and that has since logged past
the mirror's number. The weekly comparison finds what the mirror missed then.

**When it stops.** A mirror stops at the first entry it can't apply safely, and says why: a mass
change an owner has to confirm, a host that is no longer the primary, or an entry of a format this
version of Prism Host can't read. The reason goes to the host's log, and an owner's device can ask
for it with the number of files still missing, as can Prism Host's own window, which can also let a
mass change go on. Nothing about the stop is stored. Each check meets the same entry again, and goes
on once the cause is gone; only an owner's go-ahead for a mass change is saved. A mirror takes only
an empty folder on the host's own disks, a copy an owner confirmed, or the old primary's own
library, and marks it as its own. Before it records anything it looks for that mark, since the empty
folder an unplugged disk can leave would make every delete look done.

**Costs at scale.** With 2 million files missing, `missing_files` is about 415 MB, and shrinks as
they are copied. Finding the next file takes under 0.1 ms, and moving a folder of 200,000 missing
files 0.5 s (measured on made-up rows, December 2026, load average 5.7). Counting them takes 22 ms
(load average 4.1), and is done only when an owner asks how the mirror is doing. A comparison costs
the primary 14 ms for each 1,000 paths and 2 ms for each page of its listing: on a copy of a catalog
of 1.9 million files in 44,000 folders, about 26 s and 1 s in all (load average 4.3). Only one
download, and at most 16 MiB of a small change, is ever under way.

### A Mac sending its edits

On the Mac, a library opened from a host is edited through its outbox, never its files. The host
worker answers the window's edits by storing signed notes, and its outbox sync sends them to the
primary in the background. The pieces live in `apps/prism/main/src/photos/host-worker/`.

**Who may edit.** A library opens editable only if this Mac is an owner or a member of the host,
and the host was the library's primary when the Mac last reached it. A host starts out only
sharing its library; an owner makes it the primary from that host's settings in Library Hosts, or
someone at the host does in Prism Host's settings, once, while it isn't a primary or a mirror, and
the host opens its library again as a primary's, which takes notes and uploads. An owner can later
move the primary to a mirror from the mirror's settings in Library Hosts. Main remembers both roles,
the Mac's and the host's, on the saved host, from pairing, from the host's status and from each
connection the worker makes, so the library opens at once with the right rights, without asking the
network. Otherwise the window grays out its editing, and the Read-only badge says why.

Both roles can change while a library is open: an owner moves the primary, or makes a viewer a
member. The host then sends the library's status to every connected Mac, and each Mac's host worker
asks for the host's capabilities, which name the host's role and that of the device asking. An older
host leaves out the device's role, and the Mac keeps the one it knows. The worker refuses edits by
the roles it heard last, and sends the window the reason with its activity, which grays editing out
or turns it on at once. A folder that is only a copy of a library is read-only through the same
field of the activity.

**Edits become notes.** A rating, a rename or a run to the Trash becomes one note, naming the file
or folder where this Mac shows it, with the size and modified time its catalog has. A Trash run is
one note for its whole scope, listing every entry its plan moves, as the view's plan showed them,
and a hash of their paths; the primary plans it again and sets it aside if the plan changed. A
rename keeps the entry's ID until the catalog catches up, so the window has no folders to patch.
Undoing a run, Put Back and Prism's Trash of a host library aren't offered from the Mac yet, and
deleting for good is never a note.

**Added photos.** Adding a photo copies it beside the catalog, into a folder of its own, hashing it
as the bytes go by, so it is read once and the source, such as a camera's card, can go at once.
Its add note and its row in the outbox go in together, and it shows at once where it will go.

**Sending.** Whenever a note goes in, the host comes back, or a timer fires while notes wait, the
outbox sync makes one exchange: it sends the notes this connection hasn't sent yet, in order, and
stops at a refused one; it asks for the results after those the outbox holds and records them; and
it uploads the added files the primary hasn't filed, oldest first, 8 MB a request, each from where
the host's copy ends, so a cut-off upload resumes. It looks again after a second while the host is
applying or waiting for an upload, and after 15 s while notes wait for something slower, such as the
library's folder to be back. While the host can't be reached it waits for the worker's reconnect,
with no timer of its own. These steps are `@prism/sync`'s client functions, which the host's tests
run against a real primary.

**Results.** A result confirms its note, which keeps showing until this Mac's catalog has caught
up to the result's change point. A set-aside note is kept in the outbox's `set_aside_notes`, to
show the user until they dismiss it; an add set aside stops showing at once. Once the catalog
holds a filed add, its copy is deleted, and only ever from the added-files folder, unless its
folder is pinned and the catalog lists the file where it was added, at the same size: then the copy
is moved in among the [pinned originals](#pinned-originals) rather than downloaded again.

**What waits** shows in the activity panel: edits and added photos still waiting, their bytes, edits
set aside, and why the next edit waits (the host offline, applying, an upload, the library offline,
or a refusal). It is counted from the outbox, a handful of rows, never per entry of the library.

**In the window.** A host library's right-click menu offers only Rename…, and only while the library
is editable, as its files are on another machine. The toolbar of an editable host library has an Add
Photos button, which asks main to show its open dialog and hand the picked files to the worker;
files that aren't photos or videos are left out and named. The activity panel offers the set-aside
edits, read from the outbox through the worker, to read and dismiss.

### Viewing from a mirror while a host is offline

A library opened from a host keeps showing this Mac's copy of the host's catalog when the host goes
away. What that lacks is the thumbnails not cached yet and the originals. Those come from another
host this Mac is paired with that has the same library, such as a mirror, until the library's own
host is back. Nothing else changes in the window: no other catalog is downloaded, and edits still
wait in the outbox for the primary, as no edit ever goes to a mirror.

- **When.** The host worker tries the other hosts, one after another, once the connection to the
  library's own host is lost or can't be made, and every 30 s until one answers. A host that lost
  power never closes its connection, so each connection is checked with a ping every 10 s and closed
  when nothing at all has come back by the next one. Main tells the worker which other hosts there
  are as the library opens, so a mirror paired later is used from the next time.
- **Finding a file there.** Each host numbers its own catalog, so the worker first asks the other
  host for its numbers of the files on screen, by their paths. It uses a file only if its size and
  modified time are what this Mac's catalog lists, within 2 ms, so a mirror that is behind never
  gives a changed photo its old thumbnail.
- **Originals.** Main streams originals over its own connections, and asks the worker which host to
  use for each. If that host turns out to be gone, it asks once more before it gives up. A pinned
  copy that is up to date still comes first.

The activity panel names the host that stands in. It doesn't do so when the library's own host can be
reached but its library's disk is offline.

### Pinned originals

A library opened from a host streams each original from the host as it opens. The user can _pin_
a folder, or the whole library, so this Mac keeps a read-only copy of its originals, which open
when no host can be reached. The host worker does the work, in its `pinned-originals/` folder.

**Where they live.** The pinned folders and how far their copies got are a small JSON file beside
the library's catalog, and the copies sit in a folder beside it that mirrors the library's paths. There is no table of
copies: the files are the record. A copy is up to date when its size matches the catalog's row
and its modified time is within 2 ms, as the host sets each download's time to the original's.
Only photos and videos are kept. Two names that differ only in case or Unicode form would land on
one file on the Mac's disk, so neither is kept.

**Bringing them up to date.** A pass counts what the pinned folders hold and what this Mac
already has, deleting copies of what is gone, and then downloads the rest, 4 at a time, each to a
partial file that is renamed into place once its size checks out. The download asks the host for
the size and time the catalog has, so a file changed since is refused rather than saved under the
wrong time.

The count looks only at the folders that may have changed, so a catch-up of a few photos reads a
few folders, not 40,000, on a pin of the whole library:

- the folders inside the pins whose photos changed since the last count, which the catalog finds
  through its change index;
- the folders that photos or subfolders left, removed or moved away. The catalog no longer says
  where those were, so each catch-up names them, by their paths before it.

Every other folder counted as exactly the copies it holds, except the ones with downloads still to
do, whose counts are kept. So the totals are known without reading those folders, and the
download step reads only the folders with downloads still to do, stopping once downloads stop. A
folder whose files no longer match its kept counts is counted again at once. A folder renamed on
the host has its copies moved along to the new name, rather than downloaded again.

The counts and the change number the count reached are saved with the pins once the count is
done, so a launch picks up from there. While a count is under way nothing is saved, as an
interrupted one leaves some folders counted and some not. A full count, reading every pinned
folder and listing every copy, runs only when that progress can't be trusted: on the first
launch, after a crash or a stop while counting, after a pin change or a snapshot, and when a
pinned folder was renamed or removed on the host. On a library of 1.8M photos and videos in
41,000 folders, a full count took about 6.6 s with a copy of each on the Mac's disk or with none,
most of it catalog reads.

**How disk use is bounded.** The copies are never more than what the pinned folders hold, as
counted before any download, and unpinning a folder deletes its copies. Downloads stop while
another one would leave under 10 GiB free on the Mac's disk, and while no host can be reached.
Either way the pass waits and tries again after 5 minutes, or as soon as the host comes back.
Files the host couldn't send, such as one changed since the catalog caught up, are tried again
once the catalog next catches up, which brings the change. Pausing background work stops a pass.

**Serving.** For a pinned photo, `media://original/` serves an up-to-date copy at once, without
asking the host. A copy that is out of date is kept until a new one replaces it, and is served
only when the host can't be reached, so a photo changed on the host still opens offline. Copies
of photos that need converting are converted by the host worker, as a folder library's worker
converts its own.
Mirror hosts confirming they hold a file's hash, which would let this Mac drop a copy it added,
waits for the mirrors themselves.

**In the window.** The toolbar of a host library, editable or not, has a pin toggle for the
folder shown; inside a pinned folder it shows pressed and can't be clicked. The activity panel's
"Originals on this Mac" row shows how much of what the pins hold is here, in bytes and files, and
whether it is counting, downloading or waiting, and why. It comes from one counts object the
worker keeps, never per entry.

## Moving to the Trash

What a search or filter finds in a folder can be moved to the Trash at once, as deep as the
gallery looks ([Depth](#depth)): with subfolders included, everything inside the folder at every
depth; with this folder only, what is directly in it. What matches is what a view of everything
inside the folder, folders included, shows with the same search and filters. So matching follows
the views' own filtering rather than rules of its own: a rating or a search can match a folder,
and camera, lens, tag and format filters match none. The catalog turns that view into a plan, from
every entry inside the folder and both places ratings are kept.

Decided 2026-12-01: the plan follows the gallery's depth. The view it is made from stays deep
either way, as whether a rated photo inside a matching folder is a conflict depends on whether it
matches on its own. The depth goes with the plan's choices instead, so a run plans again as far as
the sheet showed. A plan of the folder itself leaves the folders directly in it that do not match
as they are, matches inside and all; one that matches goes whole, as in a deep plan. Folders match
by their own rating and name at either depth, though a deep grid shows no folders: rating a folder
is how one goes whole.

### The plan

A plan is a list of decisions, a row each, grouped by folder. Each row says why it is there and
offers its decisions: keep or trash, a matching folder also **only the matches** (judge what is
inside it on its own), and a conflict also **rescue** (move it up out of the matching folder, so
that folder can still go). The window sends back a default per reason and the rows decided by
hand, and the catalog plans again. The rules are a pure function of the tree, kept apart from
the code that reads the catalog:

- **A matching folder goes with everything inside it**, unrated or not, except its
  **conflicts**: entries inside that are rated but would not match on their own, such as a 4-star
  photo inside a 1-star folder. Each is a row of its own, kept by default. A folder kept as a
  conflict keeps everything inside it, and what inside it matches on its own is a row too, also
  kept by default.
- **A folder everything inside is leaving goes too**, from the deepest up, unless it is rated,
  which says to keep it. Kept, only the folder stays; its contents still go. Photos' `.xmp`
  sidecars aren't entries, so a plan doesn't name them: a run moves each with its photo. Other
  sidecars (`.aae`) and AppleDouble files go, or move, with what they belong to, and an AppleDouble file of
  nothing goes with its folder. Any other file, such as a RAW file, is a row that keeps its folder
  unless trashed.
- **A match kept keeps everything it stands for.**

A plan holds the entries to move out first, then the entries to trash, none inside another.

### Running a plan

Running a plan is the worker's job.

1. It plans again for the version the sheet showed, and refuses if the catalog has moved on since,
   so what runs is what was reviewed.
2. Rescues go first, renamed into their new folder with their kept ratings. One that fails stops
   the run before anything goes, as the folder it was rescued from would take it along.
3. Then each target goes to the system's Trash through `@prism/trash`, which says where it landed,
   and the worker tells the window how far it has got.

Entries gone since the plan are left out; any other failure stops the run where it is, and the
result says what was done. Kept ratings stay at the paths trashed, so they reconnect when the
entries come back.

The worker keeps the last few runs, and Undo puts one back: the trashed entries first, then the
rescued ones into them, each beside whatever took its place meanwhile under a restored name, as
`photo (restored).jpg`. The views follow through the watcher, as for any change on disk.

### Prism's Trash

A network share has no Trash of its own, so a run of a folder on one goes to Prism's Trash
instead: a hidden `.prism-trash` folder at the top of the share, its mount point or UNC share,
with a batch for each run named by when it began, such as `2026-11-12T14-03-22Z`. Items move into
it by renames on their own volume, so even thousands go at once, each at its path from the top,
and the batch's `manifest.json` records where each came from. The manifest also records what the
run was of: its folder, from the top, and the search and filters that filtered it.

- The manifest is written after every 100 items or each second, whichever comes first, and when
  the run ends, and each folder in the batch is made once: writing the whole growing list after
  every item cost a run of 10k items 10k writes to the share.
- As the app quits, the main process asks each worker to save its runs' manifests in the same wait
  of at most 2 seconds that the per-folder files get, and stops the workers after it; a run saves
  each item from then on, until the worker stops.
- A run stopped between writes anyway, as by a crash or a worker that didn't answer in time,
  leaves files the manifest doesn't list, and Put Back finds those by their place in the batch,
  which mirrors where they were.
- A photo's sidecar goes into the batch beside it, and its item in the manifest names it, in both
  versions of the manifest, so Undo and Put Back restore the two together. If either's place was
  taken, both come back under the restored name, as `photo (restored).jpg` and
  `photo (restored).xmp`. Older builds ignore that field: they find the sidecar as a file the
  manifest doesn't list, and put it back on its own.
- Undo renames them back, and takes the batch away once nothing is left in it, and the Trash once
  it holds no batch.
- `.prism-trash` is an ignored name, so no folder's contents, view or count shows it, and the
  watcher ignores anything inside it.
- A batch is made by creating its folder, which fails if the name is taken, so two runs never
  share one.
- An item named `manifest.json` at the Trash's top never goes in, as the batch's manifest would
  be saved over it; the run stops there and says so.

#### Where Prism's Trash is

Where a run goes depends on how the library is opened, and nothing else:

| Library                                              | Its Trash                                      |
| ---------------------------------------------------- | ---------------------------------------------- |
| Served by Prism Host                                 | Prism's Trash inside the library's root folder |
| On a share or disk with a library ID file            | Prism's Trash inside the library's root folder |
| On a network share with no library ID file           | Prism's Trash at the top of the share          |
| On this computer's own disks with no library ID file | The system's Trash                             |

A host never uses the Recycle Bin, which purges large videos at once, or a Docker container's
missing Trash. Inside the library, a batch holds its items at their entry IDs, which are the
same on every connection, so the host and the share connection see the same Trash, and moves into and out of it
stay renames that later phases can send to mirrors as Trash and Put Back. With no library ID
file, the share connection keeps its Trash where it always has, and writes nothing new to the
library. If the ID file can't be looked at, as when the share is offline, no run goes anywhere:
a missing answer is not a missing file.

A batch's manifest comes in two versions, both read by every build from this one on:

- **Version 1**, at the top of a share, as Prism always wrote it there: full paths as the
  connection that trashed them named them, and places in the batch with that system's separators.
  Older builds read it, so the share connection keeps writing it there.
- **Version 2**, in the library's own Trash: library paths only, with `/` between folders, for
  where each item was and its place in the batch, and no full paths. Each connection puts an item
  back under its own path to the library's root, so a batch a Windows host made comes back right
  on a Mac over the share, and the other way round. Paths are checked as `@prism/sync`'s library
  paths, so one that leads outside the library is refused. Names keep their exact characters and
  are never normalized, as the plan's notes do: a normalized name is only for matching, and could
  name another file on a disk that tells the two forms apart. A name with a backslash, which only
  a Mac or Linux disk can hold and a library path can't tell from a separator, never goes into the
  library's Trash. A version 2 manifest also carries an empty `items` list: older builds read
  `items` without checking the version, and with none listed they find each item by its place in
  the batch, which in the library's Trash is right, instead of taking a library path for a full one.

#### Moving the share's Trash into the library, once

When a share connection opens a library with an ID file below the share's top, its worker starts
one background job on the library's scheduler that moves the older batches at the share's top
into the library's Trash. It shows as a folder job in the activity panel, and takes a few calls
a batch whatever the batch holds, as one rename moves all of its items: the batch keeps the
library's items in a folder of its own, at their path from the share's top, and that folder is
what moves. A batch holding anything from outside the library, or a `manifest.json` from the
library's top folder where its new manifest would go, stays where it is. Each batch moves in
four steps, each leaving a state the next try finishes from:

1. Its manifest at the share's top is saved listing every item, including any a stopped run left
   unlisted, and marked as moving.
2. The new manifest, version 2, listing the items by library path, is saved inside the library's folder of the
   batch, and the move waits until the disk holds it, so the batch is whole the moment it appears
   in the library's Trash, even after a power cut.
3. That folder is renamed into the library's Trash under the batch's name, or `-2`, `-3`, … if a
   batch there has it, never over another.
4. What is left at the share's top, the old manifest and empty folders, is removed, and the
   share's Trash too once it is empty.

A crash or a quit between steps is finished at the next launch. If the share goes offline
part-way, the scheduler holds the job and runs it again once the share is back. Put Back works
for a batch before it moves and after, and for the batches made in the library's Trash since.

### Deleting for good

Where Prism can't keep its Trash either, as on a read-only share or one it can't write to the top
of, a run deletes for good. That is settled before anything offers the run. The worker says where
runs go: the system's Trash, Prism's Trash, or deleted for good, with the share's name and why it
can't keep a Trash. It checks it can write in `.prism-trash` or make it. The window asks it before
the toolbar names the button and before the sheet shows.

Deleting for good then says so on the toolbar's icon, with a warning, in the sheet's title and the
line under it, and on a red confirm button that waits for **I understand these can't be
recovered**. The run is sent with the destination the person saw, and the worker refuses it if
that is no longer where it would go, so it never deletes for good unasked, nor falls back to it
partway. It deletes without crossing onto another volume, and keeps no run to undo, rescues
included. Neither Prism's Trash nor deleting for good takes an entry on another volume than the
folder, such as a share mounted inside it: a run with one stops before anything moves.

### Prism's Trash in the window

What is in Prism's Trash shows in the window as **Prism's Trash**, below the folder tree once it
holds a batch, and opens a page of its own, `/library/trash`. The worker lists the batches from
their manifests, newest first, and counts what each holds at every depth only when its row asks.

- **Put Back** renames a batch's items back where the manifest says they came from, and any files
  it doesn't list by their place in the batch, under Undo's restored names where a place is taken.
- **Delete Permanently** and **Empty Trash** delete a batch, or the whole Trash, for good, after a
  confirmation with a red button.

The worker only touches batches by their names inside the share's own Trash, and forgets the runs
whose batches are gone, so Undo can't reach for them. The watcher ignores the Trash, so the window
reads it again itself after every run, Undo and action on it. These go through the library's
action like ratings, so nothing else reloads.

### The Trash sheet

In the window, the toolbar offers **Move matches to Trash** while a search or filter applies to the
view, and `trash` in the URL opens the sheet, so Back closes it. The sheet opens its own view of
everything inside the folder, and its worker reads every photo's details at full speed, since
conflicts depend on the ratings of photos that do not match; until they are read, it says so.

The decisions are the sheet's state: each change asks the worker for a new plan, and the last one
shows until it comes. What the sheet shows of the rows, by tab, chips and text, and which rows are
selected, never changes what is decided, only what one click or key (K, O, R, T) decides at once.
The sheet's chips are the toolbar's, so plan entries carry the camera, lens and tags they filter
by.

The sheet shows the plan two ways. **Decide** is the rows. **Files** lists every entry that would
go, one by one at every depth, and what moves out instead: the plan's targets with everything
inside the folders among them, sidecars named by their photo. It is asked for only while it shows,
as a large plan lists thousands. The info button replaces both with an explanation of the rules,
told with the plan's own counts and examples.

The sheet's confirm button waits for a plan of every rating, made of the choices as they are, then
submits it to the library's action, which runs it in the worker through the session's runs. The
button shows how far the run has got, from the worker's progress, which the runs hear only while
one is under way.

Once it has run, the sheet closes, and a toast in the library's layout says what it did, with
Undo, for twenty seconds, held while the pointer or focus rests on it. What Undo put back then
shows as a toast of its own, counted as the run was if everything came back. The runs keep the last
one undoable after its toast goes, so ⌘Z (outside text fields, where the Edit menu undoes typing)
puts it back too, once. A run that could not start, as when the folder changed since, says why in
the sheet instead. Rating, running and undoing need only the session, so none of them reloads a
route.

A modal `<dialog>` sits in the top layer and leaves the page outside it inert, so a pop-up opened
in the body shows behind it. The design system's dialog provides its element as the layer pop-ups
open in, and pop-ups inside it, such as the search field's list, open there.

## Showing photos on a Frame TV

Main can show a view's photos on a Samsung Frame TV, one at a time, while the TV is in art mode.
`@prism/frame-tv` talks to the TV and knows nothing of Prism's libraries, so another program, such
as Prism Host, could use it too. Its [README](../packages/frame-tv/README.md) describes the TV's
connections, which Samsung doesn't document. Main's `frame-tv/` folder decides what to show and
when.

**A turn.** Each time the photo is due to change, main:

1. asks whether the TV is in art mode, and does nothing more if it isn't, so a TV that is off or
   playing something costs the share nothing;
2. asks the library's worker for the view, picks a photo at random that isn't among the last 200
   shown, and closes the view. Ordering a whole library takes about half a second on the views'
   thread, but turns are at least five minutes apart, and nothing is kept between them;
3. reads that one photo and makes a 3840 × 2160 JPEG of it;
4. sends it to the TV, shows it, and deletes the one Prism sent before.

**Decisions:**

- **Prism changes the photos, not the TV.** The TV has a slideshow of its own, but owners report
  that it now needs a subscription, and it would mean filling the TV's storage first.
- **Only Prism's own pictures are deleted.** Main saves the IDs the TV gave the pictures Prism
  sent. Different TVs give out the same IDs, so main forgets them when the TV's address or token
  changes, rather than risk deleting someone's own art.
- **It needs Prism open,** with the library the slideshow is of. It carries on after a restart, and
  after a problem it tries again every five minutes.
- **The TV's certificate isn't checked,** as every TV signs its own. The token the TV gives when
  its owner allows Prism is saved with the slideshow, in Prism's own data folder.

## Hidden folders

Any subfolder of a library can be marked hidden inside Prism—from its right-click menu or **File ›
Hide / Unhide Folder**—without moving or touching any files on disk. Hidden markings are local to
this computer and work identically for local folders, SMB shares, and paired Prism Host libraries
(including read-only ones).

- **Storage.** The main process keeps each library's hidden folder IDs in `hidden-folders.json`
  and the unlock settings in `hidden-lock-config.json` (mode `0600`, written atomically) inside
  Prism's `userData` folder. Renaming a hidden folder or one of its ancestors inside Prism updates
  the stored paths automatically; external renames outside Prism leave the old path behind, just
  like local folder ratings.
- **Locking and unlocking.** Lock state lives only in memory in the main process: Prism always
  starts locked, and re-locks automatically when the computer sleeps or the screen locks
  (`powerMonitor` `suspend` and `lock-screen`), as well as on manual **Lock** (`Cmd+Shift+H` /
  `Ctrl+Shift+H`). Users choose one active unlock method in **View › Hidden Folders Settings…**:
  - **System authentication** (`@prism/fs-native`): macOS `LocalAuthentication` (`LAContext` with
    `LAPolicyDeviceOwnerAuthentication`, supporting Touch ID, Apple Watch, and the Mac's login
    password) or Windows `UserConsentVerifier` (Windows Hello, PIN, or password).
  - **Preset code:** salted `scrypt` hash verified with `timingSafeEqual` and an escalating
    in-memory cooldown after five wrong attempts. Changing the active method or preset code
    requires verifying with the current active method first.
- **Enforcement across processes.** While locked, hidden folder IDs are never sent to the renderer.
  Main pushes the locked exclusion list to every library worker (`photos-worker` and `host-worker`,
  preserved across host catalog swaps) before handing its `MessagePort` to the window.
  - **Catalog views, search, and facets:** `ViewOrders` resolves the hidden subtrees' entry numbers
    once per generation through `folders_path`, `folders_key`, and `entries_parent`, filtering them
    out in `applyFilters` without mutating the SQLite catalog. Facets and unread counts use
    inclusion–exclusion subtraction over the disjoint top-level hidden subtrees so every query keeps
    its existing `INDEXED BY` plan.
  - **Tree listing and parent covers:** `CatalogReader` strips hidden folders from tree listings and
    recomputes `hasEntries`, `hasSubfolders`, and `covers` only for the visible ancestors of hidden
    folders so parent tiles never show a hidden subfolder's thumbnail or a false expand arrow.
  - **Bulk Trash safety:** Locked hidden folders stay in the Trash planner as silent, immovable
    sentinels (`lockedHidden`), so trashing every visible photo inside a parent folder never marks
    the parent empty and never deletes or lists the hidden subfolder inside it.
  - **Media and IPC gates:** Direct worker lookups, `media:` protocol requests, remembered
    `currentFolder`/`openedFolders`, and `reportScreenContents` all block or strip locked hidden
    paths. Locking also clears Electron's HTTP cache and the renderer's media cache and navigates
    out of any hidden folder or preview.
