import {
  buildWakeOnLanPacket,
  MacAddressSchema,
  MAGIC_PACKET_LENGTH,
  normalizeMacAddress,
  parseProtocolMessage,
  ProtocolValidationError,
  WAKE_ON_LAN_PORT,
} from '#protocol';
import { describe, expect, it } from 'vitest';

describe('Wake-on-LAN MAC address schema and Magic Packet builder', () => {
  it('validates and normalizes colon and hyphen MAC addresses to lowercase colon form', () => {
    expect(WAKE_ON_LAN_PORT).toBe(9);
    expect(normalizeMacAddress('AA:BB:CC:DD:EE:FF')).toBe('aa:bb:cc:dd:ee:ff');
    expect(normalizeMacAddress('  01-23-45-67-89-AB  ')).toBe('01:23:45:67:89:ab');
    expect(parseProtocolMessage(MacAddressSchema, 'A8-A1-59-11-22-33')).toBe('a8:a1:59:11:22:33');
  });

  it('rejects all-zero, broadcast, and malformed MAC addresses', () => {
    const invalidAddresses = [
      '',
      '00:00:00:00:00:00',
      '00-00-00-00-00-00',
      'ff:ff:ff:ff:ff:ff',
      'FF-FF-FF-FF-FF-FF',
      'aa:bb:cc:dd:ee',
      'aa:bb:cc:dd:ee:ff:00',
      'aa:bb:cc:dd:ee:gg',
      'aa:bb-cc:dd:ee:ff',
      'not-a-mac',
    ];

    for (const invalid of invalidAddresses) {
      expect(normalizeMacAddress(invalid)).toBeNull();
      expect(() => parseProtocolMessage(MacAddressSchema, invalid)).toThrow(
        ProtocolValidationError,
      );
      expect(() => buildWakeOnLanPacket(invalid)).toThrow(/Invalid MAC address/u);
    }
  });

  it('builds a 102-byte Magic Packet with 6 sync bytes followed by 16 repetitions of the MAC', () => {
    const packet = buildWakeOnLanPacket('A8-A1-59-11-22-33');
    expect(packet).toBeInstanceOf(Uint8Array);
    expect(packet.byteLength).toBe(MAGIC_PACKET_LENGTH);
    expect(packet.byteLength).toBe(102);

    // First 6 bytes are 0xff.
    expect([...packet.subarray(0, 6)]).toEqual([0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);

    // Next 96 bytes are 16 exact repetitions of the 6-byte MAC address.
    const expectedMac = [0xa8, 0xa1, 0x59, 0x11, 0x22, 0x33];
    for (let repeat = 0; repeat < 16; repeat += 1) {
      const start = 6 + repeat * 6;
      expect([...packet.subarray(start, start + 6)]).toEqual(expectedMac);
    }
  });
});
