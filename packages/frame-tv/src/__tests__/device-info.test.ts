import { readDeviceInfo } from '#device-info';
import { expect, test } from 'vitest';

function answerOf(device: object) {
  return { device: { FrameTVSupport: 'true', modelName: 'QE55LS03', name: 'Hall', ...device } };
}

test('reads a Frame’s name, and whether it is awake', () => {
  expect(readDeviceInfo(answerOf({ PowerState: 'on', model: '22_PONTUSM_FTV' }))).toEqual({
    isAwake: true,
    isFrame: true,
    modelName: 'QE55LS03',
    name: 'Hall',
  });
  expect(
    readDeviceInfo(answerOf({ PowerState: 'standby', model: '22_PONTUSM_FTV' })),
  ).toMatchObject({ isAwake: false });
});

test('counts a 2025 Frame in standby as awake, as it says so while it shows art', () => {
  expect(
    readDeviceInfo(answerOf({ PowerState: 'standby', model: '25_PONTUSM_FTV' })),
  ).toMatchObject({ isAwake: true });
});

test('tells other TVs and other devices from a Frame', () => {
  expect(readDeviceInfo(answerOf({ FrameTVSupport: 'false' }))).toMatchObject({ isFrame: false });
  expect(readDeviceInfo({ something: 'else' })).toBeNull();
});
