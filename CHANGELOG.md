# prism

## 0.23.0

### Minor Changes

- Prism now uses the graphics card to show photos edited in Lightroom, so large ones appear up to twice as fast, and ones with several masks up to three times as fast. A computer without a suitable graphics card still uses the processor. Photos look the same either way. RAW photos also load up to four times as fast, with or without a graphics card, and lowering exposure or highlights brings back more detail in their brightest areas. The last rows of photos from older Nikon cameras no longer show as a strip of random pixels. To turn the graphics card off, uncheck File › Use Graphics Card for Photo Edits. <sub>by [@subwai](https://github.com/subwai) in [#594](https://github.com/subwai/prism/pull/594)</sub>
- Photos edited in Lightroom now show their white balance, exposure and other tone settings, tone curves, colors, black and white, color grading, vignette and masks, not only their crop. Masks can be linear and radial gradients, brushes, and luminance and color ranges, but not the ones Lightroom's AI makes. Colors come close to Lightroom's but don't match them exactly. <sub>by [@subwai](https://github.com/subwai) in [#587](https://github.com/subwai/prism/pull/587)</sub>
- The viewer loads the next photo while you look at the current one, so stepping to it is quicker. Photos edited in Lightroom also appear up to eight times faster. <sub>by [@subwai](https://github.com/subwai) in [#591](https://github.com/subwai/prism/pull/591)</sub>
- You can now rate camera RAW photos. Prism never changes a RAW file: it keeps the rating in an `.xmp` file beside it, as Lightroom does, and leaves any edits in that file as they are. Ratings and keywords Lightroom saved in `.xmp` files now show in Prism too, and you can search and filter by them. This works in folders and in libraries on Prism Host. <sub>by [@subwai](https://github.com/subwai) in [#584](https://github.com/subwai/prism/pull/584)</sub>
- Press `\` in the viewer, or use its new button, to see a photo edited in Lightroom without its edits, and again to see it with them. The Info panel lists a photo's Lightroom edits and says which of them Prism can't show, such as AI masks. <sub>by [@subwai](https://github.com/subwai) in [#582](https://github.com/subwai/prism/pull/582)</sub>

## 0.22.0

### Minor Changes

- Prism now shows camera RAW photos, such as CR3, NEF, ARW and DNG files, and shows photos cropped or straightened in Lightroom the way you left them, with an **Edited** badge on their thumbnails. This works in folders and in libraries on Prism Host. RAW photos can't be rated yet, as Prism never changes a camera's RAW files. In a folder you opened before, choose **File › Read Library Again** to have its RAW photos show up at once. <sub>by [@subwai](https://github.com/subwai) in [#580](https://github.com/subwai/prism/pull/580)</sub>
- Renaming a photo, moving it to the Trash or putting it back now takes its Lightroom `.xmp` file along. Prism Host does the same, and its mirrors copy `.xmp` files. <sub>by [@subwai](https://github.com/subwai) in [#579](https://github.com/subwai/prism/pull/579)</sub>
- Ship Prism Host on macOS as a drag-to-Applications `.dmg` menu-bar app instead of a `.pkg` installer and `launchd` agent: quitting Prism Host stops the host, **Start on login** uses macOS Login Items, and the window opens automatically during initial setup. <sub>by [@subwai](https://github.com/subwai) in [#578](https://github.com/subwai/prism/pull/578)</sub>
- **View › Show on Frame TV…** shows the current folder's photos, as filtered, on a Samsung Frame TV in art mode, and changes the photo as often as you choose. This is experimental: it is made for Frame TVs from 2021 on, but has so far only been tested with a simulated one. <sub>by [@subwai](https://github.com/subwai) in [#532](https://github.com/subwai/prism/pull/532)</sub>
- Prism Host now checks for and downloads updates automatically on macOS and Windows, with **Check for Updates** / **Restart to Update** in the menu bar and system tray, an in-window restart popup, and automatic restart once no users are connected. <sub>by [@subwai](https://github.com/subwai) in [#544](https://github.com/subwai/prism/pull/544)</sub>

### Patch Changes

- The filmstrip and grid no longer flash as photos load in: a tile keeps its icon until its picture is ready, and a view never goes blank while it catches up. A photo's stars no longer flash when you rate it. <sub>by [@subwai](https://github.com/subwai) in [#559](https://github.com/subwai/prism/pull/559)</sub>
- Prism reads and writes the ratings of GIF and WebP photos itself rather than through ExifTool, and copies their images and animations byte for byte. <sub>by [@subwai](https://github.com/subwai) in [#537](https://github.com/subwai/prism/pull/537)</sub>
- Prism reads and writes the ratings of HEIC, HEIF and AVIF photos itself rather than through ExifTool, and copies the image and the rest of the file byte for byte. <sub>by [@subwai](https://github.com/subwai) in [#539](https://github.com/subwai/prism/pull/539)</sub>
- Prism writes a JPEG photo's first rating itself rather than through ExifTool, which is quicker. Previews, HDR data and motion photo videos stored after the image are still found afterwards. A JPEG that Windows rated is now rated in place if it has room. <sub>by [@subwai](https://github.com/subwai) in [#540](https://github.com/subwai/prism/pull/540)</sub>
- Photos whose names end in the wrong format, such as a WebP saved from a site as `.jpg`, can be rated, and their ratings are read back. <sub>by [@subwai](https://github.com/subwai) in [#542](https://github.com/subwai/prism/pull/542)</sub>
- Prism writes a PNG photo's rating itself rather than through ExifTool, and copies the image and the rest of the file byte for byte. <sub>by [@subwai](https://github.com/subwai) in [#535](https://github.com/subwai/prism/pull/535)</sub>
- A photo's thumbnail no longer turns into an icon for a moment after you rate it. <sub>by [@subwai](https://github.com/subwai) in [#560](https://github.com/subwai/prism/pull/560)</sub>
- Prism writes a TIFF photo's rating itself rather than through ExifTool, and leaves the image data and every page where they are in the file. <sub>by [@subwai](https://github.com/subwai) in [#538](https://github.com/subwai/prism/pull/538)</sub>
- WebM videos show the keywords kept in their files, and are found by them in a search. Videos Prism has already read show theirs once **File › Reset Photo Details** has read them again. <sub>by [@subwai](https://github.com/subwai) in [#533](https://github.com/subwai/prism/pull/533)</sub>

## 0.21.0

### Minor Changes

- After you move your library's primary to another host, the old primary can become a mirror of it: choose **Become Mirror…** in its settings in Library Hosts. It keeps the folder and files it has and then follows every change, so you can also move the primary back. Any other mirror gets a **Follow** button that has it copy the new primary. <sub>by [@subwai](https://github.com/subwai) in [#491](https://github.com/subwai/prism/pull/491)</sub>
- Prism Host makes a thumbnail when someone first views the photo, instead of making one for every photo up front, so a new library is ready sooner. To have them all made ahead of time, turn on **Make all thumbnails in the background** in its settings, or set `PRISM_HOST_MAKE_ALL_THUMBNAILS=1` in Docker. **Clear Thumbnails…** deletes the ones the host has stored. <sub>by [@subwai](https://github.com/subwai) in [#471](https://github.com/subwai/prism/pull/471)</sub>
- An owner can now choose how long a mirror keeps the files it replaces or deletes: 7 days, 30 days (as before), 90 days or 1 year. It's in the mirror's settings in Library Hosts. A mirror that becomes the primary now also deletes what it kept once the time is up, rather than keeping it forever. <sub>by [@subwai](https://github.com/subwai) in [#501](https://github.com/subwai/prism/pull/501)</sub>
- A folder that is only a copy Prism Host keeps, such as a mirror's or an old primary's after you moved the library to another host, now opens read-only in Prism, even over a network share. Changes made there would never have reached your library. Editing is grayed out, and the **Read-only** badge in the sidebar says why when you point at it. **Rename…** in the right-click menu is now grayed out in any read-only library. <sub>by [@subwai](https://github.com/subwai) in [#495](https://github.com/subwai/prism/pull/495)</sub>
- Keep a second copy of your library: in Library Hosts, an owner can make a second Prism Host a mirror of the primary's library. Prism makes the folder for the copy and pairs the two hosts itself. The mirror then follows every change, and Library Hosts shows how many files are left to copy. If the primary's address changes, **Update Address** there tells the mirror the new one. <sub>by [@subwai](https://github.com/subwai) in [#479](https://github.com/subwai/prism/pull/479)</sub>
- A new mirror can start from a copy of your library that you carried there on a disk, and then downloads only what differs. Copy the library's folder with Finder or Explorer, choose that folder when you make the mirror, and tick **The folder I pick is already a copy of this library**. Prism says what will happen to the folder first. A mirror now also refuses a disk that rounds the times files were changed, such as one formatted as exFAT, as it couldn't tell which files differ. <sub>by [@subwai](https://github.com/subwai) in [#509](https://github.com/subwai/prism/pull/509)</sub>
- You can now make a host a mirror in Prism Host itself, under **Settings › Library Role**: choose where its copy goes, then enter the primary's address and a pairing code from the primary's Prism Host. A mirror that can't reach its primary also takes the primary's new address there. A mirror that stops because the primary's owner isn't paired with it now says so. <sub>by [@subwai](https://github.com/subwai) in [#486](https://github.com/subwai/prism/pull/486)</sub>
- Prism Host's **Status** tab now shows what a mirror waits for, which only Library Hosts in Prism showed before: how many files are left to copy, and what stopped it. You can also let it go on there with a change to very many files. <sub>by [@subwai](https://github.com/subwai) in [#514](https://github.com/subwai/prism/pull/514)</sub>
- You can move the library of a Prism Host that is its primary to a new disk: copy it there, keeping the files' dates, and choose the new folder in Library Hosts or in Prism Host. Your devices and mirrors carry on with the same library. If the new folder is missing any of the library's files, the host refuses it and names the first one, so mirrors never delete good files to match a wrong or empty folder. <sub>by [@subwai](https://github.com/subwai) in [#506](https://github.com/subwai/prism/pull/506)</sub>
- Move your library's primary to another host: once a mirror has every file, an owner of both hosts can choose **Move Primary Here…** in the mirror's settings in Library Hosts. The mirror then takes everyone's edits, and the old primary stops taking them but still shows its files. Pair your other Macs with the new primary, and let them send their waiting edits first. <sub>by [@subwai](https://github.com/subwai) in [#488](https://github.com/subwai/prism/pull/488)</sub>
- Prism and Prism Host now choose folders with the same picker. Click a folder to select it, and double-click it or its arrow to open it, or type a name or paste a path and move with the arrow keys and Enter. The trail at the bottom shows the folder that will be used, and a click on any step goes back to it. It starts from the home and Pictures folders of the computer the host runs on, along with its disks by name. <sub>by [@subwai](https://github.com/subwai) in [#483](https://github.com/subwai/prism/pull/483)</sub>
- You can now make a host the library's primary in Prism Host itself: **Make Primary…** is in its **Settings**, under the library folder. Before, only Library Hosts in Prism could do it. <sub>by [@subwai](https://github.com/subwai) in [#484](https://github.com/subwai/prism/pull/484)</sub>
- If your library's primary host breaks or is lost, a mirror can take its place: choose **Replace Primary…** in the mirror's settings in Library Hosts. Prism first shows when the mirror last had every change and which files it never got. If the old primary comes back, it stops taking edits by itself. <sub>by [@subwai](https://github.com/subwai) in [#493](https://github.com/subwai/prism/pull/493)</sub>
- When a library's host goes offline, Prism now shows photos and videos from a mirror of it, if this Mac is paired with one. The library stays open as it was, and your edits wait until the host is back. Prism also notices within 20 seconds when a host loses power or its network; before, it could look online for much longer. <sub>by [@subwai](https://github.com/subwai) in [#494](https://github.com/subwai/prism/pull/494)</sub>
- On Windows, Prism and Prism Host no longer have a separate title bar and menu bar above the app. The app's own toolbar is now the title bar, as on macOS, with the minimize, maximize and close buttons at its right. Prism's menu opens from a button at the top left, and its keyboard shortcuts work as before. <sub>by [@subwai](https://github.com/subwai) in [#478](https://github.com/subwai/prism/pull/478)</sub>

### Patch Changes

- A library on a Prism Host can be browsed while the host is still reading it for the first time. Before, the app kept restoring an old copy of the host's catalog until the host was done. Thumbnails from a host no longer stay blank after scrolling: a thumbnail being made as you scrolled on was given up on and never asked for again. <sub>by [@subwai](https://github.com/subwai) in [#470](https://github.com/subwai/prism/pull/470)</sub>
- When an owner changes what your Mac may do on a Prism Host, such as making a viewer a member, Prism now notices without pairing again. An open library turns editing on or grays it out within moments, and Library Hosts shows the new role. Both Prism and Prism Host need this version. <sub>by [@subwai](https://github.com/subwai) in [#503](https://github.com/subwai/prism/pull/503)</sub>
- A library that is open while its primary moves to another host now follows the change: editing is grayed out as soon as its host stops being the primary, and turned on as soon as it becomes the primary, without opening the library again. <sub>by [@subwai](https://github.com/subwai) in [#499](https://github.com/subwai/prism/pull/499)</sub>
- Prism Host in Docker now shows iPhone HEIC photos, which it listed without thumbnails before. <sub>by [@subwai](https://github.com/subwai) in [#464](https://github.com/subwai/prism/pull/464)</sub>
- The macOS menu bar no longer jumps when you close Prism Host's window or quit it, and its Dock icon no longer stays behind when you close the window right after opening it. <sub>by [@subwai](https://github.com/subwai) in [#492](https://github.com/subwai/prism/pull/492)</sub>
- Choosing a library folder in Prism Host is quicker: type or paste a path, or the start of a folder's name to narrow the list, and move with the arrow keys and Enter. The host's window also has shorter tab names that stay on one line, fields that line up, and its data folder in **Settings** instead of the title bar. <sub>by [@subwai](https://github.com/subwai) in [#475](https://github.com/subwai/prism/pull/475)</sub>
- A rating that you give on one Mac while another moves the same file to Prism's Trash is no longer lost: Prism Host writes it into the file in the Trash, so it is there after **Put Back**. A rename made that way is still set aside, and Prism now says to put the file back first. <sub>by [@subwai](https://github.com/subwai) in [#504](https://github.com/subwai/prism/pull/504)</sub>
- **Read-only** shows once, in the sidebar, and says why when you point at it. The sidebar's badge always says where the library is, **Local**, **Network** or **Host**, instead of changing to **All photos** when subfolders are included. <sub>by [@subwai](https://github.com/subwai) in [#489](https://github.com/subwai/prism/pull/489)</sub>
- A mirror now asks separately before it replaces more than 500 files, even if you just allowed it to delete many. It also stops, rather than removing a folder the primary doesn't have, when it can't read everything in that folder. <sub>by [@subwai](https://github.com/subwai) in [#508](https://github.com/subwai/prism/pull/508)</sub>
- An old primary that was replaced by a mirror now also stops taking edits when it comes back at another address on your home network, such as a new one from the router. <sub>by [@subwai](https://github.com/subwai) in [#502](https://github.com/subwai/prism/pull/502)</sub>
- A computer that forgot a Prism Host can pair with it again using a new code, without resetting the host's ownership, and keeps the role it had. The host panel now says when a host no longer accepts this computer, rather than calling it offline, and offers Pair again. Prism Host keeps its files in `Prism Host`, or `Prism Host (dev)` for `dev:host`, which fixes Chromium's "Access is denied" cache errors on Windows. <sub>by [@subwai](https://github.com/subwai) in [#459](https://github.com/subwai/prism/pull/459)</sub>
- A primary Prism Host no longer reads every file that is added or changed outside Prism from start to finish, so copying many photos or a large video into its library leaves the disks free for browsing. Ratings still send mirrors only the bytes they change. A file changed in another app is copied to each mirror whole. In the activity panel, **Mirrors** replaces **Change log** and shows the files being read for mirrors. Prism, the primary and its mirrors all need this version, and each mirror compares itself with the primary once after the update. <sub>by [@subwai](https://github.com/subwai) in [#518](https://github.com/subwai/prism/pull/518)</sub>
- Errors from a Prism Host say only what went wrong, without Electron's "Error invoking remote method" in front. <sub>by [@subwai](https://github.com/subwai) in [#497](https://github.com/subwai/prism/pull/497)</sub>
- Prism Host has an icon of its own, Prism's with a server under the prism, so the two apps are easy to tell apart in the Dock, the taskbar, the menu bar and the system tray. <sub>by [@subwai](https://github.com/subwai) in [#468](https://github.com/subwai/prism/pull/468)</sub>
- Reloading or reopening Prism brings back the Prism Host library you had open, on the same folder and view, instead of the last folder opened on this computer. It works with the host offline too. <sub>by [@subwai](https://github.com/subwai) in [#473](https://github.com/subwai/prism/pull/473)</sub>
- The status bar's list of background work no longer scrolls sideways, and its **Pause** button is no longer pushed past the edge by a long title. <sub>by [@subwai](https://github.com/subwai) in [#477](https://github.com/subwai/prism/pull/477)</sub>
- Refreshing a host in Library Hosts keeps its details in place while the new ones load, instead of making the panel jump. <sub>by [@subwai](https://github.com/subwai) in [#490](https://github.com/subwai/prism/pull/490)</sub>

## 0.20.5

### Patch Changes

- Going Back while typing in the search no longer stops it from reading and counting the filters it suggests: typing or choosing a suggestion keeps the field in use. <sub>by [@subwai](https://github.com/subwai) in [#417](https://github.com/subwai/prism/pull/417)</sub>
- Clicking the search's suggestions outside one no longer, on a busy machine, leaves the search field in use but without its suggestions kept up to date. <sub>by [@subwai](https://github.com/subwai) in [#411](https://github.com/subwai/prism/pull/411)</sub>

## 0.20.4

### Patch Changes

- Turning to the last page in the reader now always shows it as the page you're on, in the counter and the status bar, even on a busy machine where the turn's last frame came late. <sub>by [@subwai](https://github.com/subwai) in [#407](https://github.com/subwai/prism/pull/407)</sub>

## 0.20.3

### Patch Changes

- Renaming a photo or folder, moving items to Prism's Trash, and putting items back from the Trash now use atomic non-replacing moves so another file or folder created at the same name can never be silently overwritten. <sub>by [@subwai](https://github.com/subwai) in [#380](https://github.com/subwai/prism/pull/380)</sub>

## 0.20.2

### Patch Changes

- Make the window glassier and a little lighter: more of the desktop shows through the content area and the sidebar, without the grey wash the content area had, and menus, dialogs and the viewer's controls blur what is behind them more <sub>by [@subwai](https://github.com/subwai) in [#377](https://github.com/subwai/prism/pull/377)</sub>
- Move the viewer's notice over a photo, such as "The share is offline", to the bottom-right corner, as a calm dark glass pill rather than a yellow warning box. It says one short line that keeps its size, rather than opening out on hover <sub>by [@subwai](https://github.com/subwai) in [#372](https://github.com/subwai/prism/pull/372)</sub>
- Word the viewer's pill over a thumbnail as "Preview" and a short reason, such as "Preview · Share offline" <sub>by [@subwai](https://github.com/subwai) in [#375](https://github.com/subwai/prism/pull/375)</sub>
- Show where the arrow keys are in the folder sidebar after clicking a folder. A click used to leave focus on the folder's name, so the keys moved through the tree with nothing on screen showing it <sub>by [@subwai](https://github.com/subwai) in [#376](https://github.com/subwai/prism/pull/376)</sub>

## 0.20.1

### Patch Changes

- While the share is offline, a folder with nothing to show no longer says "Looking around…" forever. In the filmstrip and reader, a folder that holds only folders now says its photos are in the folders inside it, with a button to include them <sub>by [@subwai](https://github.com/subwai) in [#370](https://github.com/subwai/prism/pull/370)</sub>
- When the viewer can't show an original, say why in a small pill that covers less of the photo, with the full reason on hover <sub>by [@subwai](https://github.com/subwai) in [#366](https://github.com/subwai/prism/pull/366)</sub>
- Cards fade in from the bottom up as a folder opens or as their rows are read, thumbnails that arrive later fade in, and nothing shimmers while it loads <sub>by [@subwai](https://github.com/subwai) in [#369](https://github.com/subwai/prism/pull/369)</sub>

## 0.20.0

### Minor Changes

- Sort and filter photos and videos by what the site they were saved from counted of them: likes, views, approval, and likes per view. Files without a count go last in its sort, whichever the direction, and the search field offers minimums such as "≥ 10,000 views". <sub>by [@subwai](https://github.com/subwai) in [#358](https://github.com/subwai/prism/pull/358)</sub>
- The Info panel shows what the site a photo or video was saved from counted of it, such as its likes and views, and how long ago they were counted. <sub>by [@subwai](https://github.com/subwai) in [#360](https://github.com/subwai/prism/pull/360)</sub>

### Patch Changes

- Read photos' details at the same speed whether or not Prism is the app in front <sub>by [@subwai](https://github.com/subwai) in [#363](https://github.com/subwai/prism/pull/363)</sub>
- Read photos' details folder by folder, which is faster on a share's hard disks, unless a view sorts or filters by them <sub>by [@subwai](https://github.com/subwai) in [#364](https://github.com/subwai/prism/pull/364)</sub>
- A WebM or MKV video given a rating can still take its site counts later, instead of having no room left for them. <sub>by [@subwai](https://github.com/subwai) in [#362](https://github.com/subwai/prism/pull/362)</sub>

## 0.19.0

### Minor Changes

- The viewer has an **Info** panel, in a preview and in the filmstrip: press ⌘I, choose **View › Show/Hide Info** or click **ⓘ** to see everything a photo's or video's file holds beside it, from its EXIF, XMP and IPTC data to the camera's own notes and a video's tracks. Filter the fields by name or value, and copy what the panel shows. <sub>by [@subwai](https://github.com/subwai) in [#354](https://github.com/subwai/prism/pull/354)</sub>

### Patch Changes

- Pasting a very long search, such as a photo's whole Info panel, no longer fails the view with "Invalid view.": the search uses its first 1,024 characters. If a view does fail to open, its error now offers **Go Back** and **Show Library**, so you're never stuck on it. <sub>by [@subwai](https://github.com/subwai) in [#355](https://github.com/subwai/prism/pull/355)</sub>
- The activity panel's Photo details row is no longer cut off: the time left now sits on its own line under the bar, and the count of unreadable photos shows once every photo is read. <sub>by [@subwai](https://github.com/subwai) in [#351](https://github.com/subwai/prism/pull/351)</sub>
- The viewer's and reader's toolbars now fade in and out smoothly, instead of their frosted background snapping on at the end. <sub>by [@subwai](https://github.com/subwai) in [#353](https://github.com/subwai/prism/pull/353)</sub>

## 0.18.0

### Minor Changes

- The status bar shows where the selected photo is, from the open folder down, and clicking a <sub>by [@subwai](https://github.com/subwai) in [#344](https://github.com/subwai/prism/pull/344)</sub>
  folder on that path opens it.
- Moving matches to the Trash now reaches as deep as the gallery shows: with **This folder only**, only what is directly in the folder; with **Include subfolders**, everything inside it. A folder that matches still goes whole either way. <sub>by [@subwai](https://github.com/subwai) in [#348](https://github.com/subwai/prism/pull/348)</sub>
- Videos keep their rating in the file itself, as photos do: MP4, MOV and M4V videos in XMP and as the rating Windows Explorer shows, and WebM videos as their `RATING` tag. Ratings and keywords saved in other apps show in Prism, and rating a video changes only a few KB of it, however large it is. Ratings given to videos before this are no longer shown. <sub>by [@subwai](https://github.com/subwai) in [#342](https://github.com/subwai/prism/pull/342)</sub>
- Any view can now include subfolders, or show only the folder itself: use the new buttons beside the view buttons, View › Toggle Subfolders, or ⇧⌘G. A grid that includes subfolders shows every photo and video inside, without folder tiles. The choice is remembered and carries over between folders and views. Views start with the folder itself, the filmstrip too, which used to always include subfolders. <sub>by [@subwai](https://github.com/subwai) in [#346](https://github.com/subwai/prism/pull/346)</sub>

### Patch Changes

- The reader now reaches every page of a folder too long for the window to scroll whole, and its arrow keys, wheel and page turns move by their own distance there. <sub>by [@subwai](https://github.com/subwai) in [#343](https://github.com/subwai/prism/pull/343)</sub>

## 0.17.3

### Patch Changes

- A photo or video that couldn't be shown while the share was offline now shows once the share is back, without reopening it. <sub>by [@subwai](https://github.com/subwai) in [#341](https://github.com/subwai/prism/pull/341)</sub>
- The sidebar's folder tree no longer sometimes shows only the library's folder after launch, with nothing inside it until the app was reloaded. A folder opened by hand while the tree was catching up with the catalog also stays open now. <sub>by [@subwai](https://github.com/subwai) in [#337](https://github.com/subwai/prism/pull/337)</sub>
- The "Updating the catalog…" screen no longer flashes scrollbars while its label shimmers. <sub>by [@subwai](https://github.com/subwai) in [#340](https://github.com/subwai/prism/pull/340)</sub>
- When the viewer can't show a photo or video, such as when the share is offline or the file is missing, it keeps showing the thumbnail and says why over it, instead of replacing the picture with a message. <sub>by [@subwai](https://github.com/subwai) in [#339](https://github.com/subwai/prism/pull/339)</sub>

## 0.17.2

### Patch Changes

- Renaming the folder you're in now shows its new name in the folder path and the folder preview at once, and its old name again if the rename fails. <sub>by [@subwai](https://github.com/subwai) in [#327](https://github.com/subwai/prism/pull/327)</sub>
- In the background activity list, Photo details now sits right under Folders, and while it waits for the folder check it says "Queued", so its counts no longer get cut off. <sub>by [@subwai](https://github.com/subwai) in [#323](https://github.com/subwai/prism/pull/323)</sub>
- Renaming the same photo or folder twice in a row no longer loses the first rename's error: if both fail, each says why, under the name it was asked of. <sub>by [@subwai](https://github.com/subwai) in [#326](https://github.com/subwai/prism/pull/326)</sub>

## 0.17.1

### Patch Changes

- Opening a view of a large library on a network share, such as the filmstrip of everything, no longer looks up every folder again once the launch's check has looked at them, so the share stays free for thumbnails and photos' details. <sub>by [@subwai](https://github.com/subwai) in [#315](https://github.com/subwai/prism/pull/315)</sub>
- **File › Read Library Again** during the launch's check of every folder now takes over at once, rather than after the check's walk stops, and the folders the check had already looked at are not looked up again. <sub>by [@subwai](https://github.com/subwai) in [#316](https://github.com/subwai/prism/pull/316)</sub>
- A view of everything inside a folder, such as the filmstrip, looks again for changes made on the share by another computer once ten minutes have passed since Prism last finished looking at those folders, however long that look took. <sub>by [@subwai](https://github.com/subwai) in [#319](https://github.com/subwai/prism/pull/319)</sub>
- Opening the filmstrip of a large library while **File › Read Library Again** runs no longer looks up every folder on the share just before the full read reads it, and the status bar's count of folders only goes up. <sub>by [@subwai](https://github.com/subwai) in [#318](https://github.com/subwai/prism/pull/318)</sub>

## 0.17.0

### Minor Changes

- You can pause background work, such as the checks of every folder and reading photos' details, from the list that pointing at the status bar's indicator shows, or with **File › Pause Background Work** (⇧⌘P). What you look at still loads while paused, the status bar shows a pause sign, and every launch starts unpaused. <sub>by [@subwai](https://github.com/subwai) in [#306](https://github.com/subwai/prism/pull/306)</sub>

### Patch Changes

- The first read of a large library on a fast disk leaves the catalog less busy, as Prism asks for photos whose details to read in larger batches, a few times a second instead of about 80. <sub>by [@subwai](https://github.com/subwai) in [#304](https://github.com/subwai/prism/pull/304)</sub>
- Each launch's check of every folder now goes ahead of reading photos' details in the background and making thumbnails ahead of the scroll, so it no longer competes with them for the share. Thumbnails of what you look at, and details a view needs now, still come first. While details wait, the activity list says they come after the folder check. <sub>by [@subwai](https://github.com/subwai) in [#310](https://github.com/subwai/prism/pull/310)</sub>
- A large library's folder tree and folder previews stay quicker while Prism reads the library, as the window no longer asks for every entry of the library folder, or of a previewed folder's parent, just to say whether the folder is there or show its rating. <sub>by [@subwai](https://github.com/subwai) in [#305](https://github.com/subwai/prism/pull/305)</sub>
- Prism stays quicker to answer while it reads a library for the first time, as the folder tree now asks the catalog for changed folders in small groups, so the window's other reads no longer wait behind one large tree read. <sub>by [@subwai](https://github.com/subwai) in [#302](https://github.com/subwai/prism/pull/302)</sub>
- Walking the library now gets every folder's stored times with its list of folders, rather than asking the catalog folder by folder, so a launch's check, a full read taken up again and the whole-library filmstrip no longer slow the window's reads of the catalog. <sub>by [@subwai](https://github.com/subwai) in [#313](https://github.com/subwai/prism/pull/313)</sub>
- Walking the library no longer asks the catalog about each folder it skips, which could take thousands of calls a second away from the window's own reads of the catalog while a full read or the whole-library filmstrip ran. <sub>by [@subwai](https://github.com/subwai) in [#312](https://github.com/subwai/prism/pull/312)</sub>

## 0.16.1

### Patch Changes

- Search suggestions in a very large library no longer hold up scrolling and opening folders while they are counted, and the count of photos whose details are still to be read updates without counting the whole library again. <sub>by [@subwai](https://github.com/subwai) in [#246](https://github.com/subwai/prism/pull/246)</sub>
- The activity panel's Folders row now says how up to date your folders are once Prism isn't reading them, such as "Up to date · checked 12 min ago" with a full bar, instead of "Idle" with an empty one. It says so when a full read was paused part-way, when the share is offline, and when the folders haven't been checked yet, and the panel only says the catalog is up to date once every folder has been checked. <sub>by [@subwai](https://github.com/subwai) in [#244](https://github.com/subwai/prism/pull/244)</sub>
- Thumbnails just below the edge of the window now appear when you scroll to them after resetting the thumbnail cache or opening a folder for the first time, instead of staying empty until the next refresh. Prism also keeps less in memory about thumbnails made while you scroll through a very large library. <sub>by [@subwai](https://github.com/subwai) in [#240](https://github.com/subwai/prism/pull/240)</sub>
- Opening and closing a folder in the sidebar's tree is quick again in a very large library after Collapse All. Prism now remembers only the folders you opened, and those holding the current folder that you closed, instead of every folder in the library. <sub>by [@subwai](https://github.com/subwai) in [#243](https://github.com/subwai/prism/pull/243)</sub>
- Prism shows the folder tree about a second sooner when it opens a very large library from a cold start, as it now counts which photos' details are still to read after the window's first reads instead of before them. Until the count is ready, the activity panel's Photo details row shows the work under way rather than a number. <sub>by [@subwai](https://github.com/subwai) in [#247](https://github.com/subwai/prism/pull/247)</sub>

## 0.16.0

### Minor Changes

- The status bar's activity list now shows how many of the library's photos have had their details read, out of how many it has, with a progress bar and, while they are being read, roughly how long is left. Once every photo is done it says "All read". <sub>by [@subwai](https://github.com/subwai) in [#232](https://github.com/subwai/prism/pull/232)</sub>

### Patch Changes

- The status bar's activity list now counts each folder once while a view's read and the check of every folder run at the same time, rather than showing up to twice as many folders as the library holds. <sub>by [@subwai](https://github.com/subwai) in [#228](https://github.com/subwai/prism/pull/228)</sub>
- Photo details are read three times as fast in the background while Prism is the app in front, and as gently as before once you switch to another app. <sub>by [@subwai](https://github.com/subwai) in [#231](https://github.com/subwai/prism/pull/231)</sub>
- A library on a network share that is offline now opens and browses from what Prism already knows of it: the folder tree, grid, filmstrip, sorting, filters and the thumbnails made before all work, instead of the library saying its folder no longer exists. Reading folders, photo details and thumbnails waits for the share rather than failing over and over, and picks up, with a check for what changed, within a few seconds of the share coming back. <sub>by [@subwai](https://github.com/subwai) in [#237](https://github.com/subwai/prism/pull/237)</sub>
- A library on a network share keeps everything Prism knows of it when the share goes offline: folders, photos and their details are no longer forgotten if the connection drops while Prism is checking folders or just after a change, and a library that was a share's top folder is no longer emptied as the share disconnects. <sub>by [@subwai](https://github.com/subwai) in [#236](https://github.com/subwai/prism/pull/236)</sub>
- The status bar says **Share offline** while the network share a library is on can't be reached, and pointing at it says Prism is showing the catalog; the viewer says the share is offline instead of that a photo may be missing or unsupported. <sub>by [@subwai](https://github.com/subwai) in [#238](https://github.com/subwai/prism/pull/238)</sub>
- While photos' details are read in the background, Prism re-sorts large views far less often. A view sorted by name, size or a file date, without a search or a filter by camera, lens, tag or rating, no longer re-sorts as details come in, and the others re-sort every few seconds rather than every second. For a library of 1.8 million photos, that takes the views' sorting from about a third of a processor core to about a tenth by date taken, and a few percent by name. <sub>by [@subwai](https://github.com/subwai) in [#235](https://github.com/subwai/prism/pull/235)</sub>
- Photos whose details can't be read, such as a file that can't be opened, are now tried once and remembered, rather than tried again on every launch, so the status bar's Photo details row reaches "All read". It says how many couldn't be read, and they're tried again once the file changes, or with File › Reset Photo Details. A share that's offline doesn't count: its photos are tried again once it's back. <sub>by [@subwai](https://github.com/subwai) in [#234](https://github.com/subwai/prism/pull/234)</sub>
- Photos no longer flicker while Prism sorts a view again as their details come in. Thumbnails that moved to another row stayed on screen but went dark for a moment, and the selected photo, in the viewer and the status bar, could briefly show another photo before coming back. Now moved thumbnails stay as they are, and the selection only changes when you choose another photo. <sub>by [@subwai](https://github.com/subwai) in [#233](https://github.com/subwai/prism/pull/233)</sub>

## 0.15.0

### Minor Changes

- The status bar's indicator now spins while Prism works in the background, such as checking every folder for changes or reading photos' details, and pointing at it lists what is running, with counts. <sub>by [@subwai](https://github.com/subwai) in [#226](https://github.com/subwai/prism/pull/226)</sub>

### Patch Changes

- The weekly read of every folder now picks up where it left off when Prism is quit before it finishes, rather than starting over at the next launch, leaving the folders read since it began. On a large network share, it no longer reads every folder again at each launch until one read gets to the end. **File › Read Library Again** still reads every folder. <sub>by [@subwai](https://github.com/subwai) in [#227](https://github.com/subwai/prism/pull/227)</sub>
- A folder whose name ends in a dot or a space, which a network share lists but cannot open, is no longer read again at every launch while the folder holding it is unchanged. Opening it still shows that it cannot be read. <sub>by [@subwai](https://github.com/subwai) in [#224](https://github.com/subwai/prism/pull/224)</sub>

## 0.14.6

### Patch Changes

- Prism's catalog of your libraries takes about two fifths less disk space, as it keeps each photo's details once rather than twice. Photos moved or renamed outside Prism, or put back from the Trash, still keep their details without reading the file again, as do photos in a folder opened as a library of its own. The first launch after the update converts the catalog in seconds. <sub>by [@subwai](https://github.com/subwai) in [#219](https://github.com/subwai/prism/pull/219)</sub>
- A library's folder lists at once as Prism opens, even when the sidebar's tree has to be put together again from the catalog first, which before held the listing back by up to a second on a library of tens of thousands of folders. <sub>by [@subwai](https://github.com/subwai) in [#220](https://github.com/subwai/prism/pull/220)</sub>
- Reading a large library is many times faster again: each folder read looked through every photo in the library to find what the catalog already had of that folder, which on a library of two million photos made a first read take over an hour and the weekly full read over two. Each folder is now looked up on its own, in well under a millisecond. <sub>by [@subwai](https://github.com/subwai) in [#222](https://github.com/subwai/prism/pull/222)</sub>
- A view of every photo in the library now reads only the folders that changed since they were last read, as each launch's check does, rather than every folder, which on a large network share took several minutes each launch. Folders new to the library are read without first being checked, and a folder holding names that end in a dot or a space, which a network share lists but cannot look at, is no longer read again in full at every launch. Opening a folder and **View › Refresh** still read in full. <sub>by [@subwai](https://github.com/subwai) in [#218](https://github.com/subwai/prism/pull/218)</sub>
- Renaming a folder in Prism is instant however much it holds: its photos keep their thumbnails, details, covers and ratings, and nothing inside it is read from the disk again. Before, a folder of hundreds of thousands of photos on a network share took minutes to read again under its new name. Photos moved out of the way of a move to the Trash, and put back by Undo, go the same way. <sub>by [@subwai](https://github.com/subwai) in [#216](https://github.com/subwai/prism/pull/216)</sub>
- Prism's catalog of your libraries takes about a third less disk space, as it keeps each folder's path once rather than with every file. The first launch after the update converts it in a minute or less, even for a library of millions of files, and shows that it is upgrading meanwhile. <sub>by [@subwai](https://github.com/subwai) in [#213](https://github.com/subwai/prism/pull/213)</sub>
- Show a screen of thumbnails from a network share about twice as fast, by reading more photos at once than are decoded. <sub>by [@subwai](https://github.com/subwai) in [#223](https://github.com/subwai/prism/pull/223)</sub>
- Make thumbnails of photos on a network share several times faster, by reading each photo whole before decoding it. <sub>by [@subwai](https://github.com/subwai) in [#211](https://github.com/subwai/prism/pull/211)</sub>
- The sidebar's folder tree of a large library now shows without a pause: applying a library of 43,000 folders to the window takes about 5 ms rather than over 100 ms, so it no longer holds up a launch, a refresh or the keys while it does. Each folder's covers are read only once its tile is on show. The first launch after the update makes the tree's ready-made copy again, once. <sub>by [@subwai](https://github.com/subwai) in [#221](https://github.com/subwai/prism/pull/221)</sub>
- The sidebar's folder tree shows as soon as the window opens, even in libraries of tens of thousands of folders, instead of several seconds later. The gallery no longer waits for the tree either. <sub>by [@subwai](https://github.com/subwai) in [#208](https://github.com/subwai/prism/pull/208)</sub>
- While Prism reads a large library for the first time, the folder tree updates only the folders whose covers changed instead of reloading whole lists of folders, so the gallery's pages no longer wait behind the tree. <sub>by [@subwai](https://github.com/subwai) in [#210](https://github.com/subwai/prism/pull/210)</sub>
- Opening a library no longer reads every folder again in the background: only folders that something was added to, removed from or renamed in since the app last read them are read. On a large network share that turns minutes of work at each launch into a quick look at each folder. A file edited in place is picked up when you open its folder. <sub>by [@subwai](https://github.com/subwai) in [#212](https://github.com/subwai/prism/pull/212)</sub>
- Once a week, a launch reads every folder of the library again in full, catching changes the quicker check of only the folders that changed misses, such as photos edited in place or folders whose times a tool set back. **File › Read Library Again** does the same at once. <sub>by [@subwai](https://github.com/subwai) in [#215](https://github.com/subwai/prism/pull/215)</sub>
- Scroll a whole-library filmstrip, or a grid of a huge folder, with the mouse wheel or trackpad at the same speed as any other view, instead of many times faster. <sub>by [@subwai](https://github.com/subwai) in [#214](https://github.com/subwai/prism/pull/214)</sub>

## 0.14.5

### Patch Changes

- Opening a library after an update that upgrades its catalog no longer fails with "Photo backend did not start". The window says "Updating the catalog…" while it upgrades, and the upgrade itself takes under a minute on a catalog of two million photos, instead of seventeen. <sub>by [@subwai](https://github.com/subwai) in [#201](https://github.com/subwai/prism/pull/201)</sub>
- Folder covers near where you scroll are made ahead of time in folders of any size, so they appear as soon as their tiles scroll into view. <sub>by [@subwai](https://github.com/subwai) in [#188](https://github.com/subwai/prism/pull/188)</sub>
- The first read of a library now finds every folder and photo in it, including those inside folders you opened while it was reading, rather than leaving some for the next launch. <sub>by [@subwai](https://github.com/subwai) in [#205](https://github.com/subwai/prism/pull/205)</sub>
- The grid and filmstrip scroll all the way to their last photo however many they hold. A filmstrip of a whole library of almost two million photos used to stop about a tenth of the way in. <sub>by [@subwai](https://github.com/subwai) in [#207](https://github.com/subwai/prism/pull/207)</sub>
- Folders show the covers Prism stores as it reads them. A catalog from a version before folder covers were stored shows its folders without covers, so delete it to have Prism read the library again. <sub>by [@subwai](https://github.com/subwai) in [#204](https://github.com/subwai/prism/pull/204)</sub>
- Refreshing, or resetting the thumbnail cache, no longer shows "Unable to read this folder" when a change arrives at the same moment. <sub>by [@subwai](https://github.com/subwai) in [#199](https://github.com/subwai/prism/pull/199)</sub>
- Renaming a folder that holds the open one keeps that folder open under the new name, rather than sometimes going back to the top of the library. <sub>by [@subwai](https://github.com/subwai) in [#202](https://github.com/subwai/prism/pull/202)</sub>
- Folders the app has read to the end stay known as read in the folder tree when the folders around them change, and as soon as they are read, so their covers are no longer read from the disk again. <sub>by [@subwai](https://github.com/subwai) in [#193](https://github.com/subwai/prism/pull/193)</sub>
- Sorting by name in a view that includes subfolders now keeps each folder's photos together, folder by folder, instead of mixing photos with the same name from different folders. <sub>by [@subwai](https://github.com/subwai) in [#190](https://github.com/subwai/prism/pull/190)</sub>
- Thumbnails that are not cached yet are made for what the window shows, and appear as soon as they are, without each tile asking for its own. Opening a folder no longer waits for thumbnails that still have to be made. <sub>by [@subwai](https://github.com/subwai) in [#187](https://github.com/subwai/prism/pull/187)</sub>
- In the folder tree, the left arrow key closes an open folder the app has not read yet, as its arrow does, rather than moving to the folder above it. <sub>by [@subwai](https://github.com/subwai) in [#203](https://github.com/subwai/prism/pull/203)</sub>
- The folder tree's top row shows the library's covers, and opening a library no longer reads its folder from the disk to find them, which on a network share could open hundreds of folders. <sub>by [@subwai](https://github.com/subwai) in [#191](https://github.com/subwai/prism/pull/191)</sub>
- Opening a large library no longer keeps redrawing the gallery while Prism checks it for changes that aren't there, so its first photos appear sooner. <sub>by [@subwai](https://github.com/subwai) in [#206](https://github.com/subwai/prism/pull/206)</sub>

## 0.14.4

### Patch Changes

- Scrolling, the folder tree and folders' tiles keep answering while Prism reads a large library in the background. Before, each time a view of everything inside a large folder was brought up to date, which during a first read happens every few seconds, everything else the window asked for waited until it was done. <sub>by [@subwai](https://github.com/subwai) in [#183](https://github.com/subwai/prism/pull/183)</sub>
- Folders' tiles and the sidebar now show changes on disk, and renames, as soon as Prism is told of them, rather than sometimes only after a further change. Renaming a folder keeps any folder you have open inside it open, under its new name. <sub>by [@subwai](https://github.com/subwai) in [#184](https://github.com/subwai/prism/pull/184)</sub>
- Prism now opens straight to what it knows of your library, however slow your network share is, and even when it's offline. It no longer waits for the share to answer before showing the folder you had open, a folder you open, or a folder's preview: they show what Prism already knows at once and fill in as the share is read. On every launch, Prism now checks every folder of your library in the background, so changes made while it was closed, including deleted folders, show up without you opening each folder. <sub>by [@subwai](https://github.com/subwai) in [#182](https://github.com/subwai/prism/pull/182)</sub>

## 0.14.3

### Patch Changes

- Folder covers and the sidebar's arrows now show as soon as a folder appears, from what Prism already knows of your library, instead of each folder asking for them in turn, which on a large library or a network share could take a while. Covers still change as you add, remove, rename or replace photos. A folder with no photos of its own now shows those of the first folder inside it, by name, that has any, however deep they are, where before it showed those of the shallowest folder with photos, so a few folders of folders may show a different cover than before. <sub>by [@subwai](https://github.com/subwai) in [#179](https://github.com/subwai/prism/pull/179)</sub>
- What's on screen now comes first whenever Prism reads your disk or network share, ahead of everything it reads in the background, and thumbnails, folder covers and photo details no longer compete with each other for it. Thumbnails you scroll past before their turn are no longer made. In a folder of fewer than 1,000 photos and videos, or a filmstrip of fewer than 1,000, Prism now makes the thumbnails you haven't scrolled to yet in the background, nearest first, so they're ready when you get there. <sub>by [@subwai](https://github.com/subwai) in [#180](https://github.com/subwai/prism/pull/180)</sub>
- A rename that fails now always says why, even if you started renaming something else while it was under way. <sub>by [@subwai](https://github.com/subwai) in [#177](https://github.com/subwai/prism/pull/177)</sub>

## 0.14.2

### Patch Changes

- The sidebar's folders show and open at once, however large the library and however slow its disk: Prism shows every folder it already knows of, opening a folder or expanding all of them no longer waits for each folder to be read, and folders found or changed on disk appear as they are read. <sub>by [@subwai](https://github.com/subwai) in [#174](https://github.com/subwai/prism/pull/174)</sub>
- A new name now shows the moment you rename something, in the grid, filmstrip, reader and sidebar, instead of after the file on a network share has been renamed. Stars you choose already showed at once; now they show the same in every place, and pressing several rating keys in a row always ends on the last one. If a rating or rename fails, the old one shows again, and the rename dialog comes back with what you typed and says why. <sub>by [@subwai](https://github.com/subwai) in [#176](https://github.com/subwai/prism/pull/176)</sub>

## 0.14.1

### Patch Changes

- Thumbnails hold up better on a busy network share: ones already cached show at once when scrolled back to, reading folders no longer holds them up, and a tile keeps its icon until its picture has loaded rather than going empty or showing a broken image. Folders in the sidebar get their arrow once they are known to hold folders, rather than all starting with one that then goes. <sub>by [@subwai](https://github.com/subwai) in [#169](https://github.com/subwai/prism/pull/169)</sub>
- Prism no longer waits on its loading screen for every folder the sidebar had open: the window shows at once, and the folders fill in as they are read. <sub>by [@subwai](https://github.com/subwai) in [#169](https://github.com/subwai/prism/pull/169)</sub>
- Opening a large library again is much quicker. Finding what a folder holds read the whole library each time, which held up everything else the window asked for, and thumbnails already made are now shown without asking the folder's catalog for each one. <sub>by [@subwai](https://github.com/subwai) in [#171](https://github.com/subwai/prism/pull/171)</sub>
- Scrolling, opening folders and inspecting them stay quick while Prism reads a large library: what the window shows is read from the library's catalog beside the reading and writing it does in the background, rather than waiting its turn behind it. <sub>by [@subwai](https://github.com/subwai) in [#173](https://github.com/subwai/prism/pull/173)</sub>
- Prism now keeps up to 5 GB of thumbnails, ten times as many as before, so a large library shows them without making them again. Keeping the cache within that limit no longer reads through every thumbnail, and the thumbnails already made are kept as Prism sorts them into its new layout. <sub>by [@subwai](https://github.com/subwai) in [#172](https://github.com/subwai/prism/pull/172)</sub>

## 0.14.0

### Minor Changes

- Prism’s Trash on a network share now shows in the sidebar once it holds anything. Its page lists each move to it, newest first, with the folder and filters it came from and what it holds, and offers Put Back, Delete Permanently, and Empty Trash. <sub>by [@subwai](https://github.com/subwai) in [#163](https://github.com/subwai/prism/pull/163)</sub>
- Where Prism can’t keep a Trash on a network share, such as a read-only one, moving matches to the Trash now deletes them permanently instead of refusing, and says so first: the toolbar button carries a warning, the sheet names it in red, and its button waits for you to tick “I understand these can’t be recovered”. There is no Undo for it. <sub>by [@subwai](https://github.com/subwai) in [#167](https://github.com/subwai/prism/pull/167)</sub>

### Patch Changes

- When the open folder is moved, renamed or deleted, Prism says it no longer exists, with buttons to try again or choose another folder, instead of showing a file system error above an empty gallery. Putting the folder back shows it again. <sub>by [@subwai](https://github.com/subwai) in [#162](https://github.com/subwai/prism/pull/162)</sub>
- Thumbnails keep the wide colours of iPhone and camera photos instead of looking duller than the photo they open into, a photo cut short still gets a thumbnail of what can be read, transparent TIFFs open faster, and thumbnails already made appear sooner while new ones are being made. <sub>by [@subwai](https://github.com/subwai) in [#165](https://github.com/subwai/prism/pull/165)</sub>
- Once an update has downloaded, Prism says so in a toast with a button to restart into it, or to put it off until the next launch. <sub>by [@subwai](https://github.com/subwai) in [#166](https://github.com/subwai/prism/pull/166)</sub>

## 0.13.0

### Minor Changes

- Move matches to Trash now moves what the sheet shows to the Trash once you confirm, rescued photos first, showing how far it has got. A toast then says what moved, with Undo for twenty seconds, which puts everything back where it was. Where a disk has no Trash, as a network share may not, the move stops there and deletes nothing. <sub>by [@subwai](https://github.com/subwai) in [#157](https://github.com/subwai/prism/pull/157)</sub>
- On a network share, which has no Trash of its own, Move matches to Trash moves them to Prism’s Trash instead: a hidden `.prism-trash` folder at the top of the share, where they stay until emptied. Undo puts them back from there. <sub>by [@subwai](https://github.com/subwai) in [#159](https://github.com/subwai/prism/pull/159)</sub>
- ⌘Z puts back the last move to the Trash, even after its toast has gone, and what Undo puts back shows in a toast of its own, saying how many items came back. <sub>by [@subwai](https://github.com/subwai) in [#160](https://github.com/subwai/prism/pull/160)</sub>

### Patch Changes

- Letting go of an arrow key held down in a preview or the filmstrip now shows the last photo straight away, instead of after a short pause. <sub>by [@subwai](https://github.com/subwai) in [#156](https://github.com/subwai/prism/pull/156)</sub>

## 0.12.5

### Patch Changes

- Option-double-clicking a photo while the app is busy no longer leaves the viewer thinking it is still fitted to the window, which made the next Option-double-click do nothing. <sub>by [@subwai](https://github.com/subwai) in [#151](https://github.com/subwai/prism/pull/151)</sub>
- Check for Updates says what it found in a toast that goes by itself, rather than a dialog, and Restart to Update reopens the window on the page it showed. <sub>by [@subwai](https://github.com/subwai) in [#149](https://github.com/subwai/prism/pull/149)</sub>

## 0.12.4

### Patch Changes

- The reader opens on its first page again, rather than sometimes on the second or the last, and no longer counts the last page as the one showing before the pages have loaded. <sub>by [@subwai](https://github.com/subwai) in [#147](https://github.com/subwai/prism/pull/147)</sub>

## 0.12.3

### Patch Changes

- Pressing the arrow keys quickly in a preview or the filmstrip now moves as many photos as you pressed, even while the app is busy, instead of sometimes stopping one short. <sub>by [@subwai](https://github.com/subwai) in [#137](https://github.com/subwai/prism/pull/137)</sub>
- Turning pages quickly in the reader while the app is busy no longer leaves a blank gap below a page. <sub>by [@subwai](https://github.com/subwai) in [#145](https://github.com/subwai/prism/pull/145)</sub>

## 0.12.2

### Patch Changes

- When a search or filter hides the photo chosen in the filmstrip, the viewer now shows the first match instead of going blank, and goes back to the chosen photo once it is shown again. <sub>by [@subwai](https://github.com/subwai) in [#132](https://github.com/subwai/prism/pull/132)</sub>
- A photo shown full screen now reaches the edges of the screen, as a video does, rather than keeping a margin above and below it. <sub>by [@subwai](https://github.com/subwai) in [#129](https://github.com/subwai/prism/pull/129)</sub>
- The window's close, minimize and full-screen buttons now sit where they do in other Mac apps, rather than a point higher and further left. <sub>by [@subwai](https://github.com/subwai) in [#130](https://github.com/subwai/prism/pull/130)</sub>

## 0.12.1

### Patch Changes

- Resizing the filmstrip keeps the photos you were looking at in view. The photo in the middle of the strip stays in the middle as the thumbnails grow or shrink, and a strip scrolled to either end stays there. <sub>by [@subwai](https://github.com/subwai) in [#127](https://github.com/subwai/prism/pull/127)</sub>

## 0.12.0

### Minor Changes

- Reopening Prism takes you back to where you left off: the window's size and place, the grid, filmstrip or reader and sort order you used, the folder you were in, and whether videos play muted. <sub>by [@subwai](https://github.com/subwai) in [#125](https://github.com/subwai/prism/pull/125)</sub>

### Patch Changes

- Full screen now grows the photo, video or reader out from its place before the window moves to a desktop of its own, so the rest of the app no longer jumps or flashes on the way, and a video reaches the edges of the screen. <sub>by [@subwai](https://github.com/subwai) in [#124](https://github.com/subwai/prism/pull/124)</sub>
- A HEIC photo no longer shifts slightly as the viewer swaps its thumbnail for the photo. Its thumbnail is now made from the same picture the viewer shows, so thumbnails are made again once after updating. <sub>by [@subwai](https://github.com/subwai) in [#126](https://github.com/subwai/prism/pull/126)</sub>
- Typing in the search no longer makes its suggestions flicker, and the one that matches stays highlighted, so Enter chooses it. <sub>by [@subwai](https://github.com/subwai) in [#123](https://github.com/subwai/prism/pull/123)</sub>
- A photo's thumbnail, while the photo loads, and a video now cast the same shadow as the photo, which is softer and no longer bands. <sub>by [@subwai](https://github.com/subwai) in [#121](https://github.com/subwai/prism/pull/121)</sub>

## 0.11.0

### Minor Changes

- Copy the path of a photo, video or folder from its right-click menu. <sub>by [@subwai](https://github.com/subwai) in [#119](https://github.com/subwai/prism/pull/119)</sub>
- The thumbnail, folder cover and page size sliders, and the sidebar's and filmstrip's widths, stay as you set them after reloading or reopening the app, and so do the folders you opened in the sidebar. <sub>by [@subwai](https://github.com/subwai) in [#118](https://github.com/subwai/prism/pull/118)</sub>
- Drag the top edge of the filmstrip to make its thumbnails bigger or smaller, and double-click it to go back. The sidebar's edge goes back to its usual width on a double-click too. <sub>by [@subwai](https://github.com/subwai) in [#114](https://github.com/subwai/prism/pull/114)</sub>

## 0.10.0

### Minor Changes

- Rate photos, videos and folders from one to five stars: press 1 to 5, or click the stars in the status bar, the viewer, a photo's preview or a folder's preview, and choose the same rating again, or press 0, to take it away. The search field filters by rating: at least or at most a number of stars, or unrated. Photos keep their rating in the file, where Lightroom, Bridge and Windows Explorer read it too. <sub>by [@subwai](https://github.com/subwai) in [#104](https://github.com/subwai/prism/pull/104)</sub>
- The status bar says how many files in the folder Prism can't show, such as documents or formats it doesn't support, so a file no view shows never goes unnoticed. <sub>by [@subwai](https://github.com/subwai) in [#108](https://github.com/subwai/prism/pull/108)</sub>

### Patch Changes

- Thumbnails already made show the moment a folder, the sidebar or a reload does, instead of a moment later. <sub>by [@subwai](https://github.com/subwai) in [#97](https://github.com/subwai/prism/pull/97)</sub>
- Renaming a photo, video or folder only to change its capitalization, in Prism or in Finder or File Explorer, shows it once under its new name, rather than under both names until the folder is read again. <sub>by [@subwai](https://github.com/subwai) in [#73](https://github.com/subwai/prism/pull/73)</sub>
- Copying many files into a folder no longer has every folder cover on screen read again over and over; only the covers of the folders holding the new files are. <sub>by [@subwai](https://github.com/subwai) in [#92](https://github.com/subwai/prism/pull/92)</sub>
- Folder covers in the sidebar and grid, and thumbnails just made, show as soon as they are ready, rather than up to a third of a second later. <sub>by [@subwai](https://github.com/subwai) in [#98](https://github.com/subwai/prism/pull/98)</sub>
- Reading photo details in the background no longer uses a little more memory the longer Prism stays open, as it did while thumbnails were being made. <sub>by [@subwai](https://github.com/subwai) in [#72](https://github.com/subwai/prism/pull/72)</sub>
- Making thumbnails of videos and HEIC photos no longer uses a little more memory with each one, over a long session. <sub>by [@subwai](https://github.com/subwai) in [#84](https://github.com/subwai/prism/pull/84)</sub>
- The filmstrip opens at once on a HEIC photo, showing its thumbnail until the full photo is ready, instead of waiting for it. <sub>by [@subwai](https://github.com/subwai) in [#99](https://github.com/subwai/prism/pull/99)</sub>
- Closing a preview always goes back to where it was opened from, rather than sometimes leaving an extra step in history when something else changed as it opened. <sub>by [@subwai](https://github.com/subwai) in [#74](https://github.com/subwai/prism/pull/74)</sub>
- **File › Reset Photo Details** no longer freezes the window while it forgets the details of a large library. <sub>by [@subwai](https://github.com/subwai) in [#77](https://github.com/subwai/prism/pull/77)</sub>
- Photos and folders are chosen as soon as the mouse button goes down, so a rating key pressed before letting go rates the one just clicked. <sub>by [@subwai](https://github.com/subwai) in [#113](https://github.com/subwai/prism/pull/113)</sub>
- The loading screen's label no longer jumps sideways as Prism opens. <sub>by [@subwai](https://github.com/subwai) in [#112](https://github.com/subwai/prism/pull/112)</sub>
- The welcome screen shows Prism's mark, folder rows turn their disclosure arrow as they open, the folder preview's footer matches the gallery's status bar, and the list of what could not be read marks each item with a warning icon. <sub>by [@subwai](https://github.com/subwai) in [#95](https://github.com/subwai/prism/pull/95)</sub>
- TIFF photos open in the viewer and the reader, rather than only showing their thumbnail and saying the format is unsupported. <sub>by [@subwai](https://github.com/subwai) in [#107](https://github.com/subwai/prism/pull/107)</sub>
- Folders with many files that can't be read, as on a network share that drops out, no longer slow the view down as it updates; the list of them is read when **Show details** opens it. <sub>by [@subwai](https://github.com/subwai) in [#91](https://github.com/subwai/prism/pull/91)</sub>

## 0.9.1

### Patch Changes

- A photo open in the viewer updates when its file changes on disk, rather than the viewer sometimes closing, and a photo saved in place by an editor shows its final version rather than a half-written one. ([#66](https://github.com/subwai/prism/pull/66)) Thanks [@subwai](https://github.com/subwai)!
- Deleting a folder along with files inside it removes all of them from the library, whatever order the changes arrive in. ([#64](https://github.com/subwai/prism/pull/64)) Thanks [@subwai](https://github.com/subwai)!
- A folder whose contents couldn't be saved to the library is read again, rather than left out of search and filters until Prism restarts. ([#64](https://github.com/subwai/prism/pull/64)) Thanks [@subwai](https://github.com/subwai)!

## 0.9.0

### Minor Changes

- Add **Check for Updates…** to the menu, which says whether a newer version is out and shows an update downloading. ([#49](https://github.com/subwai/prism/pull/49)) Thanks [@subwai](https://github.com/subwai)!

### Patch Changes

- Clicking a photo in the viewer takes focus from the search field, so the arrow keys browse photos again. ([#47](https://github.com/subwai/prism/pull/47)) Thanks [@subwai](https://github.com/subwai)!

## 0.8.0

### Minor Changes

- Show HEIC photos, as iPhones take them, on macOS and Windows. Windows needs the HEIF Image Extensions and HEVC Video Extensions from the Microsoft Store to read them, and the viewer says so when they're missing. ([#31](https://github.com/subwai/prism/pull/31)) Thanks [@subwai](https://github.com/subwai)!
- Browse, search, sort and filter libraries of millions of photos without the window slowing down. Folders show what Prism already knows of them at once and fill in as they're read, and photo details such as the camera and date taken are read gently in the background, on-screen photos first, so filters and the sort by date taken cover the whole library. ([#42](https://github.com/subwai/prism/pull/42)) Thanks [@subwai](https://github.com/subwai)!
- Filter from the search field: it suggests photo or video, cameras, lenses and tags as you type, and chosen ones become chips you can combine, replacing the filter button's menus. ([#33](https://github.com/subwai/prism/pull/33)) Thanks [@subwai](https://github.com/subwai)!

### Patch Changes

- HEIC photos open faster on Windows, and opening them no longer fills the thumbnail cache with full-size copies. ([#36](https://github.com/subwai/prism/pull/36)) Thanks [@subwai](https://github.com/subwai)!
- Keep the photo index across updates, rather than reading every library's photo details again when its layout changes. This update reads them once more, as the index moves to its new layout. ([#45](https://github.com/subwai/prism/pull/45)) Thanks [@subwai](https://github.com/subwai)!

## 0.7.0

### Minor Changes

- Filter a folder by the camera or lens its photos were taken with, or by their tags: the keywords Windows Explorer, Lightroom and other editors save in photos. The funnel button beside the sort shows the filters, and while they are shown, searching finds photos by their tags too. A photo's preview also shows its camera settings, such as focal length, aperture, shutter speed and ISO, and its tags. ([#19](https://github.com/subwai/prism/pull/19)) Thanks [@subwai](https://github.com/subwai)!
- Sort by **Date Taken**, from the camera data inside photos. Prism reads each photo's camera data once and keeps it between sessions, so the next time a folder sorts by date taken it skips reading the photos. **File › Reset Photo Details** reads them all again. ([#17](https://github.com/subwai/prism/pull/17)) Thanks [@subwai](https://github.com/subwai)!
- Folders open at once after a restart: Prism remembers what each folder held, shows that straight away, and then catches up with photos added, removed or edited while it was closed. ([#18](https://github.com/subwai/prism/pull/18)) Thanks [@subwai](https://github.com/subwai)!

### Patch Changes

- In a photo or video preview, the controls and the pointer now fade away while the pointer rests, as they already did in full screen. ([#26](https://github.com/subwai/prism/pull/26)) Thanks [@subwai](https://github.com/subwai)!
- Switch folders and views at once, with a spinner while a folder loads for the first time. ([#29](https://github.com/subwai/prism/pull/29)) Thanks [@subwai](https://github.com/subwai)!
- Redraw less of the window as photos load and as you browse. ([#28](https://github.com/subwai/prism/pull/28)) Thanks [@subwai](https://github.com/subwai)!
- Opening a folder that holds one you've already opened no longer lists its photos again from the start: Prism shows what it has listed straight away and reads only the rest from the disk. Opening a folder inside one you've already opened shows it at once. Very large libraries also load faster, from memory and after a restart. ([#27](https://github.com/subwai/prism/pull/27)) Thanks [@subwai](https://github.com/subwai)!
- Thumbnails of photos on a network share or an external disk are kept when it reconnects, rather than made again. Prism also removes the caches older versions left behind once they go unused for a month. ([#22](https://github.com/subwai/prism/pull/22)) Thanks [@subwai](https://github.com/subwai)!
- The warning that some items in a folder could not be read can now be dismissed, and **Show details** lists each item with the reason, however many there are. **Copy all** copies the list for a bug report. ([#25](https://github.com/subwai/prism/pull/25)) Thanks [@subwai](https://github.com/subwai)!

## 0.6.1

### Patch Changes

- Recursive views, such as the filmstrip, list folders on network shares several times faster, reading many folders at once. ([#15](https://github.com/subwai/prism/pull/15)) Thanks [@subwai](https://github.com/subwai)!
- In the grid, Shift-Space on a folder previews its cover photo or video, and closes the preview again. ([#13](https://github.com/subwai/prism/pull/13)) Thanks [@subwai](https://github.com/subwai)!
- Browsing photos with the arrow keys in a photo opened from a folder preview no longer flashes the folder's grid over the photo. ([#10](https://github.com/subwai/prism/pull/10)) Thanks [@subwai](https://github.com/subwai)!
- Gallery cards show their name over the picture, beside an icon for a folder, photo or video, instead of below it. An empty folder says so in the middle of its card. ([#14](https://github.com/subwai/prism/pull/14)) Thanks [@subwai](https://github.com/subwai)!
- A folder with no photos or videos of its own now takes its cover from the first folder inside it that has some, however deep, instead of showing a plain folder icon. ([#4](https://github.com/subwai/prism/pull/4)) Thanks [@subwai](https://github.com/subwai)!
- Downloads on the releases page are now named after Prism, such as `prism-0.6.1-mac-arm64.dmg`. ([#12](https://github.com/subwai/prism/pull/12)) Thanks [@subwai](https://github.com/subwai)!
- Going back to a large folder, or switching between grid and filmstrip, no longer reads every photo in it again: folders you have already opened show at once, and stay up to date as files change. ([#9](https://github.com/subwai/prism/pull/9)) Thanks [@subwai](https://github.com/subwai)!
- While a large folder is still being read, the status bar counts what it has found so far, such as "1,234 photos so far…", instead of only saying "Reading folder…". ([#7](https://github.com/subwai/prism/pull/7)) Thanks [@subwai](https://github.com/subwai)!
- Folders on a network share no longer show up more than once after the share reconnects, and ([#6](https://github.com/subwai/prism/pull/6)) Thanks [@subwai](https://github.com/subwai)!
  Prism keeps noticing changes in them after the share drops or the Mac sleeps.
- Keys without Shift now get around and keys with Shift work the photo or video shown: Space opens and closes the preview, Left and Right always move between photos and videos, and Shift-Space plays and pauses, Shift-Left and Shift-Right skip, and Shift-M mutes. If you rebound any of these in your keybindings.json, check they still do what you want. ([#11](https://github.com/subwai/prism/pull/11)) Thanks [@subwai](https://github.com/subwai)!

  The preview now belongs to the grid alone: the filmstrip and the reader already show photos large, so Space, Enter and double-clicking there no longer open one over them.

- A focused slider's knob now turns the accent colour along with its bar, instead of staying grey. ([#14](https://github.com/subwai/prism/pull/14)) Thanks [@subwai](https://github.com/subwai)!
- Sorting by date or size no longer reads the whole folder again: Prism fills in the dates and sizes of what it has already found, and keeps the photos on screen while it does. ([#16](https://github.com/subwai/prism/pull/16)) Thanks [@subwai](https://github.com/subwai)!
- Folder covers no longer stay out of date when photos arrive in a folder while Prism is reading it, such as during a copy. ([#8](https://github.com/subwai/prism/pull/8)) Thanks [@subwai](https://github.com/subwai)!
- A video browsed quickly past in a preview no longer keeps playing unseen, and heard, after moving on or closing the preview. ([#10](https://github.com/subwai/prism/pull/10)) Thanks [@subwai](https://github.com/subwai)!

## 0.6.0

### Minor Changes

- A third view, the reader, shows a folder's photos one below the other, in full, for reading comics and scanned books. It scrolls as a web page does, with the trackpad, Up and Down, Space and Page Up and Down, while Left and Right turn to the next or previous page. It shows only the photos in the folder itself, not its videos or subfolders, and the status bar names the page at the top. A slider in the status bar sets how wide pages are. Like the viewer, it has controls along the top for turning pages, a slideshow that turns a page at a time, and full screen, which double-clicking a page or Cmd-Shift-F also enters. Cmd-G (Ctrl-G on Windows and Linux) and View > Switch View, which replaces Switch Grid/Filmstrip, now step through all three views. ([`52ce4bc`](https://github.com/subwai/prism/commit/52ce4bcaf93a56f1b43108282c20e0aeadf93ae8)) Thanks [@subwai](https://github.com/subwai)!

### Patch Changes

- Double-clicking a photo or video in the preview or the filmstrip shows it full screen, and double-clicking again brings it back; Option-double-click (Alt on Windows and Linux) now switches a photo between fit and actual size. In full screen, the controls and the pointer hide after two seconds without moving the mouse, unless it rests on the controls, and come back as soon as it moves. ([`f2c5e3f`](https://github.com/subwai/prism/commit/f2c5e3fc1c3d099dc36b80b70de897c69e0815b6)) Thanks [@subwai](https://github.com/subwai)!
- Prism is now licensed under the GNU General Public License v3.0, and the license text ships with the app. ([`7ee6a48`](https://github.com/subwai/prism/commit/7ee6a48a55c233efb49abd76f441ff2e4895a1c0)) Thanks [@subwai](https://github.com/subwai)!
- The badge above the folders in the sidebar says Network when the open folder is on a network share, such as an SMB or NFS drive, rather than always Local. ([`29c97ce`](https://github.com/subwai/prism/commit/29c97cef7bff34a7a3229758ebcb1e65c2dca3d0)) Thanks [@subwai](https://github.com/subwai)!
- Prism checks for updates without a GitHub token, now that its repository is public. ([#1](https://github.com/subwai/prism/pull/1)) Thanks [@subwai](https://github.com/subwai)!
- A photo that changes on disk while it is open now always updates on screen. Before, it could keep showing the old version if Prism read the file again, such as to make its thumbnail, before it noticed the change. ([`207f4a0`](https://github.com/subwai/prism/commit/207f4a04f24c54906851947f0dc5fa6e4177502b)) Thanks [@subwai](https://github.com/subwai)!

## 0.5.0

### Minor Changes

- d667a8e: Rename photos, videos and folders from the right-click menu. The name before the extension starts selected, a name already in use is refused rather than replaced, and renaming the folder you are in keeps it open under its new name.
- 7716c83: The app is now called Prism, with the original Prism's icon, and updates from the `subwai/prism` repository. Its new app ID means existing installations don't update to it: install this version by hand. Settings and thumbnails start fresh.

### Patch Changes

- ef44413: Works better with screen readers and the keyboard. F2, or File > Rename…, renames the selected photo, video or folder, and Shift-F10, or the menu key, opens its right-click menu just below it. Going to another folder or view from the toolbar keeps focus in the grid. Screen readers hear each item's position in the folder, whether it is a folder or a video, which photo the viewer moves to, and the video's time as you scrub.

  Screen readers announce each button's keyboard shortcut. With Increase Contrast on, faint labels, lines and fills are stronger; with Reduce Transparency on, the window's content is opaque; and in Windows high contrast themes, what is selected or pressed is outlined.

- d667a8e: Shift-F switches between fit and actual size wherever focus is, not only after clicking the photo.
- 04436c4: Prism now runs on Electron 45, with Chromium 156 and Node 24.22.
- 6c23d08: Large and deeply nested folders open and scroll faster: thumbnails are cached by file rather than path and made with more of the CPU, the folder's worker talks to the window directly, and covers and listings load only while shown. The sidebar no longer collapses after reading many folders, the thumbnail size stays put between folders, and Back closes a preview.
- 945541c: A slider under the sidebar sizes its folder covers, as the grid's slider sizes thumbnails, in place of the footer's Local badge. Double-clicking either slider resets it, and dragging one snaps to its default until held there for a moment.
- b469397: Shift-Cmd-F (Shift-Ctrl-F on Windows and Linux), or the new button in the viewer's toolbar, shows just the photo or video full screen, and Escape brings it back. The whole window still goes full screen with Ctrl-Cmd-F (F11 on Windows and Linux).
- b469397: Keyboard shortcuts work as in VS Code: the defaults ship in a file of their own, which File > Default Keyboard Shortcuts shows, and yours go in `keybindings.json` (File > Keyboard Shortcuts…), applied on top as soon as you save. Rules that cannot be used are pointed out, and the rest still apply.
- 6be7a99: The loading screen now shows the prism from the app icon, and the icon itself is glossier and midnight blue.
- 6be7a99: On macOS, Prism's icon now has the rounded-square shape and margins of other Mac apps.
- d667a8e: M mutes and unmutes the video you are watching.
- ddcc08b: The thumbnail size and playback sliders, and the dot beside the status bar's count, are drawn in the same grey as the icons around them rather than in the accent.
- b6a5760: Folders in the sidebar slide open and closed, and show a folder icon while their cover loads. The folder or photo the keyboard is on fills with the accent instead of showing an outline, in the sidebar and in the grid and filmstrip.
- b469397: Videos no longer jump as they start playing: the viewer keeps the previous photo or video on screen until the next video's first frame is ready, then shows that frame rather than a thumbnail from further in.
- d14a377: Buttons, selections and focus rings take on the accent colour you chose for your system, on macOS and Windows, and follow it when you change it; where the system has none, Prism uses macOS's blue. Errors, such as a name already in use when renaming, show in red, and controls share one focus ring and one icon size.
- d667a8e: Cmd-G (Ctrl-G on Windows and Linux) switches between the grid and the filmstrip.
- 04436c4: Once an update has downloaded, the Prism menu offers Restart to Update, with a "1 Update" badge on macOS 14 and up. On Windows it is in the File menu.
- b469397: Videos take the keys a video player would. Space plays and pauses, and Shift-Space now opens and closes the preview. Left and Right still browse until you play, pause, click, seek or scrub a video; from then on they skip five seconds, and Shift-Left and Shift-Right move to the previous or next item.
- 99084b6: Moving between videos no longer flickers dark: the viewer keeps the previous photo or video on screen until the next video has a frame of its own to show, rather than its poster, which could paint late and looked darker than the video.

## 0.4.0

### Minor Changes

- 7fbc8ca: Show and play videos (MP4, M4V, MOV and WebM) alongside photos, with thumbnails, playback controls, and shortcuts: Shift-Space to play or pause, and Shift-Left or Shift-Right to skip five seconds. Slideshows play each video to the end before moving on.
- 7fbc8ca: Keep the open folder up to date as files change on disk: added, removed, renamed and edited photos and videos, and new or removed folders, appear without refreshing, and an edited photo that is open in the viewer updates in place.

### Patch Changes

- 7fbc8ca: Folder covers prefer photos over videos, and skip files that have no picture, such as a damaged video, instead of showing a generic file icon.
- 7fbc8ca: Add File › Reset Thumbnail Cache, which deletes the saved thumbnails and makes them again.
- 7fbc8ca: Right-click a photo, video or folder to reveal it in Finder, File Explorer, or your file manager on Linux.

## 0.3.1

### Patch Changes

- d977be8: Keep the current photo on screen while the next one loads when browsing quickly with the arrow keys, instead of flashing a loading label, and show the shimmering loading label when a photo opens before its thumbnail is ready.

## 0.3.0

### Minor Changes

- 38fa256: Give the window a native macOS look with a hidden title bar, a translucent sidebar, square photo thumbnails, the Public Sans typeface and a shimmering loading label, built on a new reusable design-system package, reopen the last folder on launch, and add an application menu with consistent keyboard shortcuts, keyboard navigation in the sidebar and shortcut tooltips.
- 26cef5e: Add a photo browser with route-based folder navigation, virtualized grid and filmstrip views, shallow folder previews, and on-demand thumbnails.
- dc249ae: Add a typed photo API with incremental directory scans, shallow folder covers, and cancellable cached thumbnails in an Electron utility process.
- c1cff7f: Zoom and pan photos in the viewer: pinch or ⌘-scroll to zoom, scroll or drag to pan, and double-click to switch between fit and actual size.

### Patch Changes

- 440f377: Fix macOS release builds waiting for an interactive certificate trust prompt, and update electron-builder to fix temporary keychain password handling.

## 0.2.0

### Minor Changes

- a327cb6: Add automatic updates and GitHub Releases builds for macOS, Windows, and Linux.
