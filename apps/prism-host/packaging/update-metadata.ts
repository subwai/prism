import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** Separate update channel so Prism Host's metadata files never collide with Prism's `latest*.yml`. */
export const HOST_UPDATE_CHANNEL = 'prism-host';
export const HOST_UPDATER_CACHE_DIR = 'prism-host-desktop-updater';

const GITHUB_OWNER = 'subwai';
const GITHUB_REPO = 'prism';

/**
 * Returns the `app-update.yml` bundled into Windows `desktop/resources/` so `electron-updater`
 * reads Prism Host's channel from this repository's GitHub releases.
 */
export function buildAppUpdateConfigYaml(): string {
  return [
    'provider: github',
    `owner: ${GITHUB_OWNER}`,
    `repo: ${GITHUB_REPO}`,
    `channel: ${HOST_UPDATE_CHANNEL}`,
    `updaterCacheDirName: ${HOST_UPDATER_CACHE_DIR}`,
    '',
  ].join('\n');
}

/** Options for building `electron-updater`'s Windows channel metadata (`prism-host.yml`). */
export interface WindowsUpdateMetadataOptions {
  /** Path to the built `prism-host-<version>-win-x64.exe` installer on disk. */
  installerPath: string;
  /** ISO-8601 release timestamp (defaults to now). */
  releaseDate?: string;
  /** Prism release version string (e.g. `0.21.0`). */
  version: string;
}

/** Formats `prism-host.yml` with the installer's SHA-512, size, and `isAdminRightsRequired: true`. */
export function buildWindowsUpdateMetadataYaml(options: WindowsUpdateMetadataOptions): string {
  const bytes = readFileSync(options.installerPath);
  const sha512 = createHash('sha512').update(bytes).digest('base64');
  const { size } = statSync(options.installerPath);
  const fileName = path.basename(options.installerPath);
  const releaseDate = options.releaseDate ?? new Date().toISOString();

  return [
    `version: ${options.version}`,
    'files:',
    `  - url: ${fileName}`,
    `    sha512: ${sha512}`,
    `    size: ${size}`,
    '    isAdminRightsRequired: true',
    `path: ${fileName}`,
    `sha512: ${sha512}`,
    `releaseDate: '${releaseDate}'`,
    '',
  ].join('\n');
}

/** Writes `prism-host.yml` beside the built Windows installer so releases can upload both. */
export function writeWindowsUpdateMetadata(
  options: WindowsUpdateMetadataOptions & { outputPath: string },
): string {
  const yaml = buildWindowsUpdateMetadataYaml(options);
  writeFileSync(options.outputPath, yaml, 'utf8');
  return options.outputPath;
}
