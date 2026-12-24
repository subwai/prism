import { FollowedValue } from '#mechanisms/followed-value';
import { expect, test, vi } from 'vitest';

test('it follows from the first listener until the last one leaves', () => {
  const stop = vi.fn();
  const follow = vi.fn(() => stop);
  const value = new FollowedValue(0, follow);
  expect(follow).not.toHaveBeenCalled();

  const removeFirst = value.subscribe(() => null);
  const removeSecond = value.subscribe(() => null);
  expect(follow).toHaveBeenCalledTimes(1);

  removeFirst();
  expect(stop).not.toHaveBeenCalled();
  removeSecond();
  expect(stop).toHaveBeenCalledTimes(1);

  value.subscribe(() => null);
  expect(follow).toHaveBeenCalledTimes(2);
});

test('every listener hears of a new value, which stays once they have left', () => {
  const value = new FollowedValue('before', () => vi.fn());
  const first = vi.fn();
  const second = vi.fn();
  const removeFirst = value.subscribe(first);
  const removeSecond = value.subscribe(second);
  value.show('after');
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(1);

  removeFirst();
  removeSecond();
  expect(value.current).toBe('after');
  expect(value.initial).toBe('before');
});

test('an answer shows, unless something newer was shown while it was on its way', async () => {
  const value = new FollowedValue('nothing yet', () => vi.fn());
  value.subscribe(() => null);
  const answer = Promise.withResolvers<string>();
  value.showUnlessNewer(answer.promise);
  value.showUnlessNewer(Promise.reject(new Error('Main could not say.')));
  answer.resolve('answered');
  await vi.waitFor(() => expect(value.current).toBe('answered'));

  const late = Promise.withResolvers<string>();
  value.showUnlessNewer(late.promise);
  value.show('told');
  late.resolve('late');
  await late.promise;
  expect(value.current).toBe('told');
});

test('an answer that comes once everyone has left is dropped', async () => {
  const value = new FollowedValue('nothing yet', () => vi.fn());
  const remove = value.subscribe(() => null);
  const answer = Promise.withResolvers<string>();
  value.showUnlessNewer(answer.promise);
  remove();
  answer.resolve('late');
  await answer.promise;
  expect(value.current).toBe('nothing yet');
});
