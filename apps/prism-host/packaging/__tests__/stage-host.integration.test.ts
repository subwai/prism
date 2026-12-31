import { readPrismVersion } from '../prism-version.ts';
import { stageHost } from '../stage-host.ts';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Staged once: `pnpm deploy` copies about 70 MB.
let folder = '';
beforeAll(() => {
  folder = mkdtempSync(path.join(tmpdir(), 'prism-host-stage-'));
  stageHost(folder);
}, 120_000);
afterAll(() => {
  rmSync(folder, { force: true, recursive: true });
});

describe('the staged host', () => {
  it('starts with plain Node and reports the release it was built from', () => {
    const output = execFileSync(process.execPath, [path.join(folder, 'index.js'), '--version'], {
      encoding: 'utf8',
    });
    expect(output.trim().split('\n').at(-1)).toBe(readPrismVersion());
  });

  it('carries the native addons built for this computer and the license', () => {
    for (const addon of ['fs-native', 'photo-engine', 'trash']) {
      const files = readdirSync(path.join(folder, 'node_modules', '@prism', addon));
      expect(files.some((file) => file.endsWith('.node'))).toBe(true);
    }
    expect(existsSync(path.join(folder, 'LICENSE'))).toBe(true);
  });
});
