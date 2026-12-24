# file-tags

Reads and writes the rating, keywords and site counts that photos and videos keep in their own
files: the videos MP4, MOV and M4V, and WebM and MKV, and the photos listed under
[A photo's tags](#a-photos-tags). It is plain TypeScript with no dependencies but Node's own
modules, and runs in Node as it is, which strips the types.

## What it is for

Every photo and video should carry its own rating, keywords and site counts, inside the file, so
they stay with it wherever it is copied and any program can read them. This package does that for
every format Prism shows, with no sidecar file, a second file beside the photo that holds its tags.
It refuses a file laid out in a way it can't change safely; [A photo's tags](#a-photos-tags) says
which photos those are, and [ExifTool](#exiftool-for-the-photos-it-refuses) can take over for them.

**Programs outside this repository use it too.** They write tags that Prism then reads, so some of
what it exports, such as writing keywords and site counts, has no caller here. That code is in
use: don't remove it as unused or to simplify, and don't change what a function takes or gives
without need.

**It stands on its own.** It depends on nothing else in the repository, including its
`tsconfig.json` and `vitest.config.ts`, and uses Node's built-ins only, so that other programs can
use it as it is. It carries its own `.oxlintrc.json` and `.oxfmtrc.json`, Prism's rules less
React's. oxlint takes the nested config in place of the root's, and allows `options` only at the
root, so Prism's `denyWarnings` comes from there.

## Installing it elsewhere

It isn't on npm. Install it from this repository's `file-tags-package` branch:

```sh
pnpm add github:subwai/prism#file-tags-package
```

That branch holds only the package, compiled to JavaScript with its types, because Node doesn't
strip types from files in `node_modules`. The File Tags Package workflow builds it with
`build:installable` and adds a commit whenever the package changes on `main`. A program stays on
the commit in its lockfile until it runs `pnpm update @prism/file-tags`, so the branch is never
rewritten or deleted.

## API

Everything is exported from `src/index.ts`.

| Export                                                              | What it does                                                                                            |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `readFileTags(file)`                                                | Resolves with `{ rating?, isRatedBySite, keywords, siteCounts? }`.                                      |
| `writeFileTags(file, { rating?, source?, keywords?, siteCounts? })` | Makes every change given in one edit, then reads the tags back to check them.                           |
| `hasTagsInFile(file)`                                               | Whether the file's extension is one of those below.                                                     |
| `canTagPhoto(photo)`                                                | Whether the photo's extension is one whose tags are read and written.                                   |
| `readPhotoTags(photo)`                                              | Resolves with the photo's tags, as `readFileTags` does for a video.                                     |
| `writeNewPhotoWithTags({ photo, newFile, changes })`                | Writes a new photo that is `photo` with the changes `writeFileTags` takes, and checks it.               |
| `writePhotoRating(file, rating)`                                    | Writes a photo's rating in place, if it can, and says which bytes it changed or why it can't.           |
| `readPhotoTagsWithFallback(photo, { exifTool })`                    | As `readPhotoTags`, and [with ExifTool](#exiftool-for-the-photos-it-refuses) if that refuses the photo. |
| `writeNewPhotoWithFallback({ photo, newFile, changes, exifTool })`  | As `writeNewPhotoWithTags`, and with ExifTool if that refuses the photo.                                |
| `readXmpSiteCounts(packet)`                                         | The site counts in an XMP packet, from any file that keeps XMP, such as a photo.                        |
| `TagsError`                                                         | What changes or files it can't write safely are refused with. Nothing in the file was changed.          |
| `NewPhoto`                                                          | What `writeNewPhotoWithTags` takes.                                                                     |
| `ExifToolFallback`                                                  | Where ExifTool is, for the two functions that can use it.                                               |
| `Stars`, `RatingSource`, `SiteCounts`, `FileTags`, `TagChanges`     | The types of the above.                                                                                 |
| `PhotoRatingWrite`, `ByteRange`                                     | What `writePhotoRating` did, and a run of bytes it changed.                                             |
| `planPhotoRating({ name, file, size, rating })`                     | Works out the bytes a rating in place would change, with what is there now, writing nothing.            |
| `PhotoRatingPlan`, `ByteChange`, `PhotoToRate`                      | What `planPhotoRating` takes and gives, and one run of bytes with its old and new contents.             |
| `PositionedFile`                                                    | What a file is read through: Node's `FileHandle`, or anything that reads and writes as it does.         |

`writeFileTags` leaves what a call leaves out as it is:

- `rating` is 1 to 5, or `null` to take the rating out.
- `source` is `'user'`, the default, or `'site'`, which marks the rating as a site's. A source
  goes with a rating, so `TagChanges` doesn't allow one on its own, and a call that gives one
  anyway, from JavaScript or through a cast, is refused.
- `keywords` replaces the keywords, or takes them out with `[]`. Each is kept once whatever its
  case. A WebM or MKV file can't hold a keyword with a NUL character or half of a surrogate pair,
  such as an emoji cut in two: one is refused, along with the rest of the call.
- `siteCounts` is what the site a file came from counted of it:
  `{ likeCount?, dislikeCount?, viewCount?, approvalPercent?, countedAt }`. It replaces the whole
  set, so a count left out is taken out of the file, and `null` takes them all out. Ratings and
  keywords never change them. The counts are whole numbers of 0 or more, `approvalPercent` the
  share of votes that were likes, from 0 to 100, and `countedAt` a valid `Date`, kept to the
  second. Anything else is refused, along with the rest of the call.

`readFileTags` gives `siteCounts` only when the file says when they were counted; a value that
doesn't parse is left out rather than failing the read.

What the file already holds is not written again, so a call that changes nothing writes nothing,
and its modification time stays as it was. Giving the rating and keywords in one call writes them
in one edit: at most one copy of `moov`, and one read back.

A file that can't be read rejects with the system's error instead, such as `ENOENT`.

## What is read and written

**MP4, MOV and M4V**, laid out as ISO-BMFF boxes:

| Tag                                                                | Where                                                                        | Read            | Written                                                        |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------- | --------------- | -------------------------------------------------------------- |
| `xmp:Rating`                                                       | XMP, in a top-level `uuid` box (Adobe, ExifTool) or `moov/udta/XMP_` (Apple) | the rating      | the stars, or taken out                                        |
| `MicrosoftPhoto:Rating` (ExifTool's `XMP-microsoft:RatingPercent`) | XMP                                                                          | `isRatedBySite` | the percentage for a site's rating; taken out for the person's |
| `WM/SharedUserRating`                                              | Windows' Xtra box, `moov/udta/Xtra`                                          | no              | the percentage, or taken out                                   |
| `dc:subject`                                                       | XMP                                                                          | keywords        | no                                                             |
| `WM/Category`                                                      | Xtra box                                                                     | keywords        | by `keywords`                                                  |
| `prismSite:LikeCount`, `DislikeCount`, `ViewCount`                 | XMP                                                                          | `siteCounts`    | by `siteCounts`, in plain digits                               |
| `prismSite:ApprovalPercent`                                        | XMP                                                                          | `siteCounts`    | by `siteCounts`, a decimal with a `.` point                    |
| `prismSite:CountedAt`                                              | XMP                                                                          | `siteCounts`    | by `siteCounts`, as `2026-12-05T14:03:00Z`                     |

The percentage is Windows': 1, 25, 50, 75 and 99 for one to five stars.

`prismSite` is Prism's own namespace, `https://github.com/subwai/prism/ns/site/1.0/`, for tags
that whatever saved a file from a site may write, in photos as well as videos. It is read under any prefix bound to it, as
XMP requires, and `CountedAt` both as ISO 8601 and in ExifTool's form, `2026:12:05 14:03:00Z`.
Both are in UTC.

**WebM and MKV**, laid out as Matroska's EBML elements: the SimpleTags `RATING`, the stars as
"1" to "5", and `RATING_SOURCE`, `site` for a site's rating, in the `Tag` whose `Targets` have
`TargetTypeValue` 50, the whole file. A decimal `RATING` such as "3.5" is read rounded. The
person's rating takes `RATING_SOURCE` out. The site counts are SimpleTags of the same `Tag`:
`SITE_LIKE_COUNT`, `SITE_DISLIKE_COUNT`, `SITE_VIEW_COUNT` and `SITE_APPROVAL_PERCENT`, written as
in XMP, and `SITE_COUNTED_AT` in Matroska's date form, UTC `2026-12-05 14:03:00`.

The keywords are in the same `Tag`, each in a SimpleTag of its own named `KEYWORDS`, as
Matroska's tagging specification recommends, so a keyword can hold a comma. The specification also
allows one `KEYWORDS` with all of them, separated by commas, as other programs write. So several
`KEYWORDS` are read as one keyword each, and a single one as a list, split at its commas. A lone
keyword with a comma, such as "Paris, France", is written twice, or it would be read as a list of
two; it is read back once. `keywords` replaces every `KEYWORDS` there is, in either form.

Some programs show only one of several SimpleTags with the same name: ffmpeg the last, so a copy
it makes of the video keeps only that keyword, and ExifTool the first, unless asked for duplicates
with `-a`.

## How a write keeps the video safe

- **Frames never move.** A video's index points at its frames by their place in the file, so an
  edit only rewrites tags at their own length, or appends new ones at the end of the file. A
  `moov` box that must grow is copied whole to the end, and the old one turned into a `free` box.
  A Matroska Tags that moves into the room after the SeekHead leaves the SeekHead enough of it
  to point anywhere in the file, so tags that later outgrow that room can still be appended.
- **New before old.** What replaces a box or element is written first, and the old one is turned
  into a `free` box or a `Void` element only after, so a write that stops partway leaves a file
  that plays, with its old tags or its new ones. Each write waits for the disk before the next.
- **In place.** The file is opened and written where it is, so it keeps its inode, Finder tags
  and creation date. A write changes a few KB at most and never truncates the file.
- **Refuse rather than guess.** A box or element whose size doesn't fit, a box that runs to the
  end of the file when something must be appended, a Matroska Segment of unknown size with no
  room for its tags, and tags checked by a CRC-32 are refused with a `TagsError`, before anything
  is written.

## A photo's tags

Most photos have no room for a longer XMP packet, so `writeNewPhotoWithTags` never touches the
photo: it writes a new one at `newFile`, and the caller puts it in the photo's place. Only the
caller knows what else goes with the file, such as Finder's tags and its creation time, and who else
may be writing it. A photo it can't change safely is refused with a `TagsError`, which leaves
nothing at `newFile`. It doesn't flush the new file to disk.

What kind of photo it is comes from how the file starts, not from its extension, as sites often
serve a WebP or a PNG under a name that ends in `.jpg`. The extension still has to be one of a
photo below, so that cameras' raw files, many of which start as a TIFF does, are left alone.

| Photo            | Where its XMP is kept                                                                                                                   | What is refused                                                                                                                                                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GIF              | An application extension, `XMP DataXMP`, right after the colour table, or after the block that makes an animation repeat                | A GIF that ends before its trailer, a block of an unknown kind, and XMP without the trailer that lets readers skip it                                                                                |
| HEIC, HEIF, AVIF | An item of type `mime`, in an `mdat` box of its own right after `meta`                                                                  | See [below](#what-is-refused-in-heic-heif-and-avif)                                                                                                                                                  |
| JPEG             | An APP1 segment, right after EXIF or else JFIF if it is the first                                                                       | See [What a JPEG needs](#what-a-jpeg-needs)                                                                                                                                                          |
| PNG              | An uncompressed `iTXt` chunk, `XML:com.adobe.xmp`, right after the header                                                               | EXIF, XMP or IPTC kept as text (`Raw profile type …`), and a wrong checksum on metadata                                                                                                              |
| TIFF             | Tag 700 of the first page's directory: where the old packet was if it fits, or else at the end of the file, after a new first directory | BigTIFF, a file that would pass 4 GB, cameras' raw files (DNG, CR2, NEF, ARW and others), over 1,000 pages, damaged or circular directories, tags out of order, and new keywords where IPTC has some |
| WebP             | An `XMP ` chunk after the image and EXIF; a simple file is given the `VP8X` chunk that metadata needs                                   | Chunks that don't fit the length in the header, and a colour profile, animation or transparency without a `VP8X` chunk                                                                               |

The tags are the same XMP properties as a video's, and `dc:subject` for keywords. A new rating or
new keywords also take out the ones Windows keeps in EXIF (`Rating`, `RatingPercent` and
`XPKeywords`), which some apps would show instead. `readPhotoTags` reads only XMP, so a rating or
keywords another program keeps only in EXIF or IPTC are not among what it gives.

A photo with two XMP packets is refused, whatever its kind. A GIF's blocks don't say how long they
are, so finding out that one has no XMP takes reading it to its end, 64 KB at a time; one tagged
here takes one read.

How it keeps the photo safe:

- **Only named bytes change.** Each kind of photo gives a list of the runs of bytes to replace, and
  one shared function copies everything else, so a plan can't lose or alter what it doesn't name,
  and the image data is never held in memory.
- **EXIF keeps its length.** A tag is taken out by moving the entries after it up, so nothing any
  offset points at moves, cameras' own notes included.
- **What moves is found again.** HEIC, HEIF and AVIF photos give places in the file, in their `iloc`
  box. New XMP moves everything after it, so the box is written anew, with each place worked out
  from the same list of replacements the new photo is made from. An item that a change would cut
  into is refused.
- **A TIFF only grows at its end.** Its image data and pages are found by their place in the file,
  so none of them move. What a new first directory replaces stays in the file, with nothing
  pointing at it. Text such as the camera's name is copied beside the new directory, as some
  readers look for it only there.
- **The new photo is read back** before the call resolves, and removed if its tags aren't right.

### What a JPEG needs

New XMP gets 2 KB of whitespace for later edits, or as much as fits in its segment, so the next
rating is written [in place](#a-jpegs-rating-in-place). XMP that already has room for the change is
written over at its own length, so nothing in the photo moves. New keywords also take out the ones
in IPTC, and its checksum, by which Adobe's programs tell whether IPTC is newer than XMP, is made
right again if it was right before.

New metadata moves the image and whatever comes after it, so what points there is made right too:

- **Further images,** such as a preview or an HDR photo's map: the list of them in the
  Multi-Picture Format counts from inside the metadata. ExifTool leaves it as it was, so the
  images are lost.
- **Motion photos:** Google's count from the end of the file, which doesn't change. Samsung's newer
  ones count from its start, and are made right.

Extended XMP, the rest of a packet too long for one segment, such as a depth map, stays as it is.

**Refused,** and left to [ExifTool](#exiftool-for-the-photos-it-refuses) if the caller has it:

- a file whose segments don't add up;
- two XMP packets, a packet too long for one segment, and extended XMP that holds tags or misses a
  piece;
- EXIF with the wrong name or that can't be read, and Photoshop data or IPTC that can't be read, if
  tags have to come out of them;
- a photo with a camera's own notes and data after its image, as the notes may point there in a way
  only ExifTool knows for each camera. Apple's, Google's and Fujifilm's notes don't, nor do those of
  Samsung's phones;
- data after the image that counts from the start of the file in other ways: Samsung's older sound
  recordings, and AFCP, an old format of news agencies.

### What is refused in HEIC, HEIF and AVIF

- **Anything else that may give a place in the file:** a `moov` box, as image sequences have; a
  `uuid` box, such as a C2PA signature; the `sefd` box Samsung's phones add, which may say where a
  motion photo's video is; and any box this package doesn't know. A motion photo's video in an
  `mpvd` box is copied, still at the end of the file, from where phones find it.
- **XMP or EXIF it can't be sure of:** compressed, encrypted, sharing its bytes with another item, or
  two XMP packets of one photo. XMP that describes another image, such as a depth map, is left as
  it is and isn't read as the photo's; XMP that doesn't say what it describes is refused.
- **Items it can't place:** made from other items (construction method 2), kept in another file, with
  no lengths, or past the end of the file; more than one `meta` box; and a photo over 4 GB.

The first of these are refused only when new XMP is written: the tags of such a photo are still
read. Reading takes one read of the file if the XMP is near the start, as this package puts it, and
two if it is farther in.

## ExifTool for the photos it refuses

[ExifTool](https://exiftool.org) is a program that knows far more of the odd files cameras and other
programs have made. A caller that has it gives its place to `readPhotoTagsWithFallback` or
`writeNewPhotoWithFallback`, and gets an error only for a photo neither can handle, with both
reasons. The package neither includes ExifTool nor needs it otherwise. One way to have it is the
`exiftool-vendored` package, which installs it:

```ts
import { writeNewPhotoWithFallback } from '@prism/file-tags';
import { exiftoolPath } from 'exiftool-vendored';

const exifTool = await exiftoolPath();
await writeNewPhotoWithFallback({ photo, newFile, changes: { rating: 5 }, exifTool });
```

If ExifTool is installed on the system, `exifTool` can be its name, `'exiftool'`.

- **It is only for what the package refuses.** Starting ExifTool and writing a photo takes about
  150 ms, against a few for the package, and ExifTool holds the whole photo in memory.
- **The same tags end up in the same places,** whichever wrote them, and old ones in EXIF and IPTC
  are taken out. The rest of the photo's XMP stays, such as a depth map.
- **The photo itself is only read,** as with `writeNewPhotoWithTags`: the new photo is checked by
  reading it back, and removed if anything went wrong.
- **Not for everything:** a change no photo can hold, a file whose extension isn't a photo's, and
  videos are still refused, and an error of the system's, such as `ENOENT`, is passed on.

## A JPEG's rating in place

`writePhotoRating(file, rating)` writes `xmp:Rating`, 1 to 5, or with `null` takes it out, into
the XMP packet a JPEG keeps in an APP1 segment, and takes out `MicrosoftPhoto:Rating`, the mark of
a site's rating, and the ratings Windows keeps in EXIF. What to change is worked out as for a new
photo; it is written in place if all of it keeps its length. It resolves with one of:

- `{ kind: 'in-place', changedRanges }`: the rating is in the photo, and `changedRanges` says
  exactly which bytes changed, as `{ position, length }`, none if it was there already. Nothing
  outside them changed.
- `{ kind: 'not-in-place', reason }`: it can't be written in place, and nothing was changed. The
  caller writes a new file instead.

**Written in place:** a `.jpg` or `.jpeg` file laid out as a JPEG, with one XMP packet in one
APP1 segment, whose new text fits in the whitespace before the packet's end. Taking out a rating
from a JPEG with no XMP and no EXIF rating needs no change.

**Not written in place:** any other format; a JPEG with no XMP, no room left in it, two packets, a
packet marked `end="r"` or not valid UTF-8, tags in extended XMP, or EXIF that can't be read; and
a file whose segments don't add up.

`planPhotoRating` works out the same change without writing anything, for a writer that checks
and writes the bytes itself, such as one that records the old bytes in a journal first. It reads
the photo through any `PositionedFile`, such as a file opened under a lock by native code, and
resolves with `{ kind: 'in-place', changes }`, each change a `{ position, before, after }` run of
bytes, or with `not-in-place` as above. The caller checks the bytes are still there before it
writes them, and moves the modified time forward.

How it keeps the photo safe:

- **Same length.** The packet's whitespace before its end grows or shrinks where it starts, so
  only the bytes from the first change to there move, and a rating changed from one digit to
  another changes one byte. A rating in EXIF is taken out by moving the entries after it up, a
  second run of bytes, once. Two writers rating the same photo at once write the same byte, which
  leaves one of their ratings.
- **One open handle.** It reads everything before the image at once, checks just before writing that
  the disk still holds the bytes about to change, writes, and reads them back, all through one
  handle. If another writer changed them meanwhile, it rejects with a `TagsError` and writes
  nothing. If another app swapped a new file in under the same name, the write lands in the old
  file, which is still open: the edit is lost, and the new file is left whole.
- **The modified time moves forward,** set a second past the old one where the system didn't move
  it, as on a disk that keeps it to the second, so whatever finds changed files by their times
  sees the change. A rating already there writes nothing and keeps the time.
- **It reads little:** what comes before the image, in one or two reads for most photos, never the
  image data.

## Layout

A folder per kind of file, holding the general mechanism that reads its format, which knows
nothing of ratings, and the module on top that finds and edits its tags. What more than one kind
shares stays at the top of `src/`.

| Folder             | What it holds                                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/`             | The entry point, `index.ts`, and what the kinds share: XMP packets, site counts, stars, windowed reads, ISO-BMFF boxes, running another program, `TagsError`. |
| `src/photos/`      | What every kind of photo shares, a module or folder for each kind, EXIF's TIFF directories, and a JPEG's rating in place.                                     |
| `src/photos/heif/` | HEIC, HEIF and AVIF: the items a photo lists, where they are, and how new XMP is added.                                                                       |
| `src/photos/jpeg/` | A JPEG's segments, a module for each kind of metadata in them, and what keeps pointers past the image right.                                                  |
| `src/quicktime/`   | Windows' Xtra box, and where an MP4, MOV or M4V keeps its tags and how an edit is written.                                                                    |
| `src/matroska/`    | EBML elements, and where a WebM or MKV keeps its tags, where a new Tags goes, and how an edit is written.                                                     |

A new kind of video gets a folder of its own; a format two kinds share moves to the top. A new kind
of photo is a `PhotoFormat`: a module, or a folder in `src/photos/` if it needs several, that finds
the XMP and says which bytes to replace, and a line in the list in `photo-tags.ts`. It knows nothing
of ratings or keywords. Its rules come from the format's specification, and from ExifTool's source
for the files real programs write.

## Tests

Tests are in a `__tests__` folder beside the code they test. The fixtures, two videos and a JPEG
with EXIF and XMP, and the helpers that copy them into a test's folder, are in `src/__tests__`. Most build the boxes, elements or segments of a file in the test itself,
so each layout is shown byte by byte. That ExifTool and the details reader read back a photo's
rating as written, and that ExifTool takes over for a photo the package refuses, is checked in
`@prism/media`'s tests.

The playback tests write to the fixtures and check with ffmpeg, a test-only tool the package never
uses, that each frame's checksum is unchanged, every frame still decodes, and players see a WebM
file's rating, keywords and site counts. ffmpeg comes from the `ffmpeg-static` dev dependency, which
downloads it on install, so nothing needs installing. That ExifTool reads the site counts in an
MP4 file is checked in `@prism/media`'s tests, which have ExifTool, since this package can't
depend on it.
