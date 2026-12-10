/** Why a path segment cannot be stored or looked up reliably on Windows. */
export type WindowsPathIssueKind =
  | 'reserved-name'
  | 'illegal-character'
  | 'control-character'
  | 'trailing-dot-or-space';

export interface WindowsPathIssue {
  kind: WindowsPathIssueKind;
  /** The path segment that fails the Windows rule. */
  segment: string;
  /** Plain explanation of the problem. */
  detail: string;
}

/** Windows DOS device names that cannot be used as a file or folder base name. */
const WINDOWS_RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

const ILLEGAL_WINDOWS_CHARS = /[<>:"/\\|?*]/u;
// oxlint-disable-next-line no-control-regex -- Windows forbids ASCII control characters 0x00..0x1F.
const CONTROL_CHARS = /[\u0000-\u001F]/u;

/**
 * Checks a single file or folder name against Windows filesystem restrictions: reserved device
 * names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`), illegal characters, ASCII
 * control characters, and trailing dots or spaces.
 */
export function checkWindowsSegment(segment: string): WindowsPathIssue[] {
  const issues: WindowsPathIssue[] = [];

  if (CONTROL_CHARS.test(segment)) {
    issues.push({
      detail: 'Contains an ASCII control character (0x00–0x1F).',
      kind: 'control-character',
      segment,
    });
  }

  const illegalMatch = ILLEGAL_WINDOWS_CHARS.exec(segment);
  if (illegalMatch) {
    issues.push({
      detail: `Contains character "${illegalMatch[0]}", which Windows forbids in filenames.`,
      kind: 'illegal-character',
      segment,
    });
  }

  if (segment.endsWith('.') || segment.endsWith(' ')) {
    issues.push({
      detail: 'Ends with a dot or space, which Windows cannot look up reliably.',
      kind: 'trailing-dot-or-space',
      segment,
    });
  }

  // Windows treats reserved names as forbidden even with extensions or spaces before the dot
  // (for example `CON.txt` or `nul .jpg`).
  const dotIndex = segment.indexOf('.');
  const rawBase = dotIndex === -1 ? segment : segment.slice(0, dotIndex);
  const baseName = rawBase.trimEnd().toUpperCase();
  if (WINDOWS_RESERVED_NAMES.has(baseName)) {
    issues.push({
      detail: `Uses reserved Windows device name "${baseName}".`,
      kind: 'reserved-name',
      segment,
    });
  }

  return issues;
}

/**
 * Checks every segment of a POSIX library-relative path for names Windows cannot hold. Backslashes
 * are not treated as separators here so a literal `\` inside a macOS/Linux filename is flagged.
 */
export function checkWindowsPath(relativePath: string): WindowsPathIssue[] {
  if (relativePath === '' || relativePath === '.') {
    return [];
  }
  const issues: WindowsPathIssue[] = [];
  for (const segment of relativePath.split('/')) {
    if (segment.length > 0) {
      issues.push(...checkWindowsSegment(segment));
    }
  }
  return issues;
}

/** Whether every segment of a POSIX library-relative path is valid on Windows. */
export function isWindowsSafePath(relativePath: string): boolean {
  return checkWindowsPath(relativePath).length === 0;
}
