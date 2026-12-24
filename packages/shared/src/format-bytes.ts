const BYTES_PER_UNIT = 1000;
const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const;

/** Writes a size in decimal units, as macOS Finder does: `512.4 GB`, or `0 B` if it isn't known. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  let value = bytes;
  let unit = 0;
  while (value >= BYTES_PER_UNIT && unit < UNITS.length - 1) {
    value /= BYTES_PER_UNIT;
    unit += 1;
  }
  const decimals = unit === 0 || value >= 100 ? 0 : 1;
  return `${value.toFixed(decimals)} ${UNITS[unit] ?? 'B'}`;
}
