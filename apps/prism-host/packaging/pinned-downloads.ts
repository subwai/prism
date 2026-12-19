import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * A program the installers bundle, downloaded from its project's own releases. The SHA-256 is
 * checked on every build, so a changed or tampered file fails the build instead of shipping.
 */
export interface PinnedDownload {
  /** The file's name in the download folder. */
  fileName: string;
  /** Its SHA-256 as lowercase hex, from the project's published checksums or a reviewed download. */
  sha256: string;
  /** Where it is downloaded from. */
  url: string;
}

// Downloads are kept between builds, and checked again each time.
const DOWNLOADS_FOLDER = path.resolve(import.meta.dirname, '../../../out/host-downloads');

/** The Node.js the Windows and Mac installers bundle, and the Docker image's base, kept equal. */
export const NODE_VERSION = '24.24.0';

const NODE_DOWNLOADS = `https://nodejs.org/dist/v${NODE_VERSION}`;
// Static ffmpeg builds, the same ones the `ffmpeg-static` npm package installs.
const FFMPEG_DOWNLOADS = 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1';

/** What the Windows installer bundles. */
export const WINDOWS_DOWNLOADS = {
  ffmpeg: {
    fileName: 'ffmpeg-6.1.1-win32-x64.exe',
    sha256: '04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00',
    url: `${FFMPEG_DOWNLOADS}/ffmpeg-win32-x64`,
  },
  // Node.js publishes the Windows program on its own too, so nothing needs unpacking.
  node: {
    fileName: `node-v${NODE_VERSION}-win-x64.exe`,
    sha256: '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e',
    url: `${NODE_DOWNLOADS}/win-x64/node.exe`,
  },
  // WinSW runs a program as a Windows service. 2.12 is its long-standing stable release.
  winsw: {
    fileName: 'WinSW-2.12.0-x64.exe',
    sha256: '05b82d46ad331cc16bdc00de5c6332c1ef818df8ceefcd49c726553209b3a0da',
    url: 'https://github.com/winsw/winsw/releases/download/v2.12.0/WinSW-x64.exe',
  },
} satisfies Record<string, PinnedDownload>;

/** What the Mac installer bundles, for each kind of Mac. */
export const MAC_DOWNLOADS = {
  arm64: {
    ffmpeg: {
      fileName: 'ffmpeg-6.1.1-darwin-arm64',
      sha256: 'a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584',
      url: `${FFMPEG_DOWNLOADS}/ffmpeg-darwin-arm64`,
    },
    nodeArchive: {
      fileName: `node-v${NODE_VERSION}-darwin-arm64.tar.gz`,
      sha256: 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14',
      url: `${NODE_DOWNLOADS}/node-v${NODE_VERSION}-darwin-arm64.tar.gz`,
    },
  },
  x64: {
    ffmpeg: {
      fileName: 'ffmpeg-6.1.1-darwin-x64',
      sha256: 'ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894',
      url: `${FFMPEG_DOWNLOADS}/ffmpeg-darwin-x64`,
    },
    nodeArchive: {
      fileName: `node-v${NODE_VERSION}-darwin-x64.tar.gz`,
      sha256: '584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272',
      url: `${NODE_DOWNLOADS}/node-v${NODE_VERSION}-darwin-x64.tar.gz`,
    },
  },
} satisfies Record<string, Record<string, PinnedDownload>>;

/** Returns the SHA-256 of `bytes` as lowercase hex. */
function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Returns the path of a downloaded copy of `download`, downloading it unless a copy with the right
 * checksum is already there. Throws if the downloaded file's checksum doesn't match its pin.
 */
export async function downloadPinnedFile(download: PinnedDownload): Promise<string> {
  const filePath = path.join(DOWNLOADS_FOLDER, download.fileName);
  if (existsSync(filePath) && sha256Of(readFileSync(filePath)) === download.sha256) {
    return filePath;
  }
  const response = await fetch(download.url);
  if (!response.ok) {
    throw new Error(`Could not download ${download.url}: HTTP ${response.status}.`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const actual = sha256Of(bytes);
  if (actual !== download.sha256) {
    throw new Error(
      `${download.url} has SHA-256 ${actual}, not the pinned ${download.sha256}. ` +
        'Check the new file before updating the pin.',
    );
  }
  mkdirSync(DOWNLOADS_FOLDER, { recursive: true });
  // Written beside the final name and renamed, so a cancelled build leaves no partial file.
  writeFileSync(`${filePath}.partial`, bytes);
  renameSync(`${filePath}.partial`, filePath);
  return filePath;
}
