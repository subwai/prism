import { WalkLane } from '#photos/worker/indexer/walk-lane';
import { expect, test } from 'vitest';

const everyFolder = () => true;

test('folders are taken shallowest first, each once', () => {
  const lane = new WalkLane(['Trips/Beach', 'Trips', '.']);
  expect(lane.takeNext(everyFolder)).toBe('.');
  expect(lane.takeNext(everyFolder)).toBe('Trips');
  expect(lane.takeNext(everyFolder)).toBe('Trips/Beach');
  expect(lane.takeNext(everyFolder)).toBeNull();
});

test('folders added later go after those already in the lane', () => {
  const lane = new WalkLane(['Trips/Beach/Day']);
  lane.add(['Album/Kids', 'Album']);
  expect(lane.size).toBe(3);
  expect(lane.takeNext(everyFolder)).toBe('Trips/Beach/Day');
  expect(lane.takeNext(everyFolder)).toBe('Album');
  expect(lane.takeNext(everyFolder)).toBe('Album/Kids');
});

test('folders no longer wanted are passed over and counted', () => {
  const lane = new WalkLane(['Album', 'Trips']);
  expect(lane.takeNext((id) => id !== 'Album')).toBe('Trips');
  expect(lane.skipped).toBe(1);
});
