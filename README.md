<div align="center">
  <img src="packages/brand/icons/icon-mac.png" alt="" width="128" height="128">
  <h1>Prism</h1>
  <p><strong>A fast, keyboard-friendly browser for the photos and videos on your computer.</strong></p>
  <p>
    <a href="#install">Install</a> ·
    <a href="#getting-around">Getting around</a> ·
    <a href="#clearing-out-what-you-dont-want">Clearing out</a> ·
    <a href="#keyboard-shortcuts">Shortcuts</a> ·
    <a href="#for-developers">For developers</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-1e1f4b?style=flat-square" alt="macOS, Windows and Linux">
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-4f5aa8?style=flat-square" alt="GPL-3.0 license"></a>
  </p>
</div>

---

Point Prism at a folder and browse it straight from disk: no importing, no library to manage,
nothing uploaded anywhere.

- 🗂️ **Your folders, as they are.** A sidebar of folders with covers, a grid of what's inside,
  a filmstrip, and a reader for comics and scanned books, each of one folder or of everything in
  its subfolders too.
- 🎞️ **Photos and videos.** Common photo formats, iPhone HEIC photos and cameras' RAW files
  included, and videos side by side, with playback built in.
- ⚡ **Quick with big folders.** Thumbnails are made on demand and kept, and Prism remembers
  what each folder holds, so folders open fast the second time, even after a restart, and
  scrolling stays smooth with thousands of files.
- 🔄 **Always up to date.** Files added, renamed, edited or removed on disk show up without a
  refresh, including while Prism was closed.
- 🗑️ **Clear out in bulk.** Rate as you go, then move everything rated two stars or less to the
  Trash in one go, with a look at what's rated higher first, and Undo.
- 🔍 **Look closer.** Pinch or ⌘-scroll to zoom, drag to pan, run a slideshow, show a photo
  full screen, or see everything its file says about it.
- 🖼️ **On the wall.** Show a folder's photos on a Samsung Frame TV, a new one every so often.
- ⌨️ **Made for the keyboard.** Every action has a shortcut, and you can change them all.
- ♿ **Accessible.** Works with screen readers, and follows your system's accent colour,
  Increase Contrast and Reduce Transparency settings.

## Install

