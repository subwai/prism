import {
  buildAppUpdateConfigYaml,
  buildWindowsUpdateMetadataYaml,
  HOST_UPDATE_CHANNEL,
  HOST_UPDATER_CACHE_DIR,
} from '../update-metadata.ts';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('Prism Host update metadata', () => {
  it('writes app-update.yml targeting the dedicated prism-host GitHub channel', () => {
    const yaml = buildAppUpdateConfigYaml();
    expect(yaml).toContain('provider: github');
    expect(yaml).toContain('owner: subwai');
    expect(yaml).toContain('repo: prism');
    expect(yaml).toContain(`channel: ${HOST_UPDATE_CHANNEL}`);
    expect(yaml).toContain(`updaterCacheDirName: ${HOST_UPDATER_CACHE_DIR}`);
  });

  it('formats prism-host.yml with SHA-512, byte size, and isAdminRightsRequired: true', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'prism-host-update-meta-'));
    try {
      const installerPath = path.join(dir, 'prism-host-0.21.0-win-x64.exe');
      const payload = Buffer.from('fake-nsis-installer-payload');
      writeFileSync(installerPath, payload);

      const expectedSha512 = createHash('sha512').update(payload).digest('base64');
      const yaml = buildWindowsUpdateMetadataYaml({
        installerPath,
        releaseDate: '2026-12-25T00:00:00.000Z',
        version: '0.21.0',
      });

      expect(yaml).toContain('version: 0.21.0');
      expect(yaml).toContain('url: prism-host-0.21.0-win-x64.exe');
      expect(yaml).toContain(`sha512: ${expectedSha512}`);
      expect(yaml).toContain(`size: ${payload.length}`);
      expect(yaml).toContain('isAdminRightsRequired: true');
      expect(yaml).toContain('path: prism-host-0.21.0-win-x64.exe');
      expect(yaml).toContain("releaseDate: '2026-12-25T00:00:00.000Z'");
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});
