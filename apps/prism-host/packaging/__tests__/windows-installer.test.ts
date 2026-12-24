import { makensisArgs, windowsFileVersion } from '../windows/build-installer.ts';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/** PowerShell's first start alone has taken from 3.5 to 6.6 s on CI, and Vitest's limit is 5 s. */
const POWERSHELL_TIMEOUT_MS = 60_000;

const nsiVar = (name: string): string => `$${`{${name}}`}`;

describe('the Windows installer', () => {
  it('shows a release as the four-number file version Windows expects', () => {
    expect(windowsFileVersion('0.21.0')).toBe('0.21.0.0');
    expect(windowsFileVersion('1.2.3-beta.4')).toBe('1.2.3.0');
    expect(() => windowsFileVersion('next')).toThrow();
  });

  it('passes /DFAST_COMPRESS only when built with --fast', () => {
    const base = {
      installer: '/out/prism-host.exe',
      license: '/repo/LICENSE',
      payload: '/out/payload',
      script: '/repo/prism-host.nsi',
      version: '0.21.0',
    };
    expect(makensisArgs({ ...base, fast: false })).not.toContain('/DFAST_COMPRESS');
    expect(makensisArgs({ ...base, fast: true })).toContain('/DFAST_COMPRESS');
  });

  it('isolates host.db ACLs while granting INTERACTIVE read-only access to the control folder and wiring desktop app startup', () => {
    const serviceXml = readFileSync(
      path.join(import.meta.dirname, '../windows/PrismHostService.xml'),
      'utf8',
    );
    expect(serviceXml).toContain(
      String.raw`<env name="PRISM_HOST_DATA_DIR" value="%ProgramData%\Prism Host\data" />`,
    );
    expect(serviceXml).toContain(
      String.raw`<env name="PRISM_HOST_CONTROL_DIR" value="%ProgramData%\Prism Host\control" />`,
    );

    const dataRoot = nsiVar('DATA_ROOT');
    const runKey = nsiVar('RUN_KEY');
    const runValue = nsiVar('RUN_VALUE');

    const nsi = readFileSync(path.join(import.meta.dirname, '../windows/prism-host.nsi'), 'utf8');
    expect(nsi).toContain(
      `icacls "${dataRoot}" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-19:(OI)(CI)M`,
    );
    expect(nsi).toContain(
      `icacls "${dataRoot}\\control" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-19:(OI)(CI)M *S-1-5-4:(OI)(CI)R`,
    );
    expect(nsi).toContain('taskkill /IM "Prism Host.exe" /F');
    expect(nsi).toContain(String.raw`CreateShortcut "$SMPROGRAMS\Prism Host\Prism Host.lnk"`);
    expect(nsi).toContain(`WriteRegStr HKLM "${runKey}" "${runValue}"`);
    expect(nsi).toContain(`DeleteRegValue HKLM "${runKey}" "${runValue}"`);
  });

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
