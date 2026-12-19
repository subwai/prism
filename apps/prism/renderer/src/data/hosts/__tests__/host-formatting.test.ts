import {
  classifyPairingError,
  DEFAULT_HOST_PORT,
  formatAddressWithPort,
  formatBytes,
  formatDiskSpace,
  formatHostActionError,
  formatHostEndpoint,
  formatPairingCountdown,
  formatShortFingerprint,
  hostAddressRows,
  parseHostAddressInput,
  parseHostPort,
} from '#data/hosts/host-formatting';
import { describe, expect, test } from 'vitest';

describe('parseHostAddressInput', () => {
  test('parses hostname and IPv4 addresses with default or custom ports', () => {
    expect(parseHostAddressInput('192.168.1.20')).toEqual({
      address: '192.168.1.20',
      kind: 'valid',
      port: DEFAULT_HOST_PORT,
    });
    expect(parseHostAddressInput('photos.home.example', '9443')).toEqual({
      address: 'photos.home.example',
      kind: 'valid',
      port: 9443,
    });
  });

  test('parses inline host:port, bracketed IPv6, and bare IPv6', () => {
    expect(parseHostAddressInput('https://home.example.com:9000/status')).toEqual({
      address: 'home.example.com',
      kind: 'valid',
      port: 9000,
    });
    expect(parseHostAddressInput('[2001:db8::1]:9443')).toEqual({
      address: '2001:db8::1',
      kind: 'valid',
      port: 9443,
    });
    expect(parseHostAddressInput('2001:db8::1', '8443')).toEqual({
      address: '2001:db8::1',
      kind: 'valid',
      port: 8443,
    });
  });

  test('rejects blank addresses, whitespace, and out-of-range ports', () => {
    expect(parseHostAddressInput('   ').kind).toBe('invalid');
    expect(parseHostAddressInput('my host').kind).toBe('invalid');
    expect(parseHostAddressInput('192.168.1.20', '70000').kind).toBe('invalid');
    expect(parseHostPort('abc').kind).toBe('invalid');
  });
});

describe('host address and status formatting', () => {
  test('formats IPv4, IPv6, and preferred saved host endpoints', () => {
    expect(formatAddressWithPort('192.168.1.10', 8443)).toBe('192.168.1.10:8443');
    expect(formatAddressWithPort('2001:db8::1', 8443)).toBe('[2001:db8::1]:8443');
    expect(
      formatHostEndpoint({
        addresses: { custom: 'home.example.com', local: null, public: '203.0.113.10:9443' },
        port: 8443,
      }),
    ).toBe('home.example.com:8443');
    expect(
      formatHostEndpoint({
        addresses: { custom: null, local: null, public: '203.0.113.10:9443' },
        port: 8443,
      }),
    ).toBe('203.0.113.10:9443');
  });

  test('lists populated address rows in priority order', () => {
    expect(
      hostAddressRows({
        custom: 'home.example.com',
        local: '192.168.1.20',
        public: '203.0.113.5:8443',
      }),
    ).toEqual([
      { label: 'Local network', value: '192.168.1.20' },
      { label: 'Custom hostname', value: 'home.example.com' },
      { label: 'Learned public address', value: '203.0.113.5:8443' },
    ]);
  });

  test('formats disk space, pairing countdowns, and fingerprints', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatDiskSpace({ freeBytes: 1_400_000_000_000, totalBytes: 18_100_000_000_000 })).toBe(
      '1.4 TB free of 18.1 TB',
    );
    expect(formatPairingCountdown(10_000 + 125_000, 10_000)).toBe('2m 05s remaining');
    expect(formatPairingCountdown(10_000 + 9000, 10_000)).toBe('9s remaining');
    expect(formatPairingCountdown(10_000, 10_000)).toBe('Expired');
    expect(formatShortFingerprint('sha256:0123456789abcdef0123456789abcdef')).toBe(
      '01234567…89abcdef',
    );
  });
});

describe('error classification', () => {
  test('explains wrong pairing code, expired window, locked window, and unreachable host', () => {
    expect(classifyPairingError('PAKE key confirmation MAC verification failed')).toContain(
      'Incorrect pairing code',
    );
    expect(classifyPairingError('Pairing window expired')).toContain('expired or is closed');
    expect(classifyPairingError('Pairing window locked after max attempts')).toContain(
      'Too many incorrect pairing attempts',
    );
    expect(classifyPairingError('connect ECONNREFUSED 192.168.1.20:8443')).toContain(
      'Could not reach Prism Host',
    );
  });

  test('preserves exact version-mismatch update guidance', () => {
    const hostNewer =
      'Prism Host is newer (API v2). Update Prism on this computer before connecting.';
    const clientNewer = 'Prism Host is too old (API v1). Update Prism Host to connect.';
    expect(classifyPairingError(hostNewer)).toBe(hostNewer);
    expect(classifyPairingError(clientNewer)).toBe(clientNewer);
  });

  test('clarifies last-owner protection errors', () => {
    expect(formatHostActionError('Cannot revoke the last owner device.')).toContain(
      'At least one owner must remain',
    );
  });
});
