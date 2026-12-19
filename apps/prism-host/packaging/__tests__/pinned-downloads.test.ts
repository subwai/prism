import {
  MAC_DOWNLOADS,
  NODE_VERSION,
  type PinnedDownload,
  WINDOWS_DOWNLOADS,
} from '../pinned-downloads.ts';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');
const rootPackage = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
  devEngines: { packageManager: { version: string } };
  engines: { node: string };
};
const dockerfile = readFileSync(path.join(import.meta.dirname, '../docker/Dockerfile'), 'utf8');

const everyDownload: PinnedDownload[] = [
  ...Object.values(WINDOWS_DOWNLOADS),
  ...Object.values(MAC_DOWNLOADS).flatMap((downloads) => Object.values(downloads)),
];

describe('the programs the installers bundle', () => {
  it('bundle the Node.js the repository builds with', () => {
    expect(rootPackage.engines.node).toBe(`>=${NODE_VERSION}`);
  });

  it('match the Docker image, which uses the same Node.js and pnpm', () => {
    const nodeImages = [...dockerfile.matchAll(/^FROM node:(?<tag>\S+)/gmu)].map(
      (match) => match.groups?.tag,
    );
    expect(nodeImages).toEqual([`${NODE_VERSION}-trixie-slim`, `${NODE_VERSION}-trixie-slim`]);
    expect(dockerfile).toContain(`pnpm@${rootPackage.devEngines.packageManager.version}`);
  });

  it('each have an HTTPS address, a checksum and a file name of their own', () => {
    for (const download of everyDownload) {
      expect(download.url).toMatch(/^https:\/\//u);
      expect(download.sha256).toMatch(/^[\da-f]{64}$/u);
    }
    const fileNames = everyDownload.map((download) => download.fileName);
    expect(new Set(fileNames).size).toBe(fileNames.length);
  });
});
