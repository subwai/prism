# @prism/host-packaging

Installers, staging scripts, and Docker packaging for Prism Host.

## Organization

| Folder / File          | What it is for                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `docker/`              | Multi-stage Dockerfile and Docker Compose setup that ships only the plain-Node `@prism/host-service` server (no Electron).     |
| `macos/`               | macOS universal `.pkg` installer, `launchd` LaunchAgent plist, and CLI helper.                                                 |
| `windows/`             | Windows x64 NSIS installer, WinSW service configuration, and helper scripts.                                                   |
| `electron-builder.yml` | Electron Builder config used to stage the desktop app, macOS update zip, and update metadata for macOS and Windows installers. |
| `__tests__/`           | Tests covering staging, pinned downloads, and installer scripts.                                                               |

## Rules

- **Keep Docker Electron-free:** the Dockerfile runs `turbo prune @prism/host-service --docker` so only the
  plain-Node server and its workspace dependencies are installed in the image, then runs
  `stage-host.ts` against the built server. The desktop installers depend on both the server and
  desktop app builds in `turbo.jsonc`.
- **Pin every bundled binary:** verify SHA-256 checksums for Node.js, ffmpeg, and WinSW before
  packaging.
