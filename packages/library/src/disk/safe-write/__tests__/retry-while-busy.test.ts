import { retryWhileBusy } from '#disk/safe-write/retry-while-busy';
import { expect, test, vi } from 'vitest';

const busy = () => Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' });

const RETRIES = { attempts: 3, delayMs: 1 };

test('a call that finds its file busy is tried again until it goes through', async () => {
  const work = vi.fn().mockRejectedValueOnce(busy()).mockResolvedValueOnce('written');
  await expect(retryWhileBusy(work, RETRIES)).resolves.toEqual({ kind: 'done', value: 'written' });
  expect(work).toHaveBeenCalledTimes(2);
});

test('a file busy at every try is reported as busy, not dropped', async () => {
  const work = vi.fn().mockRejectedValue(busy());
  await expect(retryWhileBusy(work, RETRIES)).resolves.toEqual({ kind: 'busy' });
  expect(work).toHaveBeenCalledTimes(3);
});

test('any other failure is thrown at once', async () => {
  const work = vi.fn().mockRejectedValue(Object.assign(new Error('gone'), { code: 'ENOENT' }));
  await expect(retryWhileBusy(work, RETRIES)).rejects.toThrow('gone');
  expect(work).toHaveBeenCalledTimes(1);
});
