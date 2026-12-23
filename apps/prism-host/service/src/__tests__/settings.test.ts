import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import {
  HOST_SETTINGS_FILE_NAME,
  readHostSettings,
  updateHostSettings,
  writeHostSettings,
} from '#settings';
import { statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

describe('persisted host settings', () => {
  it('returns empty settings when host-settings.json does not exist or is malformed', () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-settings-empty-');
    expect(readHostSettings(dataDir)).toEqual({});

    const filePath = path.join(dataDir, HOST_SETTINGS_FILE_NAME);
    writeFileSync(filePath, '{not valid json', 'utf8');
    expect(readHostSettings(dataDir)).toEqual({});

    writeFileSync(filePath, JSON.stringify({ port: 99_999 }), 'utf8');
    expect(readHostSettings(dataDir)).toEqual({});
  });

  it('writes, merges partial updates, and validates settings atomically', () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-settings-rw-');
    const written = writeHostSettings(dataDir, {
      announce: false,
      keepAwake: 'always',
      makeAllThumbnails: true,
      name: '  Studio Host  ',
      port: 9443,
      remoteAccess: true,
    });

    expect(written).toEqual({
      announce: false,
      keepAwake: 'always',
      makeAllThumbnails: true,
      name: 'Studio Host',
      port: 9443,
      remoteAccess: true,
    });
    expect(readHostSettings(dataDir)).toEqual(written);

    if (process.platform !== 'win32') {
      const mode = statSync(path.join(dataDir, HOST_SETTINGS_FILE_NAME)).mode % 0o1000;
      expect(mode).toBe(0o600);
    }

    const updated = updateHostSettings(dataDir, { keepAwake: 'off', port: 8444 });
    expect(updated).toEqual({
      announce: false,
      keepAwake: 'off',
      makeAllThumbnails: true,
      name: 'Studio Host',
      port: 8444,
      remoteAccess: true,
    });
    expect(readHostSettings(dataDir)).toEqual(updated);
  });

  it('rejects invalid values when writing settings', () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-settings-invalid-');
    expect(() => writeHostSettings(dataDir, { port: 70_000 })).toThrow();
    expect(() => writeHostSettings(dataDir, { name: '   ' })).toThrow();
    expect(() =>
      writeHostSettings(dataDir, { keepAwake: 'invalid' as unknown as 'off' }),
    ).toThrow();
  });
});
