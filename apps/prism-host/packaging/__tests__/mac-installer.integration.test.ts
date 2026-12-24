import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const MAC_FOLDER = path.join(import.meta.dirname, '../macos');

describe('the Mac installer', () => {
  it.runIf(process.platform === 'darwin')('installs a launchd agent plist that parses', () => {
    expect(() =>
      execFileSync('plutil', ['-lint', path.join(MAC_FOLDER, 'com.subwai.prism.host.plist')]),
    ).not.toThrow();
  });

  it.skipIf(process.platform === 'win32')('bundles shell scripts that parse', () => {
    for (const script of ['prism-host', 'scripts/postinstall']) {
      expect(() => execFileSync('sh', ['-n', path.join(MAC_FOLDER, script)]), script).not.toThrow();
    }
  });
});
