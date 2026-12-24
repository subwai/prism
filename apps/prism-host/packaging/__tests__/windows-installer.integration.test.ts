import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/** PowerShell's first start alone has taken from 3.5 to 6.6 s on CI, and Vitest's limit is 5 s. */
const POWERSHELL_TIMEOUT_MS = 60_000;

describe('the Windows installer PowerShell scripts', () => {
  it.runIf(process.platform === 'win32')(
    'bundles PowerShell scripts that parse',
    { timeout: POWERSHELL_TIMEOUT_MS },
    () => {
      const files = ['show-setup-code.ps1', 'reset-ownership.ps1'].map((script) =>
        path.join(import.meta.dirname, '../windows', script),
      );
      // Prints how many errors each script has, one a line.
      const errorCounts = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `foreach ($file in ${files.map((file) => `'${file}'`).join(', ')}) { $errors = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$null, [ref]$errors); $errors.Count }`,
        ],
        { encoding: 'utf8' },
      );
      expect(errorCounts.trim().split(/\r?\n/u)).toEqual(files.map(() => '0'));
    },
  );
});