Download the installer for your system from the
[latest release](https://github.com/subwai/prism/releases/latest):

| System  | Download                                      |
| ------- | --------------------------------------------- |
| macOS   | `.dmg` for Apple silicon or Intel             |
| Windows | `.exe` installer                              |
| Linux   | `.AppImage` (make it executable, then run it) |

Prism updates itself: it downloads new versions in the background and installs them the next
time you quit. **Prism › Check for Updates…** (**File › Check for Updates…** on Windows and
Linux) looks for one straight away. Once one is ready, the window offers to **Restart** into it, and
the same menu item becomes **Restart to Update**; either installs it right away.

> [!NOTE]
> Prism is in testing, so **macOS builds aren't notarized.** The first launch may ask you to
> confirm you want to open it, and updates need the test signing certificate trusted in Keychain
> Access (see [Releasing](docs/releasing.md#self-signed-macos-test-builds)).

## Getting around

1. **Open a folder** with **File › Open Folder…** (⌘O). Prism opens it again next time, and
   catches up in the background with what changed while it was closed: each launch reads the
   folders whose contents changed, and once a week every folder, picking up where it left off if
   you quit before it is done. If it misses a change, such as
   a photo another app edited in place, **File › Read Library Again** reads every folder now.
   While Prism works in the background, the dot at the right of the status bar spins; point at
   it to see what it is doing, such as checking folders for changes or reading photos' details.
   To give the disk or the network a rest, point at it and choose **Pause**, or use **File › Pause
   Background Work** (⇧⌘P): the checks and photo details wait, with a pause sign in place of the
   dot, while what you look at still loads. **Resume** picks up where it stopped, and every
   launch starts unpaused.
   If the network share a folder is on goes offline, Prism keeps showing everything it knows of
   it, with the thumbnails it made before, and the status bar says **Share offline**; it catches
   up within seconds of the share coming back.
2. **Browse** in the grid, which shows the folder's own photos and subfolders, or press ⌘G to
   switch to the filmstrip, and again for the reader, which shows the folder's photos one below
   the other: scroll through them, turn a page with Left and Right, fit pages to the screen,
   width or height from the floating controls (or ⇧P), and pinch, ⌘-scroll, Option-double-click
   or press ⇧F to zoom in on an individual page (scrolling or turning pages snaps it back).
   **Include subfolders** in the toolbar, or ⇧⌘G, shows every photo and video inside the folder,
   however deep, in any of them; **This folder only** goes back. The status bar shows where the
   selected photo is, from the open folder down; click a folder on that path to open it.
3. **Preview** with Space to take a quick look at a photo or peek inside a folder, or with
   Shift-Space to see a folder's cover, and press **Enter** to open it.
4. **Manage files** from the right-click menu: rename them, reveal them in Finder, File
   Explorer or your file manager, or copy their path.
5. **Rate** a photo, video or folder from one to five stars: press **1** to **5** with it
   selected or shown in a preview or the viewer, use **File › Rating**, or click its stars in
   the status bar, the viewer or a folder's preview. Choosing the same rating again, or pressing
   **0**, takes it away.
6. **See a photo's info** with ⌘I, **View › Show/Hide Info** or the **ⓘ** button in the
   viewer, in a preview or the filmstrip. A panel beside the photo or video shows what Prism
   knows of it, then everything its file holds: its EXIF, XMP and IPTC data, the camera's own
   notes, a video's tracks, and what the disk says of the file. Type in its filter to find a
   field by name or value, and copy what it shows with the button at its top. The panel stays
   open as you browse, and Prism remembers whether it was open. While a network share is offline,
   only what Prism already knows shows. For a photo edited in Lightroom, it lists the edits, and
   says which of them Prism can't show.
7. **Compare before and after** with **`\`** or the split-square button in the viewer, for a photo
   edited in Lightroom: it shows the photo without its edits, and again with them. Each photo you
   move to opens with its edits.

Use the sliders to size thumbnails and folder covers; double-click a slider to reset it. Prism
remembers these sizes, the reader's fit mode, and the widths of the sidebar and filmstrip, the next
time it opens, and which folders you opened in the sidebar for each folder you open. It also
opens where you left off: in the same window size and place, in the view and sort you last used,
on the folder you were in, with videos at the volume you left them, muted if you muted them.

Sort by name, by **Date Taken** from the photos' camera data, or by when files were modified or
created, and by their size. The search field also filters: as you type, it suggests a format, photos
or videos, ratings, the camera and lens photos were taken with, and their tags (the keywords Windows
Explorer, Lightroom and other editors save in photos). A rating filter keeps everything with at
least or at most that many stars, or what has none, folders included: type `>=3` to find
**≥ 3 stars**, `<=2` for **≤ 2 stars**, or `unrated`. **≤** leaves out what has no rating, so add
**Unrated** too for everything still to sort through. Click the empty field to browse instead: it
lists those kinds, and choosing one lists its values. Choose a value with the arrow keys and
**Enter**, or a click, and it becomes a chip; **Backspace** or a chip's **×** removes it. Chips of
one kind match any of them, and text you type alongside them still searches names. Once photos'
camera data is read, searching finds photos by their tags too, and a photo's preview shows its
camera settings and tags. Prism reads each photo's camera data once and keeps it, so sorting or
filtering a folder by it is quick the next time. If a tool edits photos without changing their
modified time, **File › Reset Photo Details** reads them all again.

Photos and videos keep their rating in the file itself, so a rating travels with the file, and one
another app saves shows in Prism. Photos keep it as XMP's `xmp:Rating`, which Lightroom, Bridge and
Windows Explorer read and write too. MP4, MOV and M4V videos keep it in XMP as well, and as the
rating Windows Explorer shows; WebM videos keep it as their `RATING` tag. A video's keywords, from
XMP, Windows' categories or a WebM's `KEYWORDS` tag, are searched like a photo's tags. Rating a
photo or video changes its file, so its modified time changes; rating a video changes only a few KB
of it, however large it is. Prism never changes a camera's RAW files: it keeps their rating in an
`.xmp` file beside them, as Lightroom does, and leaves the edits in it as they are. Ratings and
keywords Lightroom saves there show in Prism too. Lightroom shows a rating Prism wrote there once
you choose **Metadata › Read Metadata from File**. Folders have nowhere to keep one, so Prism keeps
theirs itself, by where they are: renaming them in Prism keeps their rating, but moving or renaming
them in another app loses it. Ratings photos had before you updated Prism show once **File › Reset
Photo Details** has read them again. Ratings given to videos before they were kept in the file are
no longer shown.

## Clearing out what you don't want

Rate as you browse, then clear out the low-rated ones in one go. Search or filter a folder, say
**≤ 2 stars**, and a trash button appears in the toolbar: it moves everything that matches to the
Trash, from the folder you're in and every folder inside it, at any depth. Nothing moves until you
confirm, and the button only shows while something filters the view, so it never offers a
whole folder.

It opens a sheet listing what would go and why:

- **A folder that matches goes whole,** with everything in it. If something inside it is rated
  higher and wouldn't match on its own, it gets a row of its own, set to **Keep**. Keeping it
  keeps the folder too, though everything else in it still goes, or **Rescue** moves it up out
  of the folder so the folder can still go whole.
  A matching folder can also go as **Only matches**: what's inside is judged on its own, and the
  folder goes only if that leaves it empty.
- **Folders left empty** go too, and files that would keep one from being empty, such as RAW
  files, get rows of their own, set to keep. Sidecars (`.xmp`, `.aae`) go with their photo.
- **Every row is one click,** Keep or Trash. The switches at the top set the defaults for each
  kind of row, and **Reset to defaults** takes back what you changed by hand. Select many rows
  with ⌘-click, Shift-click or ⌘A, then press **K** to keep, **T** to trash, **R** to rescue or
  **O** for only the matches. The tabs and the search field filter what the sheet shows, never
  what goes: the button always counts everything.
- **Files** lists every file that goes, one by one, and **How this works** (ⓘ) explains the
  rules.

Where it goes is always said on the button, in the sheet and in the message afterwards:

- **On your own disks,** to the Trash (the Recycle Bin on Windows). **Undo**, or ⌘Z later,
  puts everything back, and so does the Trash's own Put Back. If something has taken a place
  meanwhile, the item comes back beside it as `photo (restored).jpg`.
- **On a network share,** which has no Trash of its own, to **Prism's Trash**: a hidden
  `.prism-trash` folder at the top of the share. Undo works the same. **Prism's Trash**
  appears below the folders in the sidebar once it holds anything. It lists each move, with the
  folder and filters it came from, so you can **Put Back** or **Delete Permanently** a move, or
  **Empty Trash**. Prism doesn't empty it by itself.
- **Where Prism can't keep a Trash,** as on a read-only share, it deletes them permanently. It
  says so in red first, and won't start until you tick **I understand these can't be
  recovered**. There's no Undo.

Ratings come back with what you put back: photos and videos carry theirs in the file, or in the
`.xmp` file that goes with them, and Prism keeps the ones it holds for folders at the paths they
came from.

## Showing photos on a Frame TV

Prism can keep changing the picture on a Samsung Frame TV while the TV is in art mode:

1. Open a folder, and filter it if you like, say to **≥ 4 stars**. **Include subfolders** shows
   the photos inside its subfolders too.
2. Choose **View › Show on Frame TV…** (⇧⌘S), then your TV. If it isn't listed, turn it on, or type the
   IP address its network settings show. The computer and the TV must be on the same network.
3. Choose how often the photo changes, then **Show photos**. The first time, the TV asks whether to
   allow Prism: choose **Allow** with its remote.

Photos come in random order. One close to the TV's shape fills the screen, and any other shows
whole on a plain mat. Prism puts one photo on the TV at a time and removes it when the next is up,
and it leaves the art you added yourself alone. The photos change while Prism is open with that
folder's library, and carry on when you next open it. The same menu item shows how it's going and
has **Stop**, which leaves the last photo up.

> [!NOTE]
> This is **experimental**. Samsung doesn't document how apps change a Frame's art, so Prism follows
> what others have worked out, for Frames from 2021 on. So far it has only been tested with a
> simulated TV, and an update to the TV can break it.

## Keyboard shortcuts

Every action has a shortcut. The menus show them beside each item, buttons show theirs in their
tooltips, and **File › Default Keyboard Shortcuts** lists them all.

### Change your shortcuts

Shortcuts work like VS Code's. **File › Keyboard Shortcuts…** opens your own `keybindings.json`,
and **File › Default Keyboard Shortcuts** shows the built-in ones to copy from. Your rules apply
on top of the defaults as soon as you save:

```jsonc
[
  // Press N for the next photo in the viewer.
  { "key": "n", "command": "next", "when": "viewerFocus" },
  // Stop Shift-S from starting a slideshow.
  { "key": "shift+s", "command": "-slideshow" },
]
```

For any key, the last rule that applies wins, and a command starting with `-` removes the
defaults for it. Prism points out any rule it can't use and applies the rest.

## For developers

Prism is built with Electron, React Router and TypeScript.

- **[Development](docs/development.md)**: set up, run, test and lay out the code.
- **[Architecture](docs/architecture.md)**: how the processes, routes, data and photo API fit
  together.
- **[Releasing](docs/releasing.md)**: changesets, release builds, automatic updates and
  signing.

See the [changelog](CHANGELOG.md) for what's new.

## License

Prism is free software under the [GNU General Public License v3.0](LICENSE). You may use, change
and share it, and anything you distribute that is built from it must be released under the same
license, with its source code.

All earlier versions of Prism in this repository's history, and their releases, are also
available under the GNU General Public License v3.0.
