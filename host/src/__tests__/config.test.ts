import { DEFAULT_HOST_BIND, DEFAULT_HOST_PORT, loadHostConfig } from '#config';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('host CLI config parsing', () => {
  it('reads environment variables and lets CLI flags override them', () => {
    const fromEnv = loadHostConfig([], {
      PRISM_HOST_BIND: '127.0.0.1',
      PRISM_HOST_BROWSE_ROOTS: ['/photos', '/videos'].join(path.delimiter),
      PRISM_HOST_DATA_DIR: '/var/lib/prism-host',
      PRISM_HOST_MDNS: '0',
      PRISM_HOST_NAME: 'Env Host',
      PRISM_HOST_PORT: '9443',
      PRISM_HOST_REMOTE_ACCESS: '0',
    });

    expect(fromEnv).toEqual({
      allowedBrowseRoots: ['/photos', '/videos'],
      announce: false,
      command: 'serve',
      dataDir: path.resolve('/var/lib/prism-host'),
      host: '127.0.0.1',
      name: 'Env Host',
      port: 9443,
      remoteAccess: false,
    });

    const overridden = loadHostConfig(
      [
        '--data-dir',
        '/tmp/custom-host',
        '--host',
        '::1',
        '--port',
        '0',
        '--name',
        'Flag Host',
        '--no-mdns',
        '--no-remote-access',
        '--reset-ownership',
        '--browse-root',
        '/mnt/library',
      ],
      {},
    );
    expect(overridden).toEqual({
      allowedBrowseRoots: ['/mnt/library'],
      announce: false,
      command: 'reset-ownership',
      dataDir: path.resolve('/tmp/custom-host'),
      host: '::1',
      name: 'Flag Host',
      port: 0,
      remoteAccess: false,
    });
  });

  it('uses sensible defaults and rejects invalid flags or ports', () => {
    const defaults = loadHostConfig([], {});
    expect(defaults.host).toBe(DEFAULT_HOST_BIND);
    expect(defaults.port).toBe(DEFAULT_HOST_PORT);
    expect(defaults.announce).toBe(true);
    expect(defaults.remoteAccess).toBe(true);
    expect(defaults.command).toBe('serve');
    expect(loadHostConfig(['--version'], {}).command).toBe('print-version');

    expect(() => loadHostConfig(['--port', '70000'], {})).toThrow();
    expect(() => loadHostConfig(['--unknown'], {})).toThrow();
    expect(() => loadHostConfig(['--data-dir'], {})).toThrow();
  });
});
