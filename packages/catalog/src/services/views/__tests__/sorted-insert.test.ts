import { placeOf, placesOf } from '#services/views/sorted-insert';
import { expect, test } from 'vitest';

const byNumber = (left: number, right: number) => left - right;

function listOf(keys: number[]) {
  const read: number[] = [];
  return {
    list: {
      keyAt: (index: number) => {
        read.push(index);
        return keys[index] ?? 0;
      },
      length: keys.length,
    },
    read,
  };
}

test('an item goes after every key that sorts before it or equal to it', () => {
  const { list } = listOf([10, 20, 20, 30]);
  expect(placeOf(list, 5, byNumber)).toBe(0);
  expect(placeOf(list, 20, byNumber)).toBe(3);
  expect(placeOf(list, 25, byNumber)).toBe(3);
  expect(placeOf(list, 40, byNumber)).toBe(4);
  expect(placeOf(listOf([]).list, 1, byNumber)).toBe(0);
});

test('a place in a long list reads only the keys a binary search visits', () => {
  const read: number[] = [];
  const list = {
    keyAt: (index: number) => {
      read.push(index);
      return index * 2;
    },
    length: 2_000_000,
  };
  expect(placeOf(list, 1_000_001, byNumber)).toBe(500_001);
  expect(read.length).toBeLessThanOrEqual(21);
});

test('items come in the order to insert them: by place, then by key', () => {
  const { list } = listOf([10, 20, 30]);
  const items = [35, 15, 12, 1].map((key) => ({ item: `item ${key}`, key }));
  expect(placesOf(list, items, byNumber)).toEqual([
    { item: 'item 1', place: 0 },
    { item: 'item 12', place: 1 },
    { item: 'item 15', place: 1 },
    { item: 'item 35', place: 3 },
  ]);
});
