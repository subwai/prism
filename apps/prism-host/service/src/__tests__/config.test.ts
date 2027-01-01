import { DEFAULT_HOST_BIND, loadHostConfig } from '#config';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import { DEFAULT_KEEP_AWAKE_MODE, writeHostSettings } from '#settings';
import { DEFAULT_HOST_PORT } from '@prism/shared';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

describe('host CLI config parsing', () => {
  it('reads environment variables and lets CLI flags override them', () => {
    const fromEnv = loadHostConfig([], {
      PRISM_GPU: 'off',
      PRISM_HOST_BIND: '127.0.0.1',
      PRISM_HOST_BROWSE_ROOTS: ['/photos', '/videos'].join(path.delimiter),
      PRISM_HOST_CONTROL: '0',
      PRISM_HOST_CONTROL_DIR: '/var/run/prism-host-control',
      PRISM_HOST_DATA_DIR: '/var/lib/prism-host',
      PRISM_HOST_KEEP_AWAKE: 'always',
      PRISM_HOST_MAKE_ALL_THUMBNAILS: '1',
      PRISM_HOST_MDNS: '0',
      PRISM_HOST_NAME: 'Env Host',
      PRISM_HOST_PORT: '9443',
      PRISM_HOST_REMOTE_ACCESS: '0',
    });

    expect(fromEnv).toEqual({
      allowedBrowseRoots: ['/photos', '/videos'],
      announce: false,
      command: 'serve',
      controlDir: path.resolve('/var/run/prism-host-control'),
      controlServer: false,
      dataDir: path.resolve('/var/lib/prism-host'),
      host: '127.0.0.1',
      keepAwake: 'always',
      makeAllThumbnails: true,
      name: 'Env Host',
      port: 9443,
      remoteAccess: false,
      renderAcceleration: 'cpu',
    });

    const overridden = loadHostConfig(
      [
        '--data-dir',
        '/tmp/custom-host',
        '--control-dir',
        '/tmp/custom-control',
        '--host',
        '::1',
        '--port',
        '0',
        '--name',
        'Flag Host',
        '--no-mdns',
        '--no-remote-access',
        '--no-control',
        '--reset-ownership',
        '--browse-root',
        '/mnt/library',
      ],
      { PRISM_HOST_CONTROL_DIR: '/var/run/ignored-control' },
    );
    expect(overridden).toEqual({
      allowedBrowseRoots: ['/mnt/library'],
      announce: false,
      command: 'reset-ownership',
      controlDir: path.resolve('/tmp/custom-control'),
      controlServer: false,
      dataDir: path.resolve('/tmp/custom-host'),
      host: '::1',
      keepAwake: DEFAULT_KEEP_AWAKE_MODE,
      makeAllThumbnails: false,
      name: 'Flag Host',
      port: 0,
      remoteAccess: false,
      renderAcceleration: 'auto',
    });
  });

  it('applies startup precedence: defaults < host-settings.json < env < CLI flags', () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-config-precedence-');
    writeHostSettings(dataDir, {
      announce: false,
      keepAwake: 'always',
      makeAllThumbnails: true,
      name: 'Settings Name',
      port: 9001,
      remoteAccess: false,
    });

    const fromSettings = loadHostConfig(['--data-dir', dataDir], {});
    expect(fromSettings).toMatchObject({
      announce: false,
      controlServer: true,
      dataDir: path.resolve(dataDir),
      keepAwake: 'always',
      makeAllThumbnails: true,
      name: 'Settings Name',
      port: 9001,
      remoteAccess: false,
    });

    const envOverridesSettings = loadHostConfig([], {
      PRISM_HOST_CONTROL: 'false',
      PRISM_HOST_DATA_DIR: dataDir,
      PRISM_HOST_KEEP_AWAKE: 'off',
      PRISM_HOST_MAKE_ALL_THUMBNAILS: 'false',
      PRISM_HOST_MDNS: 'true',
      PRISM_HOST_NAME: 'Env Name',
      PRISM_HOST_PORT: '9002',
      PRISM_HOST_REMOTE_ACCESS: 'true',
    });
    expect(envOverridesSettings).toMatchObject({
      announce: true,
      controlServer: false,
      keepAwake: 'off',
      makeAllThumbnails: false,
      name: 'Env Name',
      port: 9002,
      remoteAccess: true,
    });

    const cliOverridesEnv = loadHostConfig(
      [
        '--port',
        '9003',
        '--name',
        'CLI Name',
        '--no-mdns',
        '--no-remote-access',
        '--data-dir',
        dataDir,
      ],
      {
        PRISM_HOST_MDNS: 'true',
        PRISM_HOST_NAME: 'Env Name',
        PRISM_HOST_PORT: '9002',
        PRISM_HOST_REMOTE_ACCESS: 'true',
      },
    );
    expect(cliOverridesEnv).toMatchObject({
      announce: false,
      keepAwake: 'always',
      name: 'CLI Name',
      port: 9003,
      remoteAccess: false,
    });
  });

  it('uses sensible defaults and rejects invalid flags, ports, or keep-awake values', () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-config-defaults-');
    const defaults = loadHostConfig(['--data-dir', dataDir], {});
    expect(defaults.host).toBe(DEFAULT_HOST_BIND);
    expect(defaults.port).toBe(DEFAULT_HOST_PORT);
    expect(defaults.announce).toBe(true);
    expect(defaults.remoteAccess).toBe(true);
    expect(defaults.controlServer).toBe(true);
    expect(defaults.controlDir).toBe(path.resolve(dataDir));
    expect(defaults.keepAwake).toBe(DEFAULT_KEEP_AWAKE_MODE);
    expect(defaults.command).toBe('serve');
    expect(loadHostConfig(['--version'], {}).command).toBe('print-version');

    expect(() => loadHostConfig(['--port', '70000'], {})).toThrow();
    expect(() => loadHostConfig(['--unknown'], {})).toThrow();
    expect(() => loadHostConfig(['--data-dir'], {})).toThrow();
    expect(() => loadHostConfig(['--control-dir'], {})).toThrow();
    expect(() => loadHostConfig([], { PRISM_HOST_KEEP_AWAKE: 'bogus' })).toThrow();
  });

  it.each([
    ...['', 'auto', 'on', '1', 'TRUE'].map((value) => ({ acceleration: 'auto', value })),
    ...['off', ' cpu ', '0', 'False'].map((value) => ({ acceleration: 'cpu', value })),
  ])('renders on $acceleration with PRISM_GPU "$value"', ({ acceleration, value }) => {
    expect(loadHostConfig([], { PRISM_GPU: value }).renderAcceleration).toBe(acceleration);
  });

  it('rejects a PRISM_GPU it does not know', () => {
    expect(() => loadHostConfig([], { PRISM_GPU: 'cuda' })).toThrow('Invalid PRISM_GPU "cuda"');
  });
});
