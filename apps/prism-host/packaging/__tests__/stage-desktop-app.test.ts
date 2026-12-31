import {
  buildDesktopAppManifest,
  desktopAppBuilderArgs,
  macReleaseArtifacts,
  resolveLocalElectronDist,
} from '../stage-desktop-app.ts';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('staging the Prism Host desktop app', () => {
  it('writes a minimal standalone runtime manifest for app.asar', () => {
    expect(buildDesktopAppManifest('0.21.0')).toEqual({
      license: 'GPL-3.0-only',
      main: 'main/index.js',
      name: 'prism-host-desktop',
      private: true,
      productName: 'Prism Host',
      type: 'module',
      version: '0.21.0',
    });
  });

  it('builds electron-builder arguments for Windows x64 and signed/unsigned macOS universal', () => {
    const winWithDist = desktopAppBuilderArgs({
      appDir: '/work/app',
      buildResources: '/repo/packages/brand/icons',
      configPath: '/repo/apps/prism-host/packaging/electron-builder.yml',
      electronDist: '/repo/node_modules/electron/dist',
      electronVersion: '45.7.0',
      outputDir: '/work/dist',
      platform: 'win',
    });
    expect(winWithDist).toContain('--win');
    expect(winWithDist).toContain('--x64');
    expect(winWithDist).toContain('--dir');
    expect(winWithDist).toContain('--config.electronVersion=45.7.0');
    expect(winWithDist).toContain('--config.electronDist=/repo/node_modules/electron/dist');

    const macUnsigned = desktopAppBuilderArgs({
      appDir: '/work/app',
      buildResources: '/repo/packages/brand/icons',
      configPath: '/repo/apps/prism-host/packaging/electron-builder.yml',
      electronDist: null,
      electronVersion: '45.7.0',
      outputDir: '/work/dist',
      platform: 'mac',
      signMac: false,
    });
    expect(macUnsigned).toContain('--mac');
    expect(macUnsigned).toContain('--universal');
    expect(macUnsigned).not.toContain('--dir');
    expect(macUnsigned).toContain('--config.mac.identity=null');
    expect(macUnsigned).not.toContain('--config.forceCodeSigning=true');
    expect(macUnsigned.some((arg) => arg.startsWith('--config.electronDist='))).toBe(false);

    const macSigned = desktopAppBuilderArgs({
      appDir: '/work/app',
      buildResources: '/repo/packages/brand/icons',
      configPath: '/repo/apps/prism-host/packaging/electron-builder.yml',
      electronDist: null,
      electronVersion: '45.7.0',
      outputDir: '/work/dist',
      platform: 'mac',
      signMac: true,
    });
    expect(macSigned).toContain('--config.forceCodeSigning=true');
    expect(macSigned).not.toContain('--config.mac.identity=null');
  });

  it('reuses local node_modules/electron/dist only for matching single-arch Windows builds', () => {
    const electronPkgDir = path.resolve('/repo/node_modules/electron');
    const expectedDist = path.join(electronPkgDir, 'dist');
    const expectedExe = path.join(expectedDist, 'electron.exe');

    expect(
      resolveLocalElectronDist({
        electronPackageDir: electronPkgDir,
        fileExists: (candidate) => candidate === expectedExe,
        hostArch: 'x64',
        hostPlatform: 'win32',
        platform: 'win',
      }),
    ).toBe(expectedDist);

    expect(
      resolveLocalElectronDist({
        electronPackageDir: electronPkgDir,
        fileExists: () => false,
        hostArch: 'x64',
        hostPlatform: 'win32',
        platform: 'win',
      }),
    ).toBeNull();

    // macOS universal merges arm64 + x64 archives, so single-arch dist is never passed.
    expect(
      resolveLocalElectronDist({
        electronPackageDir: electronPkgDir,
        fileExists: () => true,
        hostArch: 'arm64',
        hostPlatform: 'darwin',
        platform: 'mac',
      }),
    ).toBeNull();
  });

  it('lists the macOS universal DMG, update ZIP, blockmaps, and update metadata', () => {
    expect(macReleaseArtifacts('0.21.0')).toEqual({
      optional: [
        'prism-host-0.21.0-mac-universal.dmg.blockmap',
        'prism-host-0.21.0-mac-universal.zip.blockmap',
      ],
      required: [
        'prism-host-0.21.0-mac-universal.dmg',
        'prism-host-0.21.0-mac-universal.zip',
        'prism-host-mac.yml',
      ],
    });
  });
});
