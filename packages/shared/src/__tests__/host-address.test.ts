import {
  DEFAULT_HOST_PORT,
  parseHostAddressInput,
  parseHostOrigin,
  parseHostPort,
} from '#host-address';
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

test('parseHostOrigin reads where to connect from a typed address', () => {
  expect(parseHostOrigin('192.168.1.20')).toEqual({
    kind: 'valid',
    origin: 'https://192.168.1.20:8443',
  });
  expect(parseHostOrigin('[2001:db8::1]:9443')).toEqual({
    kind: 'valid',
    origin: 'https://[2001:db8::1]:9443',
  });
  expect(parseHostOrigin('my host').kind).toBe('invalid');
});
