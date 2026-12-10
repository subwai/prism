# @prism/fs-native

A cross-platform Node addon, written in Rust, for file-system operations Node's own `node:fs`
does not expose safely across macOS, Windows, and Linux. The photo worker's `disk/` folder calls
it.

## What it covers

Each platform uses the system's own non-replacing move, failing with standard errno codes
(`EEXIST` when the target is taken) instead of silently overwriting another file or folder, while
keeping case-only renames of the same entry allowed on case-insensitive disks.

| Platform | Mechanism                                                                           |
| -------- | ----------------------------------------------------------------------------------- |
| macOS    | `renamex_np` with `RENAME_EXCL`, with a safe fallback for volumes such as SMB       |
| Windows  | `MoveFileExW` without `MOVEFILE_REPLACE_EXISTING`                                   |
| Linux    | `renameat2` with `RENAME_NOREPLACE`, with a safe fallback where it is not supported |

## Layout

`src/` holds the Rust: one entry module with the calls Node sees, one shared module for common
Unix helpers, and one module per platform, of which only the system's own is compiled. Node loads
the addon through the hand-written `index.js` and `index.d.ts` at the package's root, so update
`index.d.ts` when a call changes.

## Building

`pnpm turbo build -F @prism/fs-native` runs Cargo through [napi-rs](https://napi.rs) and writes a
`.node` file beside `index.js`; the tests build it first. On macOS it builds for Apple silicon
and Intel and joins the two into one addon with `lipo`. You need Rust;
[docs/development.md](../../docs/development.md#native-addons) says how to install it and how to
type-check the other platforms' code. CI builds and tests it on Windows and Linux, not on macOS,
so run its tests on a Mac after changing the macOS code.
