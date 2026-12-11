import { windowsFileVersion } from '../windows/build-installer.ts';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('the Windows installer', () => {
  it('shows a release as the four-number file version Windows expects', () => {
    expect(windowsFileVersion('0.21.0')).toBe('0.21.0.0');
    expect(windowsFileVersion('1.2.3-beta.4')).toBe('1.2.3.0');
    expect(() => windowsFileVersion('next')).toThrow();
  });

  it.runIf(process.platform === 'win32')('bundles PowerShell scripts that parse', () => {
    for (const script of ['show-setup-code.ps1', 'reset-ownership.ps1']) {
      const file = path.join(import.meta.dirname, '../windows', script);
      const errors = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `$errors = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${file}', [ref]$null, [ref]$errors); $errors.Count`,
        ],
        { encoding: 'utf8' },
      );
      expect(errors.trim(), script).toBe('0');
    }
  });
});
