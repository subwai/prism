import { decodeImage } from '#data/media/decode-image';
import landscape from '@prism/test-media/landscape.jpg?url';
import { expect, test } from 'vitest';

test('stops loading an image once its signal aborts', async () => {
  const controller = new AbortController();
  const decoded = decodeImage(landscape, controller.signal);
  controller.abort();
  await expect(decoded).rejects.toThrow();
  await expect(decodeImage(landscape)).resolves.toBeUndefined();
});
