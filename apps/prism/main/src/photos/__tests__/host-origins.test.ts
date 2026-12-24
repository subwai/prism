import { formatHostOrigin, hostOrigins, parseExplicitPort } from '#photos/host-origins';
import { expect, test } from 'vitest';

test('writes every kind of address as an https origin, and keeps a port written after it', () => {
  expect(formatHostOrigin('192.168.1.20', 8443)).toBe('https://192.168.1.20:8443');
  expect(formatHostOrigin('203.0.113.10:9443', 8443)).toBe('https://203.0.113.10:9443');
  expect(formatHostOrigin('home.example.com', 8443)).toBe('https://home.example.com:8443');
  expect(formatHostOrigin('home.example.com:9443', 8443)).toBe('https://home.example.com:9443');
  expect(formatHostOrigin(' 2001:db8::1 ', 8443)).toBe('https://[2001:db8::1]:8443');
  expect(formatHostOrigin('[2001:db8::1]', 8443)).toBe('https://[2001:db8::1]:8443');
  expect(formatHostOrigin('[2001:db8::1]:9443', 8443)).toBe('https://[2001:db8::1]:9443');
});

test('reads only whole port numbers from 1 to 65535', () => {
  expect(['1', '8443', '65535'].map((text) => parseExplicitPort(text))).toEqual([1, 8443, 65_535]);
  for (const text of ['', '0', '080', '65536', '84a', '-1']) {
    expect(parseExplicitPort(text)).toBeNull();
  }
});

test('tries where a host announces itself first, then its local, custom and public addresses', () => {
  const host = {
    addresses: { custom: 'home.example.com:9443', local: '192.168.1.20', public: '2001:db8::42' },
    port: 8443,
  };
  const saved = [
    'https://192.168.1.20:8443',
    'https://home.example.com:9443',
    'https://[2001:db8::42]:8443',
  ];
  expect(hostOrigins(host)).toEqual(saved);
  expect(hostOrigins(host, { address: '192.168.1.99', port: 8444 })).toEqual([
    'https://192.168.1.99:8444',
    ...saved,
  ]);
  expect(hostOrigins(host, { address: '192.168.1.20', port: 8443 })).toEqual(saved);
});

test('leaves out addresses a host lacks, and ones that differ only in case', () => {
  const addresses = {
    custom: 'Home.Example.Com:9443',
    local: 'home.example.com:9443',
    public: null,
  };
  expect(hostOrigins({ addresses, port: 8443 })).toEqual(['https://home.example.com:9443']);
  expect(
    hostOrigins({
      addresses: { custom: '[2001:db8::1]:9443', local: '[2001:db8::1]', public: '2001:DB8::1' },
      port: 8443,
    }),
  ).toEqual(['https://[2001:db8::1]:8443', 'https://[2001:db8::1]:9443']);
});
